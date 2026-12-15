import { invoke } from "@tauri-apps/api/core";
import { expect, test, vi } from "vitest";
import {
  actionUsesField,
  assistanceDisclosure,
  assistanceErrorMessage,
  assistanceErrors,
  assistanceRequestIsCurrent,
  beginAssistanceRequest,
  cancelAssistance,
  contextFromTranscriptSegment,
  createAssistanceTracker,
  finishAssistanceRequest,
  parseAssistanceIdea,
  parseAssistanceReply,
  requestAssistance,
  validateAssistanceInput,
} from "./assistance";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("disclosure and transcript copy are explicit, manual and bounded", () => {
  vi.mocked(invoke).mockReset();
  for (const phrase of [
    "Manual only",
    "nothing is sent when you type, edit or copy a transcript segment",
    "never sends or speaks on your behalf",
    "api.openai.com",
    "gpt-5.4-mini",
    "store:false",
    "no tools and no conversation history",
    "No audio, partial transcript or transcript history is sent",
    "processing and retention terms and charges apply",
    "OpenAI account",
  ]) {
    expect(assistanceDisclosure).toContain(phrase);
  }
  expect(contextFromTranscriptSegment("  Synthetic finalized segment.  ")).toBe(
    "Synthetic finalized segment.",
  );
  const tracker = createAssistanceTracker();
  expect(assistanceRequestIsCurrent(tracker, tracker.generation)).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
});

test("only the active action's own field edit invalidates or cancels it", () => {
  expect(actionUsesField("reply", "context")).toBe(true);
  expect(actionUsesField("reply", "idea")).toBe(false);
  expect(actionUsesField("idea", "idea")).toBe(true);
  expect(actionUsesField("idea", "context")).toBe(false);
});

test("validates input locally without issuing requests", async () => {
  vi.mocked(invoke).mockReset();
  const tracker = createAssistanceTracker();
  expect(validateAssistanceInput("reply", "")).toBe("Enter a context or question first.");
  expect(validateAssistanceInput("idea", "   ")).toBe("Type your idea in Spanish first.");
  expect(validateAssistanceInput("reply", "x".repeat(4096))).toBeUndefined();
  expect(validateAssistanceInput("reply", "x".repeat(4097))).toContain("under 4096 characters");
  expect(validateAssistanceInput("reply", ` ${"x".repeat(4096)}`)).toContain(
    "under 4096 characters",
  );
  expect(validateAssistanceInput("idea", ` ${"x".repeat(4096)} `)).toContain(
    "under 4096 characters",
  );
  expect(validateAssistanceInput("idea", "á".repeat(4096))).toBeUndefined();
  const empty = await requestAssistance(tracker, "reply", "  ");
  expect(empty).toEqual({ current: true, error: "Enter a context or question first." });
  const tooLong = await requestAssistance(tracker, "idea", ` ${"x".repeat(4096)}`);
  expect(tooLong).toEqual({
    current: true,
    error: "Keep the Spanish idea under 4096 characters.",
  });
  expect(invoke).not.toHaveBeenCalled();
  expect(tracker.active).toBeNull();
});

