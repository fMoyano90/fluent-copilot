import { expect, test } from "vitest";
import { type Line, recentTurns } from "./session";

function priorTurn(
  source: "mic" | "system",
  id: number,
  text: string,
  time: number,
  speaker?: number,
): Line {
  return {
    key: `${source}:1:${id}`,
    source,
    language: "en",
    time,
    text,
    ...(speaker === undefined ? {} : { speaker }),
  };
}

// conversation() yields newest first; recentTurns must answer oldest first.
function newestFirst(lines: Line[]) {
  return [...lines].sort((a, b) => b.time - a.time);
}

function question(id: number, time: number) {
  return priorTurn("system", id, "Current question?", time);
}

test("recentTurns returns consented prior turns oldest first and stops at the question", () => {
  const lines = newestFirst([
    priorTurn("system", 10, "Baseline question?", 10_000),
    priorTurn("system", 11, "We need to ship this tomorrow.", 10_500, 1),
    priorTurn("mic", 5, "Okay", 11_000),
    question(12, 12_000),
    priorTurn("system", 13, "Later system statement.", 13_000),
    priorTurn("mic", 6, "Later microphone speech.", 13_500),
  ]);
  expect(recentTurns(lines, "system:1:12", 10, 4)).toEqual([
    { source: "system", text: "We need to ship this tomorrow.", speaker: 1 },
    { source: "mic", text: "Okay" },
  ]);
});

test("recentTurns never returns microphone turns without a microphone baseline", () => {
  const lines = newestFirst([
    priorTurn("mic", 5, "Okay", 11_000),
    priorTurn("system", 11, "We need to ship this tomorrow.", 10_500, 1),
    question(12, 12_000),
  ]);
  expect(recentTurns(lines, "system:1:12", 10)).toEqual([
    { source: "system", text: "We need to ship this tomorrow.", speaker: 1 },
  ]);
});

test("recentTurns keeps the latest ten prior turns", () => {
  const lines = newestFirst([
    ...Array.from({ length: 12 }, (_, index) =>
      priorTurn("system", index + 1, `Turn ${index + 1}`, (index + 1) * 1000),
    ),
    question(13, 20_000),
  ]);
  const turns = recentTurns(lines, "system:1:13", 0);
  expect(turns).toHaveLength(10);
  expect(turns[0]).toEqual({ source: "system", text: "Turn 3" });
  expect(turns.at(-1)).toEqual({ source: "system", text: "Turn 12" });
});

test("recentTurns keeps the latest contiguous suffix within 3000 raw code points", () => {
  // Each turn is 1000 code points but 1999 UTF-16 units.
  const chunk = (index: number) => `${index}${"😀".repeat(999)}`;
  const lines = newestFirst([
    ...Array.from({ length: 4 }, (_, index) =>
      priorTurn("system", index + 1, chunk(index + 1), (index + 1) * 1000),
    ),
    question(5, 9000),
  ]);
  const turns = recentTurns(lines, "system:1:5", 0);
  expect(turns.map((turn) => turn.text[0])).toEqual(["2", "3", "4"]);
  expect(turns.map((turn) => [...turn.text].length)).toEqual([1000, 1000, 1000]);
});

test("recentTurns drops a turn that alone exceeds the budget instead of truncating it", () => {
  const oversized = priorTurn("system", 1, "😀".repeat(3001), 1000);
  const exact = priorTurn("system", 1, "😀".repeat(3000), 1000);
  expect(recentTurns(newestFirst([oversized, question(2, 2000)]), "system:1:2", 0)).toEqual([]);
  expect(recentTurns(newestFirst([exact, question(2, 2000)]), "system:1:2", 0)).toHaveLength(1);
});

test("recentTurns skips a pre-opt-in system turn without dropping later consented microphone turns", () => {
  const lines = newestFirst([
    question(20, 10_000),
    priorTurn("system", 11, "Consented system turn.", 9500, 1),
    priorTurn("system", 9, "Pre-opt-in system turn.", 9000, 0),
    priorTurn("mic", 7, "Consented microphone turn.", 8500),
    priorTurn("mic", 5, "Pre-opt-in microphone turn.", 8000),
    priorTurn("system", 8, "Older pre-opt-in system turn.", 7500),
  ]);
  expect(recentTurns(lines, "system:1:20", 10, 5)).toEqual([
    { source: "mic", text: "Consented microphone turn." },
    { source: "system", text: "Consented system turn.", speaker: 1 },
  ]);
  expect(recentTurns(lines, "system:1:20", 10)).toEqual([
    { source: "system", text: "Consented system turn.", speaker: 1 },
  ]);
});
