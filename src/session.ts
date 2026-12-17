import {
  type FinalSegment,
  type Language,
  type Source,
  type Sources,
  translationForSegment,
} from "./audio";

export const sources = ["mic", "system"] as const;
export const names = { mic: "Micrófono", system: "Audio del sistema" };
export const languageNames = { en: "Inglés", es: "Español" };
export const target = { en: "es", es: "en" } as const;

export const defaults = {
  deepgram: true,
  openai: true,
  useProfile: false,
  mic: true,
  system: true,
  micDevice: "",
  systemDevice: "",
  language: "en" as Language,
  opacity: 38,
};
export type Preferences = typeof defaults;
export const preferenceKey = "fluent.preferences.v1";

export function readPreferences(): Preferences {
  try {
    const data = JSON.parse(localStorage.getItem(preferenceKey) ?? "null");
    const prefs = { ...defaults };
    for (const key of ["mic", "system", "deepgram", "openai", "useProfile"] as const) {
      if (typeof data?.[key] === "boolean") prefs[key] = data[key];
    }
    for (const key of ["micDevice", "systemDevice"] as const) {
      if (typeof data?.[key] === "string" && /^[a-f0-9]{16}$/i.test(data[key]))
        prefs[key] = data[key];
    }
    if (data?.language === "es") prefs.language = "es";
    if (Number.isInteger(data?.opacity) && data.opacity >= 8 && data.opacity <= 100)
      prefs.opacity = data.opacity;
    return prefs;
  } catch {
    return { ...defaults };
  }
}

export interface Line {
  speakerScope?: string;
  speaker?: number;
  key: string;
  source: Source;
  language: Language;
  time: number;
  text: string;
  translation?: string;
}

function normalizedWords(text: string) {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function matchesPlayback(mic: string[], system: string[]) {
  if (mic.length === 3 && system.length !== 3) return false;
  if (` ${system.join(" ")} `.includes(` ${mic.join(" ")} `)) return true;
  // Allow one small suffix difference in long turns, never extra words or changed numbers.
  if (mic.length < 8 || mic.length !== system.length) return false;
  let changed = false;
  return mic.every((word, index) => {
    const other = system[index];
    if (word === other) return true;
    if (changed) return false;
    changed = true;
    const [short, long] = word.length < other.length ? [word, other] : [other, word];
    return (
      short.length >= 3 && long.startsWith(short) && /^\p{L}{1,2}$/u.test(long.slice(short.length))
    );
  });
}

export function conversation(status?: Sources): Line[] {
  if (!status) return [];
  const lines = sources
    .flatMap((source, index) => {
      const { transcription: t, translation } = status[index];
      return t.finals
        .map((segment) => ({
          key: `${source}:${t.session}:${segment.id}`,
          source,
          speaker: source === "system" ? segment.speaker : undefined,
          speakerScope: source === "system" ? `${t.session}:${segment.connection ?? 0}` : undefined,
          language: t.language,
          time: segment.captured_at,
          text: segment.text,
          translation:
            translation.session === t.session
              ? translationForSegment(translation, segment.id)
              : undefined,
        }))
        .reverse();
    })
    .sort((a, b) => b.time - a.time);
  // Finalization times can arrive in either order. Keep short replies and mixed speech.
  const playback = lines.filter((line) => line.source === "system");
  if (!playback.length) return lines;
  // One system final may have been split into multiple speakers, unlike its microphone echo.
  const groups = new Map<number, typeof playback>();
  for (const turn of playback) {
    if (turn.speaker === undefined) continue;
    const group = groups.get(turn.time);
    if (group) group.unshift(turn);
    else groups.set(turn.time, [turn]);
  }
  for (const group of groups.values()) {
    if (group.length > 1) {
      playback.push({ ...group[0], text: group.map((turn) => turn.text).join(" ") });
    }
  }
  const playbackWords = playback.map((line) => ({ line, words: normalizedWords(line.text) }));
  const pairs = new Map<
    string,
    { language: Language; first: number; second: number; duration: number }[]
  >();
  const byConnection = new Map<FinalSegment["connection"], FinalSegment[]>();
  for (const final of status[1].transcription.finals) {
    const group = byConnection.get(final.connection);
    if (group) group.push(final);
    else byConnection.set(final.connection, [final]);
  }
  for (const finals of byConnection.values()) {
    finals.sort((a, b) => a.start_ms - b.start_ms);
    for (let index = 1; index < finals.length; index++) {
      const first = finals[index - 1];
      const second = finals[index];
      if (Math.abs(second.start_ms - (first.start_ms + first.duration_ms)) > 150) continue;
      const words = [...normalizedWords(first.text), ...normalizedWords(second.text)];
      if (words.length < 8) continue;
      const key = words.join(" ");
      const candidate = {
        language: status[1].transcription.language,
        first: first.captured_at,
        second: second.captured_at,
        duration: second.duration_ms,
      };
      const candidates = pairs.get(key);
      if (candidates) candidates.push(candidate);
      else pairs.set(key, [candidate]);
    }
  }
  return lines.filter((line) => {
    if (line.source === "system") return true;
    const words = normalizedWords(line.text);
    if (words.length < 3) return true;
    const windowMs = words.length === 3 ? 1000 : words.length >= 8 ? 2000 : 1500;
    if (words.length >= 8) {
      const candidates = pairs.get(words.join(" "));
      if (
        candidates?.some(
          (pair) =>
            pair.language === line.language &&
            Math.abs(pair.second - line.time) <= windowMs &&
            pair.first <= line.time + windowMs &&
            pair.first >= line.time - windowMs - pair.duration,
        )
      ) {
        return false;
      }
    }
    return !playbackWords.some(
      ({ line: other, words: otherWords }) =>
        other.language === line.language &&
        Math.abs(other.time - line.time) <= windowMs &&
        matchesPlayback(words, otherWords),
    );
  });
}

// FC-043: optional prior-turn history for replies. Only typed questions with no
// anchor pass `questionKey` as undefined; manual Responder and automatic replies
// carry a key and are anchored before that turn. `lines` is newest-first;
// baselines are the newest segment ids seen when each consent started. A missing
// string anchor fails closed. Stops at the first turn exceeding 20 turns or 6000
// Unicode code points.
export const maxRecentTurns = 20;
export const maxRecentCharacters = 6000;

export interface RecentTurn {
  source: Source;
  text: string;
  speaker?: number;
}

export interface RecentConversation {
  includeMicrophone: boolean;
  turns: RecentTurn[];
}

export function recentTurns(
  lines: Line[],
  questionKey: string | undefined,
  systemAfter: number,
  micAfter?: number,
): RecentTurn[] {
  let candidates: Line[];
  if (questionKey === undefined) {
    candidates = lines;
  } else {
    const start = lines.findIndex((line) => line.key === questionKey);
    if (start < 0) return [];
    candidates = lines.slice(start + 1);
  }
  const turns: RecentTurn[] = [];
  let budget = maxRecentCharacters;
  for (const line of candidates) {
    if (!line.text.trim()) continue;
    const id = Number(line.key.split(":")[2]);
    if (!Number.isSafeInteger(id)) continue;
    if (line.source === "mic") {
      if (micAfter === undefined || id <= micAfter) continue;
    } else if (id <= systemAfter) continue;
    const size = [...line.text].length;
    if (turns.length === maxRecentTurns || size > budget) break;
    budget -= size;
    turns.push({
      source: line.source,
      text: line.text,
      ...(line.source === "system" && line.speaker !== undefined ? { speaker: line.speaker } : {}),
    });
  }
  return turns.reverse();
}