test("both flows send only explicit request id, action and text and validate minimal response fields", async () => {
  vi.mocked(invoke).mockReset();
  const tracker = createAssistanceTracker();
  vi.mocked(invoke).mockResolvedValueOnce({
    kind: "reply",
    english: " Synthetic reply. ",
    spanish: " Respuesta sintética. ",
  });
  const reply = await requestAssistance(tracker, "reply", "Synthetic context.");
  expect(invoke).toHaveBeenLastCalledWith("request_assistance", {
    requestId: 1,
    action: "reply",
    text: "Synthetic context.",
  });
  expect(reply).toEqual({
    current: true,
    result: {
      kind: "reply",
      english: "Synthetic reply.",
      spanish: "Respuesta sintética.",
    },
  });
  expect(tracker.active).toBeNull();

  vi.mocked(invoke).mockResolvedValueOnce({
    kind: "idea",
    english: "Synthetic spoken English.",
  });
  const idea = await requestAssistance(tracker, "idea", "Idea sintética.");
  expect(invoke).toHaveBeenLastCalledWith("request_assistance", {
    requestId: 2,
    action: "idea",
    text: "Idea sintética.",
  });
  expect(idea).toEqual({
    current: true,
    result: { kind: "idea", english: "Synthetic spoken English." },
  });
  const lastCall = vi.mocked(invoke).mock.calls.at(-1);
  expect(Object.keys((lastCall?.[1] ?? {}) as Record<string, unknown>).sort()).toEqual([
    "action",
    "requestId",
    "text",
  ]);

  for (const invalid of [
    null,
    [],
    { kind: "idea", english: "Synthetic." },
    { kind: "reply", english: "Synthetic.", spanish: "Sintético.", extra: "unrelated" },
    { kind: "reply", english: "Synthetic." },
    { kind: "reply", english: 5, spanish: "Sintético." },
    { kind: "reply", english: "   ", spanish: "Sintético." },
    { kind: "reply", english: "Synthetic.", spanish: "x".repeat(4097) },
  ]) {
    expect(() => parseAssistanceReply(invalid)).toThrow(assistanceErrors.invalidResponse);
  }
  for (const invalid of [
    null,
    [],
    { kind: "reply", english: "Synthetic.", spanish: "Sintético." },
    { kind: "idea", english: "Synthetic.", extra: "unrelated" },
    { kind: "idea", english: "  " },
    { kind: "idea", english: "x".repeat(4097) },
  ]) {
    expect(() => parseAssistanceIdea(invalid)).toThrow(assistanceErrors.invalidResponse);
  }
  vi.mocked(invoke).mockResolvedValueOnce({ kind: "idea", english: "Synthetic." });
  const malformed = await requestAssistance(tracker, "reply", "Synthetic context.");
  expect(malformed).toEqual({ current: true, error: assistanceErrors.invalidResponse });
});

test("only allowlisted static errors are displayed without echoing raw values", async () => {
  vi.mocked(invoke).mockReset();
  const tracker = createAssistanceTracker();
  const known = "OpenAI reported insufficient credits. Check your OpenAI plan and billing.";
  vi.mocked(invoke).mockRejectedValueOnce(known);
  const outcome = await requestAssistance(tracker, "reply", "Synthetic context.");
  expect(outcome).toEqual({ current: true, error: known });
  expect(
    assistanceErrorMessage(
      "No OpenAI API key is available. Save one in the macOS Keychain or set OPENAI_API_KEY.",
    ),
  ).toBe("No OpenAI API key is available. Save one in the macOS Keychain or set OPENAI_API_KEY.");
  expect(assistanceErrorMessage(new Error(assistanceErrors.invalidResponse))).toBe(
    assistanceErrors.invalidResponse,
  );
  for (const unknown of [
    "synthetic-secret-key",
    "raw provider body synthetic-secret-key",
    new Error("synthetic-secret-key"),
    null,
    5,
  ]) {
    const message = assistanceErrorMessage(unknown);
    expect(message).toBe(assistanceErrors.generic);
    expect(message).not.toContain("synthetic-secret-key");
  }
});

test("cancelling or editing invalidates in-flight requests and ignores late results", async () => {
  vi.mocked(invoke).mockReset();
  const tracker = createAssistanceTracker();
  const pending = deferred<unknown>();
  const cancelPending = deferred<unknown>();
  vi.mocked(invoke)
    .mockReturnValueOnce(pending.promise)
    .mockReturnValueOnce(cancelPending.promise);
  const outcomePromise = requestAssistance(tracker, "reply", "Synthetic context.");
  expect(tracker.active?.action).toBe("reply");
  const cancelling = cancelAssistance(tracker);
  expect(invoke).toHaveBeenLastCalledWith("cancel_assistance", { requestId: 1 });
  pending.resolve({
    kind: "reply",
    english: "Late synthetic reply.",
    spanish: "Tarde.",
  });
  await expect(outcomePromise).resolves.toEqual({ current: false });
  cancelPending.resolve(undefined);
  await cancelling;
  expect(tracker.active).toBeNull();
  vi.mocked(invoke).mockClear();
  await cancelAssistance(tracker);
  expect(invoke).not.toHaveBeenCalled();
});

