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
  contextFromSegments,
  createAssistanceTracker,
  finishAssistanceRequest,
  generateRequestId,
  maxSessionContext,
  parseAssistanceIdea,
  parseAssistanceReply,
  requestAssistance,
  type RequestIdEntropy,
  validateAssistanceInput,
  validateSessionContext,
} from "./assistance";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function controlledEntropy(ids: number[]): RequestIdEntropy {
  let index = 0;
  return (words) => {
    const id = ids[index] ?? 1;
    index += 1;
    words[1] = id % 0x100000000;
    words[0] = (id - words[1]) / 0x100000000;
  };
}

test("disclosure explains the immediate request and context assembly alone never sends", () => {
  vi.mocked(invoke).mockReset();
  for (const phrase of [
    "Añadir una intervención envía el contexto completo a OpenAI",
    "solo se envía tu idea",
    "cargos y condiciones de retención",
  ]) {
    expect(assistanceDisclosure).toContain(phrase);
  }
  expect(contextFromSegments("", [{ text: "First" }])).toBe("First");
  expect(contextFromSegments("Question", [{ text: "First" }, { text: "Second" }]))
    .toBe("Question\nFirst\nSecond");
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

test("request ids use fresh full safe positive 53-bit entropy", () => {
  expect(
    generateRequestId((words) => {
      words[0] = 0;
      words[1] = 0;
    }),
  ).toBe(1);
  expect(
    generateRequestId((words) => {
      words[0] = 0xffffffff;
      words[1] = 0xffffffff;
    }),
  ).toBe(Number.MAX_SAFE_INTEGER);
  expect(
    generateRequestId((words) => {
      words[0] = 1;
      words[1] = 42;
    }),
  ).toBe(0x10000002a);
  const generated = generateRequestId();
  expect(Number.isSafeInteger(generated)).toBe(true);
  expect(generated).toBeGreaterThan(0);
  expect(generated).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
});

test("validates input locally without issuing requests or generating ids", async () => {
  vi.mocked(invoke).mockReset();
  const tracker = createAssistanceTracker();
  let entropyCalls = 0;
  const entropy: RequestIdEntropy = (words) => {
    entropyCalls += 1;
    words[1] = 1;
  };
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
  const empty = await requestAssistance(tracker, "reply", "  ", entropy);
  expect(empty).toEqual({ current: true, error: "Enter a context or question first." });
  const tooLong = await requestAssistance(
    tracker,
    "idea",
    ` ${"x".repeat(4096)}`,
    entropy,
  );
  expect(tooLong).toEqual({
    current: true,
    error: "Keep the Spanish idea under 4096 characters.",
  });
  expect(entropyCalls).toBe(0);
  expect(invoke).not.toHaveBeenCalled();
  expect(tracker.active).toBeNull();
});

test("profile consent only accompanies reply requests, never an idea translation", async () => {
  vi.mocked(invoke).mockReset();
  const tracker = createAssistanceTracker();
  await requestAssistance(tracker, "reply", "Question", controlledEntropy([11]), true);
  expect(invoke).toHaveBeenLastCalledWith("request_assistance", {
    requestId: 11, action: "reply", text: "Question", includeProfile: true,
  });
  await requestAssistance(tracker, "idea", "Idea", controlledEntropy([12]), true);
  expect(invoke).toHaveBeenLastCalledWith("request_assistance", {
    requestId: 12, action: "idea", text: "Idea",
  });
});

test("both flows send only explicit request id, action and text and validate minimal response fields", async () => {
  vi.mocked(invoke).mockReset();
  const tracker = createAssistanceTracker();
  const replyId = 1001;
  const ideaId = 1002;
  const malformedId = 1003;
  vi.mocked(invoke).mockResolvedValueOnce({
    kind: "reply",
    english: " Synthetic reply. ",
    spanish: " Respuesta sintética. ",
  });
  const reply = await requestAssistance(
    tracker,
    "reply",
    "Synthetic context.",
    controlledEntropy([replyId]),
  );
  expect(invoke).toHaveBeenLastCalledWith("request_assistance", {
    requestId: replyId,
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
  const idea = await requestAssistance(
    tracker,
    "idea",
    "Idea sintética.",
    controlledEntropy([ideaId]),
  );
  expect(invoke).toHaveBeenLastCalledWith("request_assistance", {
    requestId: ideaId,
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
  const malformed = await requestAssistance(
    tracker,
    "reply",
    "Synthetic context.",
    controlledEntropy([malformedId]),
  );
  expect(invoke).toHaveBeenLastCalledWith("request_assistance", {
    requestId: malformedId,
    action: "reply",
    text: "Synthetic context.",
  });
  expect(malformed).toEqual({ current: true, error: assistanceErrors.invalidResponse });
});

test("only allowlisted static errors are displayed without echoing raw values", async () => {
  vi.mocked(invoke).mockReset();
  const tracker = createAssistanceTracker();
  const requestId = 2001;
  const known = "OpenAI reported insufficient credits. Check your OpenAI plan and billing.";
  vi.mocked(invoke).mockRejectedValueOnce(known);
  const outcome = await requestAssistance(
    tracker,
    "reply",
    "Synthetic context.",
    controlledEntropy([requestId]),
  );
  expect(invoke).toHaveBeenLastCalledWith("request_assistance", {
    requestId,
    action: "reply",
    text: "Synthetic context.",
  });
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
  const requestId = 3001;
  const pending = deferred<unknown>();
  const cancelPending = deferred<unknown>();
  vi.mocked(invoke)
    .mockReturnValueOnce(pending.promise)
    .mockReturnValueOnce(cancelPending.promise);
  const outcomePromise = requestAssistance(
    tracker,
    "reply",
    "Synthetic context.",
    controlledEntropy([requestId]),
  );
  expect(tracker.active?.action).toBe("reply");
  expect(tracker.active?.requestId).toBe(requestId);
  const cancelling = cancelAssistance(tracker);
  expect(invoke).toHaveBeenLastCalledWith("cancel_assistance", { requestId });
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
  const firstId = 4001;
  const retryId = 4002;
  const first = deferred<unknown>();
  const cancelFirst = deferred<unknown>();
  vi.mocked(invoke)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(cancelFirst.promise);
  const firstOutcome = requestAssistance(
    tracker,
    "reply",
    "First context.",
    controlledEntropy([firstId]),
  );
  expect(invoke).toHaveBeenNthCalledWith(1, "request_assistance", {
    requestId: firstId,
    action: "reply",
    text: "First context.",
  });
  const cancelling = cancelAssistance(tracker);
  expect(invoke).toHaveBeenNthCalledWith(2, "cancel_assistance", { requestId: firstId });
  const retry = deferred<unknown>();
  vi.mocked(invoke).mockReturnValueOnce(retry.promise);
  const retryOutcome = requestAssistance(
    tracker,
    "reply",
    "First context.",
    controlledEntropy([retryId]),
  );
  expect(invoke).toHaveBeenNthCalledWith(3, "request_assistance", {
    requestId: retryId,
    action: "reply",
    text: "First context.",
  });
  expect(retryId).not.toBe(firstId);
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

test("fresh request ids decouple reload generation from delayed old cancel", async () => {
  vi.mocked(invoke).mockReset();
  const oldId = 6_000_000_000_000_001;
  const newId = 6_000_000_000_000_002;
  const firstTracker = createAssistanceTracker();
  const firstPending = deferred<unknown>();
  const oldCancel = deferred<unknown>();
  vi.mocked(invoke)
    .mockReturnValueOnce(firstPending.promise)
    .mockReturnValueOnce(oldCancel.promise);
  const firstOutcome = requestAssistance(
    firstTracker,
    "reply",
    "Old context.",
    controlledEntropy([oldId]),
  );
  expect(firstTracker.generation).toBe(1);
  expect(invoke).toHaveBeenNthCalledWith(1, "request_assistance", {
    requestId: oldId,
    action: "reply",
    text: "Old context.",
  });
  const cancelling = cancelAssistance(firstTracker);
  expect(invoke).toHaveBeenNthCalledWith(2, "cancel_assistance", { requestId: oldId });
  firstPending.resolve({
    kind: "reply",
    english: "Old reply.",
    spanish: "Viejo.",
  });
  await expect(firstOutcome).resolves.toEqual({ current: false });

  const secondTracker = createAssistanceTracker();
  expect(secondTracker.generation).toBe(0);
  const secondPending = deferred<unknown>();
  vi.mocked(invoke).mockReturnValueOnce(secondPending.promise);
  const secondOutcome = requestAssistance(
    secondTracker,
    "reply",
    "New context.",
    controlledEntropy([newId]),
  );
  expect(secondTracker.generation).toBe(1);
  expect(invoke).toHaveBeenNthCalledWith(3, "request_assistance", {
    requestId: newId,
    action: "reply",
    text: "New context.",
  });
  expect(newId).not.toBe(oldId);
  secondPending.resolve({
    kind: "reply",
    english: "New reply.",
    spanish: "Nuevo.",
  });
  await expect(secondOutcome).resolves.toEqual({
    current: true,
    result: { kind: "reply", english: "New reply.", spanish: "Nuevo." },
  });
  oldCancel.resolve(undefined);
  await cancelling;
  expect(secondTracker.active).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(3);
});

test("a newer request supersedes an older one and stale completion is rejected", async () => {
  vi.mocked(invoke).mockReset();
  const tracker = createAssistanceTracker();
  const firstId = 5001;
  const secondId = 5002;
  const first = deferred<unknown>();
  const second = deferred<unknown>();
  vi.mocked(invoke).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const firstOutcome = requestAssistance(
    tracker,
    "reply",
    "First synthetic context.",
    controlledEntropy([firstId]),
  );
  const secondOutcome = requestAssistance(
    tracker,
    "idea",
    "Segunda idea sintética.",
    controlledEntropy([secondId]),
  );
  expect(invoke).toHaveBeenNthCalledWith(1, "request_assistance", {
    requestId: firstId,
    action: "reply",
    text: "First synthetic context.",
  });
  expect(invoke).toHaveBeenNthCalledWith(2, "request_assistance", {
    requestId: secondId,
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
  const oldToken = beginAssistanceRequest(
    staleTracker,
    "reply",
    controlledEntropy([5003]),
  );
  const newToken = beginAssistanceRequest(staleTracker, "idea", controlledEntropy([5004]));
  expect(oldToken.generation).not.toBe(newToken.generation);
  expect(oldToken.requestId).not.toBe(newToken.requestId);
  expect(assistanceRequestIsCurrent(staleTracker, oldToken.generation)).toBe(false);
  expect(finishAssistanceRequest(staleTracker, oldToken.generation)).toBe(false);
  expect(finishAssistanceRequest(staleTracker, newToken.generation)).toBe(true);
});

test("session context is bounded to 2048 raw Unicode code points including spaces", () => {
  expect(maxSessionContext).toBe(2048);
  expect(validateSessionContext("x".repeat(2048))).toBeUndefined();
  expect(validateSessionContext("x".repeat(2049))).toContain("under 2048 characters");
  expect(validateSessionContext("😀".repeat(2048))).toBeUndefined();
  expect(validateSessionContext("😀".repeat(2049))).toContain("under 2048 characters");
  expect(validateSessionContext(` ${"x".repeat(2046)} `)).toBeUndefined();
  expect(validateSessionContext(` ${"x".repeat(2047)} `)).toContain("under 2048 characters");
});

test("session context rides only with nonblank reply requests and is validated before any id", async () => {
  vi.mocked(invoke).mockReset();
  const tracker = createAssistanceTracker();

  vi.mocked(invoke).mockResolvedValueOnce({
    kind: "reply",
    english: "Synthetic.",
    spanish: "Sintético.",
  });
  await requestAssistance(
    tracker,
    "reply",
    "Question",
    controlledEntropy([7001]),
    false,
    "  Sprint planning goal  ",
  );
  expect(invoke).toHaveBeenLastCalledWith("request_assistance", {
    requestId: 7001,
    action: "reply",
    text: "Question",
    sessionContext: "  Sprint planning goal  ",
  });

  vi.mocked(invoke).mockResolvedValueOnce({
    kind: "reply",
    english: "Synthetic.",
    spanish: "Sintético.",
  });
  await requestAssistance(
    tracker,
    "reply",
    "Question",
    controlledEntropy([7002]),
    true,
    "   ",
  );
  expect(invoke).toHaveBeenLastCalledWith("request_assistance", {
    requestId: 7002,
    action: "reply",
    text: "Question",
    includeProfile: true,
  });

  vi.mocked(invoke).mockResolvedValueOnce({ kind: "idea", english: "Synthetic." });
  await requestAssistance(tracker, "idea", "Idea", controlledEntropy([7003]), true, "Goal");
  expect(invoke).toHaveBeenLastCalledWith("request_assistance", {
    requestId: 7003,
    action: "idea",
    text: "Idea",
  });
  expect(invoke).toHaveBeenCalledTimes(3);

  const oversized = await requestAssistance(
    tracker,
    "reply",
    "Question",
    controlledEntropy([7004]),
    false,
    "x".repeat(2049),
  );
  expect(oversized).toEqual({
    current: true,
    error: "Keep the session context under 2048 characters.",
  });
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(tracker.active).toBeNull();
});
