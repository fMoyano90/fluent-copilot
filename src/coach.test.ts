import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import {
  boundedHistory,
  cancelCoachRequest,
  coachErrorMessage,
  createCoachTracker,
  maxAttemptChars,
  maxContextChars,
  maxHistoryChars,
  maxHistoryTurns,
  parseCoachResult,
  runCoachRequest,
  validateAttempt,
  validatePracticeContext,
} from "./coach";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

beforeEach(() => {
  vi.mocked(invoke).mockReset();
});

test("validates attempt and practice context bounds by Unicode code points", () => {
  expect(validateAttempt("   ")).not.toBeNull();
  expect(validateAttempt("a".repeat(maxAttemptChars))).toBeNull();
  expect(validateAttempt("a".repeat(maxAttemptChars + 1))).not.toBeNull();
  expect(validatePracticeContext("b".repeat(maxContextChars))).toBeNull();
  expect(validatePracticeContext("b".repeat(maxContextChars + 1))).not.toBeNull();
});

test("bounds history to the latest 20 turns and 8,000 Unicode code points", () => {
  const turns = Array.from({ length: 25 }, (_, i) => ({
    coach: `Question ${i}?`,
    attempt: `Answer ${i}.`,
  }));
  const trimmed = boundedHistory(turns);
  expect(trimmed).toHaveLength(maxHistoryTurns);
  expect(trimmed[0]?.coach).toBe("Question 5?");
  expect(trimmed[19]?.coach).toBe("Question 24?");

  const longTurns = Array.from({ length: 5 }, (_, i) => ({
    coach: `C${i}-${"x".repeat(997)}`,
    attempt: `A${i}-${"y".repeat(1497)}`,
  }));
  const charTrimmed = boundedHistory(longTurns);
  expect(charTrimmed).toHaveLength(3);
  expect(charTrimmed[0]?.coach.startsWith("C2-")).toBe(true);
  expect(charTrimmed[2]?.coach.startsWith("C4-")).toBe(true);
  const totalChars = charTrimmed.reduce(
    (sum, turn) => sum + turn.coach.length + turn.attempt.length,
    0,
  );
  expect(totalChars).toBeLessThanOrEqual(maxHistoryChars);
});

test("parses valid start, turn, and summary results and rejects malformed payloads", () => {
  expect(
    parseCoachResult(
      {
        kind: "start",
        coachEnglish: "Walk me through your latest release.",
        coachSpanish: "Cuéntame sobre tu último lanzamiento.",
        hint: {
          keywords: ["rollout", "latency"],
          structureCue: "Contexto + resultado",
          fullEnglish: "We rolled out a faster translation path.",
          fullSpanish: "Desplegamos una ruta de traducción más rápida.",
        },
      },
      "start",
    ),
  ).toMatchObject({ kind: "start" });

  expect(
    parseCoachResult(
      {
        kind: "turn",
        feedback: {
          workedWell: "Claro y directo.",
          naturalEnglish: "We rolled it out safely.",
          adjustment: "",
        },
        coachEnglish: "Any regressions?",
        coachSpanish: "¿Hubo regresiones?",
      },
      "turn",
    ),
  ).toMatchObject({ kind: "turn", hint: undefined });

  expect(
    parseCoachResult(
      {
        kind: "hint",
        hint: {
          keywords: ["cache", "prefix"],
          structureCue: "Cambio + beneficio",
          fullEnglish: "We kept the static prefix first so prompt caching hits.",
          fullSpanish: "Dejamos el prefijo estático primero para aprovechar el caché.",
        },
      },
      "hint",
    ),
  ).toMatchObject({ kind: "hint" });

  expect(
    parseCoachResult(
      {
        kind: "summary",
        strengths: ["Directo."],
        patterns: ["Usa contracciones naturales."],
      },
      "summary",
    ),
  ).toMatchObject({ kind: "summary" });

  expect(parseCoachResult({ kind: "summary", strengths: [], patterns: ["x"] }, "summary")).toBe(
    null,
  );
  expect(parseCoachResult({ kind: "start", coachEnglish: "Hi" }, "start")).toBe(null);
});

test("maps allowlisted errors and hides unknown raw strings", () => {
  expect(coachErrorMessage("OpenAI rate limit reached. Retry later.")).toContain("límite temporal");
  expect(coachErrorMessage("raw provider body secret-token")).not.toContain("secret-token");
});

test("cancelCoachRequest cancels active native request and discards stale result", async () => {
  let resolveFirst!: (value: unknown) => void;
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "cancel_coach") return null;
    return new Promise((resolve) => {
      resolveFirst = resolve;
    });
  });

  const tracker = createCoachTracker();
  const pending = runCoachRequest(tracker, {
    kind: "start",
    scenario: "standup",
    level: "independent",
    history: [],
  });
  expect(tracker.active).not.toBeNull();
  const activeId = tracker.active?.requestId;

  cancelCoachRequest(tracker);
  expect(vi.mocked(invoke)).toHaveBeenCalledWith("cancel_coach", { requestId: activeId });

  resolveFirst({
    kind: "start",
    coachEnglish: "Late turn",
    coachSpanish: "Turno tardío",
  });
  expect(await pending).toBeNull();
});