test("request-scoped cancel and retries ignore stale late cancel or results", async () => {
  vi.mocked(invoke).mockReset();
  const tracker = createAssistanceTracker();
  const first = deferred<unknown>();
  const cancelFirst = deferred<unknown>();
  vi.mocked(invoke)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(cancelFirst.promise);
  const firstOutcome = requestAssistance(tracker, "reply", "First context.");
  expect(invoke).toHaveBeenNthCalledWith(1, "request_assistance", {
    requestId: 1,
    action: "reply",
    text: "First context.",
  });
  const cancelling = cancelAssistance(tracker);
  expect(invoke).toHaveBeenNthCalledWith(2, "cancel_assistance", { requestId: 1 });
  const retry = deferred<unknown>();
  vi.mocked(invoke).mockReturnValueOnce(retry.promise);
  const retryOutcome = requestAssistance(tracker, "reply", "First context.");
  expect(invoke).toHaveBeenNthCalledWith(3, "request_assistance", {
    requestId: 3,
    action: "reply",
    text: "First context.",
  });
  retry.resolve({
    kind: "reply",
    english: "Retry reply.",
    spanish: "Reintento.",
  });
  await expect(retryOutcome).resolves.toEqual({
    current: true,
    result: { kind: "reply", english: "Retry reply.", spanish: "Reintento." },
  });
  cancelFirst.resolve(undefined);
  await cancelling;
  first.resolve({
    kind: "reply",
    english: "Stale reply.",
    spanish: "Viejo.",
  });
  await expect(firstOutcome).resolves.toEqual({ current: false });
  expect(tracker.active).toBeNull();
});

test("a newer request supersedes an older one and stale completion is rejected", async () => {
  vi.mocked(invoke).mockReset();
  const tracker = createAssistanceTracker();
  const first = deferred<unknown>();
  const second = deferred<unknown>();
  vi.mocked(invoke).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const firstOutcome = requestAssistance(tracker, "reply", "First synthetic context.");
  const secondOutcome = requestAssistance(tracker, "idea", "Segunda idea sintética.");
  expect(invoke).toHaveBeenNthCalledWith(1, "request_assistance", {
    requestId: 1,
    action: "reply",
    text: "First synthetic context.",
  });
  expect(invoke).toHaveBeenNthCalledWith(2, "request_assistance", {
    requestId: 2,
    action: "idea",
    text: "Segunda idea sintética.",
  });
  second.resolve({ kind: "idea", english: "New synthetic English." });
  await expect(secondOutcome).resolves.toEqual({
    current: true,
    result: { kind: "idea", english: "New synthetic English." },
  });
  first.resolve({
    kind: "reply",
    english: "Stale synthetic reply.",
    spanish: "Tarde.",
  });
  await expect(firstOutcome).resolves.toEqual({ current: false });
  expect(tracker.active).toBeNull();

  const staleTracker = createAssistanceTracker();
  const oldGeneration = beginAssistanceRequest(staleTracker, "reply");
  const newGeneration = beginAssistanceRequest(staleTracker, "idea");
  expect(oldGeneration).not.toBe(newGeneration);
  expect(assistanceRequestIsCurrent(staleTracker, oldGeneration)).toBe(false);
  expect(finishAssistanceRequest(staleTracker, oldGeneration)).toBe(false);
  expect(finishAssistanceRequest(staleTracker, newGeneration)).toBe(true);
});
