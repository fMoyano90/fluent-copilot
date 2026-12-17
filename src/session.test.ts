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

test("recentTurns keeps the latest twenty prior turns", () => {
  const lines = newestFirst([
    ...Array.from({ length: 21 }, (_, index) =>
      priorTurn("system", index + 1, `Turn ${index + 1}`, (index + 1) * 1000),
    ),
    question(22, 30_000),
  ]);
  const turns = recentTurns(lines, "system:1:22", 0);
  expect(turns).toHaveLength(20);
  expect(turns[0]).toEqual({ source: "system", text: "Turn 2" });
  expect(turns.at(-1)).toEqual({ source: "system", text: "Turn 21" });
});

test("recentTurns keeps the latest contiguous suffix within 6000 raw code points", () => {
  // Each turn is 2000 code points but 3999 UTF-16 units.
  const chunk = (index: number) => `${index}${"😀".repeat(1999)}`;
  const lines = newestFirst([
    ...Array.from({ length: 4 }, (_, index) =>
      priorTurn("system", index + 1, chunk(index + 1), (index + 1) * 1000),
    ),
    question(5, 9000),
  ]);
  const turns = recentTurns(lines, "system:1:5", 0);
  expect(turns.map((turn) => turn.text[0])).toEqual(["2", "3", "4"]);
  expect(turns.map((turn) => [...turn.text].length)).toEqual([2000, 2000, 2000]);
});

test("recentTurns drops a turn that alone exceeds the budget instead of truncating it", () => {
  const oversized = priorTurn("system", 1, "😀".repeat(6001), 1000);
  const exact = priorTurn("system", 1, "😀".repeat(6000), 1000);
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

test("recentTurns without a question anchor takes newest eligible turns with independent baselines", () => {
  const lines = newestFirst([
    priorTurn("system", 10, "Old system.", 1000, 0),
    priorTurn("mic", 6, "Old mic.", 1500),
    priorTurn("system", 12, "Consented system one.", 2000, 1),
    priorTurn("mic", 8, "At-baseline mic.", 2500),
    priorTurn("system", 13, "Consented system two.", 3000),
    priorTurn("mic", 9, "Consented mic.", 3500),
    priorTurn("system", 14, "Newest system.", 4000),
  ]);
  expect(recentTurns(lines, undefined, 11, 8)).toEqual([
    { source: "system", text: "Consented system one.", speaker: 1 },
    { source: "system", text: "Consented system two." },
    { source: "mic", text: "Consented mic." },
    { source: "system", text: "Newest system." },
  ]);
  expect(recentTurns(lines, undefined, 11)).toEqual([
    { source: "system", text: "Consented system one.", speaker: 1 },
    { source: "system", text: "Consented system two." },
    { source: "system", text: "Newest system." },
  ]);
});

test("recentTurns fails closed when a string question anchor is missing", () => {
  const lines = newestFirst([
    priorTurn("system", 12, "Recent system turn.", 1000),
    priorTurn("mic", 9, "Recent mic turn.", 2000),
  ]);
  expect(recentTurns(lines, "system:1:999", 0, 0)).toEqual([]);
  expect(recentTurns(lines, "", 0, 0)).toEqual([]);
});

test("recentTurns stops at an older question anchor and honors the microphone baseline", () => {
  const lines = newestFirst([
    priorTurn("mic", 4, "Pre-consent mic.", 1000),
    priorTurn("system", 9, "Before question.", 2000, 0),
    priorTurn("mic", 5, "Consented mic.", 3000),
    question(11, 4000),
    priorTurn("system", 12, "After question.", 5000),
    priorTurn("mic", 6, "After question mic.", 6000),
  ]);
  expect(recentTurns(lines, "system:1:11", 8, 4)).toEqual([
    { source: "system", text: "Before question.", speaker: 0 },
    { source: "mic", text: "Consented mic." },
  ]);
});

test("recentTurns anchors history to a microphone question", () => {
  const lines = newestFirst([
    priorTurn("mic", 6, "Pre-consent mic.", 500),
    priorTurn("system", 12, "Before mic question.", 1000),
    priorTurn("mic", 7, "Current mic question?", 2000),
    priorTurn("system", 13, "After mic question.", 3000),
  ]);
  expect(recentTurns(lines, "mic:1:7", 11, 6)).toEqual([
    { source: "system", text: "Before mic question." },
  ]);
});

test("recentTurns skips blank turns and returns original text without translations", () => {
  const lines = newestFirst([
    priorTurn("system", 12, "   ", 1000),
    { ...priorTurn("mic", 7, "Original mic.", 2000), translation: "Traducción mic." },
    {
      ...priorTurn("system", 13, "Original system.", 3000, 2),
      translation: "Traducción sistema.",
    },
  ]);
  expect(recentTurns(lines, undefined, 11, 6)).toEqual([
    { source: "mic", text: "Original mic." },
    { source: "system", text: "Original system.", speaker: 2 },
  ]);
});
