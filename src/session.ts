import { type Language, type Source, type Sources, translationForSegment } from "./audio";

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
  key: string;
  source: Source;
  language: Language;
  time: number;
  text: string;
  translation?: string;
}

export function conversation(status?: Sources): Line[] {
  if (!status) return [];
  return sources
    .flatMap((source, index) => {
      const { transcription: t, translation } = status[index];
      return t.finals
        .map((segment) => ({
          key: `${source}:${t.session}:${segment.id}`,
          source,
          language: t.language,
          time: segment.captured_at,
          text: segment.text,
          translation: translationForSegment(translation, segment.id),
        }))
        .reverse();
    })
    .sort((a, b) => b.time - a.time);
}
