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
  createAssistanceTracker,
  emptyAssistanceTimings,
  finishAssistanceRequest,
  generateRequestId,
  maxSessionContext,
  parseAssistanceIdea,
  parseAssistanceReply,
  recordAssistanceAttempt,
  recordAssistanceSuccess,
  requestAssistance,
  type AssistanceAction,
  type AssistanceObserver,
  type AssistanceTracker,
  type AssistanceUsage,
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

function requestWith(
  tracker: AssistanceTracker,
  action: AssistanceAction,
  text: string,
  id: number,
  observer?: AssistanceObserver,
) {
  return requestAssistance(
    tracker,
    action,
    text,
    controlledEntropy([id]),
    false,
    "",
    undefined,
    observer,
  );
}

async function requestResolved(
  tracker: AssistanceTracker,
  action: AssistanceAction,
  response: unknown,
  id: number,
  observer?: AssistanceObserver,
) {
  vi.mocked(invoke).mockResolvedValueOnce(response);
  return requestWith(tracker, action, "Synthetic request.", id, observer);
}

function recordingObserver() {
  const successes: { elapsedMs: number; usage?: AssistanceUsage }[] = [];
  return {
    successes,
    observer: {
      onRequest: vi.fn(),
      onSuccess: (elapsedMs: number, usage?: AssistanceUsage) =>
        successes.push({ elapsedMs, usage }),
    },
  };
}

test("disclosure explains manual reply sending to OpenAI with profile and session context", () => {
  vi.mocked(invoke).mockReset();
  const disclosure = assistanceDisclosure;
  expect(disclosure).toMatch(/responder/i);
  expect(disclosure).toMatch(/openai/i);
  expect(disclosure).toMatch(/perfil/i);
  expect(disclosure).toMatch(/contexto de sesión/i);
  expect(disclosure).toMatch(/env[ií]a|env[ií]o/i);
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

test("recent conversation accompanies replies with note and profile but never idea or draft", async () => {
  vi.mocked(invoke).mockReset();
  const tracker = createAssistanceTracker();
  const recentConversation = {
    includeMicrophone: true,
    turns: [{ source: "mic" as const, text: "Synthetic prior turn." }],
  };
  vi.mocked(invoke).mockResolvedValueOnce({
    kind: "reply",
    english: "Synthetic.",
    spanish: "Sintético.",
  });
  await requestAssistance(
    tracker,
    "reply",
    "Synthetic question?",
    controlledEntropy([9001]),
    true,
    "Synthetic note.",
    recentConversation,
  );
  expect(invoke).toHaveBeenLastCalledWith("request_assistance", {
    requestId: 9001,
    action: "reply",
    text: "Synthetic question?",
    includeProfile: true,
    sessionContext: "Synthetic note.",
    recentConversation,
  });
  for (const [index, action] of (["idea", "draft"] as const).entries()) {
    vi.mocked(invoke).mockResolvedValueOnce({ kind: "idea", english: "Synthetic." });
    await requestAssistance(
      tracker,
      action,
      "Idea sintética.",
      controlledEntropy([9002 + index]),
      true,
      "Synthetic note.",
      recentConversation,
    );
    expect(invoke).toHaveBeenLastCalledWith("request_assistance", {
      requestId: 9002 + index,
      action,
      text: "Idea sintética.",
    });
  }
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

test("validates optional usage sibling and keeps it out of results", async () => {
  vi.mocked(invoke).mockReset();
  const usage = { input_tokens: 12, output_tokens: 3 };
  const valid = [
    {
      action: "reply" as const,
      response: {
        kind: "reply",
        english: " Synthetic reply. ",
        spanish: " Respuesta sintética. ",
        usage,
      },
      result: { kind: "reply", english: "Synthetic reply.", spanish: "Respuesta sintética." },
      expectedUsage: usage,
    },
    {
      action: "idea" as const,
      response: {
        kind: "idea",
        english: " Synthetic. ",
        usage: { input_tokens: 0, output_tokens: 0 },
      },
      result: { kind: "idea", english: "Synthetic." },
      expectedUsage: { input_tokens: 0, output_tokens: 0 },
    },
    {
      action: "reply" as const,
      response: { kind: "reply", english: "Legacy.", spanish: "Legado." },
      result: { kind: "reply", english: "Legacy.", spanish: "Legado." },
      expectedUsage: undefined,
    },
    {
      action: "idea" as const,
      response: {
        kind: "idea",
        english: "Maximum.",
        usage: { input_tokens: Number.MAX_SAFE_INTEGER, output_tokens: Number.MAX_SAFE_INTEGER },
      },
      result: { kind: "idea", english: "Maximum." },
      expectedUsage: {
        input_tokens: Number.MAX_SAFE_INTEGER,
        output_tokens: Number.MAX_SAFE_INTEGER,
      },
    },
  ];
  const tracker = createAssistanceTracker();
  const { successes, observer } = recordingObserver();
  for (const [index, item] of valid.entries()) {
    const parse = item.action === "reply" ? parseAssistanceReply : parseAssistanceIdea;
    expect(parse(item.response)).toEqual(item.result);
    const outcome = await requestResolved(
      tracker,
      item.action,
      item.response,
      8101 + index,
      observer,
    );
    expect(outcome).toEqual({ current: true, result: item.result });
    expect(Object.keys(outcome.result ?? {}).sort()).toEqual(Object.keys(item.result).sort());
    expect(successes[index]?.usage).toEqual(item.expectedUsage);
    expect(successes[index]?.elapsedMs).toBeGreaterThanOrEqual(0);
  }
  expect(successes).toHaveLength(valid.length);

  const reply = { kind: "reply", english: "Synthetic.", spanish: "Sintético." };
  const idea = { kind: "idea", english: "Synthetic." };
  for (const invalidUsage of [
    null,
    [],
    "12",
    12,
    {},
    { input_tokens: 1 },
    { output_tokens: 1 },
    { input_tokens: 1, output_tokens: 2, extra: 3 },
    { input_tokens: -1, output_tokens: 2 },
    { input_tokens: 1, output_tokens: -1 },
    { input_tokens: 1.5, output_tokens: 2 },
    { input_tokens: "1", output_tokens: 2 },
    { input_tokens: null, output_tokens: 2 },
    { input_tokens: true, output_tokens: 2 },
    { input_tokens: Number.MAX_SAFE_INTEGER + 1, output_tokens: 2 },
    { input_tokens: 1, output_tokens: Number.MAX_SAFE_INTEGER + 1 },
    { input_tokens: Infinity, output_tokens: 0 },
    { input_tokens: NaN, output_tokens: 0 },
  ]) {
    expect(() => parseAssistanceReply({ ...reply, usage: invalidUsage })).toThrow(
      assistanceErrors.invalidResponse,
    );
    expect(() => parseAssistanceIdea({ ...idea, usage: invalidUsage })).toThrow(
      assistanceErrors.invalidResponse,
    );
  }
  for (const invalid of [
    { ...reply, usage, extra: "unrelated" },
    { ...reply, usage: undefined },
    { ...idea, usage, extra: "unrelated" },
    { ...idea, usage: undefined },
  ]) {
    expect(() => parseAssistanceReply(invalid)).toThrow(assistanceErrors.invalidResponse);
    expect(() => parseAssistanceIdea(invalid)).toThrow(assistanceErrors.invalidResponse);
  }

  const malformed = await requestResolved(
    tracker,
    "reply",
    { ...reply, usage: { input_tokens: 1 } },
    8109,
    observer,
  );
  expect(malformed).toEqual({ current: true, error: assistanceErrors.invalidResponse });
  expect(successes).toHaveLength(valid.length);
});

test("assistance timings aggregate reported usage safely per category", async () => {
  vi.mocked(invoke).mockReset();
  const tracker = createAssistanceTracker();
  const zeroUsage = { input_tokens: 0, output_tokens: 0, reports: 0 };
  let timings = emptyAssistanceTimings;
  const observerFor = (key: "manualReply" | "ideaDraft") => ({
    onRequest: () => {
      timings = recordAssistanceAttempt(timings, key);
    },
    onSuccess: (elapsedMs: number, usage?: AssistanceUsage) => {
      timings = recordAssistanceSuccess(timings, key, elapsedMs, usage);
    },
  });
  for (const key of ["manualReply", "autoReply", "ideaDraft"] as const) {
    expect(timings[key].usage).toEqual(zeroUsage);
  }
  const cases = [
    {
      key: "manualReply" as const,
      action: "reply" as const,
      response: {
        kind: "reply",
        english: "A",
        spanish: "B",
        usage: { input_tokens: 10, output_tokens: 4 },
      },
      expected: {
        attempts: 1,
        successes: 1,
        usage: { input_tokens: 10, output_tokens: 4, reports: 1 },
      },
    },
    {
      key: "manualReply" as const,
      action: "reply" as const,
      response: { kind: "reply", english: "Legacy", spanish: "Viejo" },
      expected: {
        attempts: 2,
        successes: 2,
        usage: { input_tokens: 10, output_tokens: 4, reports: 1 },
      },
    },
    {
      key: "ideaDraft" as const,
      action: "idea" as const,
      response: { kind: "idea", english: "Hola", usage: { input_tokens: 0, output_tokens: 0 } },
      expected: {
        attempts: 1,
        successes: 1,
        usage: { input_tokens: 0, output_tokens: 0, reports: 1 },
      },
    },
    {
      key: "ideaDraft" as const,
      action: "draft" as const,
      response: { kind: "idea", english: "Hello", usage: { input_tokens: 7, output_tokens: 5 } },
      expected: {
        attempts: 2,
        successes: 2,
        usage: { input_tokens: 7, output_tokens: 5, reports: 2 },
      },
    },
  ];
  for (const [index, item] of cases.entries()) {
    await requestResolved(tracker, item.action, item.response, 8301 + index, observerFor(item.key));
    expect(timings[item.key]).toMatchObject(item.expected);
  }

  const malformed = await requestResolved(
    tracker,
    "idea",
    { kind: "idea", english: "Bad", usage: { input_tokens: 3 } },
    8310,
    observerFor("ideaDraft"),
  );
  expect(malformed).toEqual({ current: true, error: assistanceErrors.invalidResponse });
  expect(timings.ideaDraft).toMatchObject({
    attempts: 3,
    successes: 2,
    usage: { input_tokens: 7, output_tokens: 5, reports: 2 },
  });

  // MAX_SAFE_INTEGER + 1 saturates like Rust usage metrics.
  const saturated = {
    input_tokens: Number.MAX_SAFE_INTEGER,
    output_tokens: Number.MAX_SAFE_INTEGER,
    reports: Number.MAX_SAFE_INTEGER,
  };
  timings = {
    ...emptyAssistanceTimings,
    manualReply: { ...emptyAssistanceTimings.manualReply, usage: saturated },
  };
  await requestResolved(
    tracker,
    "reply",
    {
      kind: "reply",
      english: "Overflow",
      spanish: "Tope",
      usage: { input_tokens: 1, output_tokens: 1 },
    },
    8311,
    observerFor("manualReply"),
  );
  expect(timings.manualReply.usage).toEqual(saturated);
  for (const key of ["manualReply", "autoReply", "ideaDraft"] as const) {
    expect(emptyAssistanceTimings[key].usage).toEqual(zeroUsage);
  }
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
  const { successes, observer } = recordingObserver();
  vi.mocked(invoke)
    .mockReturnValueOnce(pending.promise)
    .mockReturnValueOnce(cancelPending.promise);
  const outcomePromise = requestWith(
    tracker,
    "reply",
    "Synthetic context.",
    requestId,
    observer,
  );
  expect(tracker.active?.action).toBe("reply");
  expect(tracker.active?.requestId).toBe(requestId);
  const cancelling = cancelAssistance(tracker);
  expect(invoke).toHaveBeenLastCalledWith("cancel_assistance", { requestId });
  pending.resolve({
    kind: "reply",
    english: "Late synthetic reply.",
    spanish: "Tarde.",
    usage: { input_tokens: 9, output_tokens: 4 },
  });
  await expect(outcomePromise).resolves.toEqual({ current: false });
  cancelPending.resolve(undefined);
  await cancelling;
  expect(successes).toHaveLength(0);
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
  const { successes, observer } = recordingObserver();
  vi.mocked(invoke).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const firstOutcome = requestWith(
    tracker,
    "reply",
    "First synthetic context.",
    firstId,
    observer,
  );
  const secondOutcome = requestWith(
    tracker,
    "idea",
    "Segunda idea sintética.",
    secondId,
    observer,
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
  second.resolve({
    kind: "idea",
    english: "New synthetic English.",
    usage: { input_tokens: 2, output_tokens: 1 },
  });
  await expect(secondOutcome).resolves.toEqual({
    current: true,
    result: { kind: "idea", english: "New synthetic English." },
  });
  first.resolve({
    kind: "reply",
    english: "Stale synthetic reply.",
    spanish: "Tarde.",
    usage: { input_tokens: 8, output_tokens: 3 },
  });
  await expect(firstOutcome).resolves.toEqual({ current: false });
  expect(successes).toHaveLength(1);
  expect(successes[0]).toEqual({
    elapsedMs: expect.any(Number),
    usage: { input_tokens: 2, output_tokens: 1 },
  });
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
