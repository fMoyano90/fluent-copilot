// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as audio from "./audio";
import { LiveSession } from "./LiveSession";
import { defaults, preferenceKey, readPreferences } from "./session";
import { Settings } from "./Settings";
import { useAudio } from "./useAudio";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

let root: Root;
let emit: Parameters<typeof audio.watchAudio>[0];
const stop = vi.fn();
const save = vi.fn(() => true);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
  vi.spyOn(audio, "watchAudio").mockImplementation((listener) => {
    emit = listener;
    return stop;
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test("preferences discard corrupt JSON and validate each stored value independently", () => {
  localStorage.setItem(preferenceKey, "{");
  expect(readPreferences()).toEqual(defaults);
  for (const opacity of [7, 101, 50.5]) {
    localStorage.setItem(
      preferenceKey,
      JSON.stringify({
        opacity,
        language: "fr",
        useProfile: "true",
        micDevice: "bad",
        systemDevice: "z".repeat(16),
      }),
    );
    expect(readPreferences()).toEqual(defaults);
  }
  for (const opacity of [8, 100]) {
    const valid = { opacity, language: "es", useProfile: true, micDevice: "0123456789abcdef" };
    localStorage.setItem(preferenceKey, JSON.stringify(valid));
    expect(readPreferences()).toEqual({ ...defaults, ...valid });
  }
});

function Screen({ settings = false }) {
  const controls = useAudio(defaults);
  return settings ? (
    <Settings
      prefs={{ ...defaults, useProfile: true }}
      save={save}
      audio={controls}
      saving={false}
      setSaving={vi.fn()}
    />
  ) : (
    <LiveSession
      settings={false}
      prefs={defaults}
      save={save}
      audio={controls}
      configure={vi.fn()}
    />
  );
}

async function click(label: string) {
  const button = Array.from(document.querySelectorAll("button")).find(
    (item) => item.textContent?.trim() === label,
  );
  if (!button) throw new Error(`Missing button: ${label}`);
  await act(async () => button.click());
}

test.each(["missing", "unreadable"])(
  "Settings can revoke consent for a %s profile",
  async (mode) => {
    vi.mocked(invoke).mockImplementation(async (name) => {
      if (name === "read_profile" && mode === "unreadable") throw new Error();
      return null;
    });
    await act(async () => root.render(<Screen settings />));
    await click("Mi perfil");
    await click("Desactivar perfil sin modificar el archivo");
    expect(save).toHaveBeenCalledWith(defaults);
    expect(
      vi
        .mocked(invoke)
        .mock.calls.map(([name]) => name)
        .filter((name) => name.endsWith("_profile")),
    ).toEqual(["read_profile"]);
  },
);

const idle: audio.SourceStatus = {
  meter: {
    session: 1,
    sequence: 1,
    elapsed_ms: 0,
    phase: "idle",
    input: null,
    output: null,
    peak: 0,
    signal_seen: false,
    rate: 0,
    channels: 0,
    frames: 0,
    dropped: 0,
    error: null,
  },
  transcription: {
    session: 1,
    sequence: 1,
    language: "en",
    phase: "off",
    partial: null,
    finals: [],
    error: null,
    reconnects: 0,
    dropped_frames: 0,
    latency_ms: null,
  },
  translation: {
    session: 1,
    sequence: 1,
    phase: "off",
    preview: null,
    segments: [],
    error: null,
    dropped_segments: 0,
    latency_ms: null,
  },
};

test("polling waits for both remote phases after capture stops and surfaces the final error", async () => {
  await act(async () => root.render(<Screen />));
  const system: audio.SourceStatus = {
    ...idle,
    transcription: { ...idle.transcription, language: "es", phase: "listening", partial: "Hola" },
  };
  await act(async () => emit([idle, system]));
  expect(stop).not.toHaveBeenCalled();
  expect(document.querySelector(".draft-line")?.textContent).toContain("Hola");
  await act(async () =>
    emit([
      idle,
      {
        ...idle,
        transcription: { ...idle.transcription, sequence: 2 },
        translation: { ...idle.translation, sequence: 2, phase: "active" },
      },
    ]),
  );
  expect(stop).not.toHaveBeenCalled();
  expect(document.querySelector(".draft-line")).toBeNull();
  expect(document.querySelector("select")?.value).toBe("en");
  await act(async () =>
    emit([
      idle,
      {
        ...idle,
        translation: { ...idle.translation, sequence: 3, phase: "failed", error: "Final error" },
      },
    ]),
  );
  expect(stop).toHaveBeenCalledOnce();
  await click("Iniciar sesión");
  expect(document.querySelector("dialog")?.textContent).toContain("Final error");
  expect(document.querySelectorAll(".source")[0].textContent).not.toContain("Traducción en vivo");
  expect(document.querySelectorAll(".source")[1].textContent).toContain("Traducción en vivo");
});

test("new session clears the conversation without interrupting either capture", async () => {
  const running: audio.SourceStatus = {
    meter: { ...idle.meter, phase: "running" },
    transcription: { ...idle.transcription, phase: "listening", sequence: 3 },
    translation: { ...idle.translation, phase: "active", sequence: 3 },
  };
  const old = {
    ...running,
    transcription: {
      ...running.transcription,
      sequence: 2,
      finals: [
        { id: 1, text: "Previous question", start_ms: 0, duration_ms: 100, captured_at: 1000 },
      ],
    },
  };
  vi.mocked(invoke).mockImplementation(async (name) =>
    name === "reset_session"
      ? [
          { ...running, source: "mic" },
          { ...running, source: "system" },
        ]
      : name === "request_assistance"
        ? { kind: "reply", english: "Previous answer", spanish: "Anterior" }
        : null,
  );
  await act(async () => root.render(<Screen />));
  await act(async () => emit([running, old]));
  await act(async () =>
    document.querySelector<HTMLButtonElement>(".current .context-action")?.click(),
  );
  expect(document.body.textContent).toContain("Previous answer");
  await click("Nueva sesión");
  await click("Limpiar y continuar");
  expect(invoke).toHaveBeenCalledWith("reset_session");
  expect(vi.mocked(invoke).mock.calls.some(([name]) => name === "set_capture")).toBe(false);
  await act(async () => emit([running, old]));
  expect(document.body.textContent).not.toContain("Previous");
  expect(document.querySelector(".counter")?.textContent).toContain("Contexto: 0");
  expect(document.querySelectorAll(".signal")).toHaveLength(2);
  await act(async () =>
    emit([
      running,
      {
        ...running,
        transcription: {
          ...running.transcription,
          sequence: 4,
          partial: "New speech",
        },
      },
    ]),
  );
  expect(document.querySelector(".draft-line")?.textContent).toContain("New speech");
});

test("adding an earlier turn opens suggestions alongside the latest turn", async () => {
  vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "A reply", spanish: "Respuesta" });
  await act(async () => root.render(<Screen />));
  await click("Sugerencias");
  const panel = document.querySelector<HTMLElement>("#suggestions");
  expect(panel?.hidden).toBe(true);
  const finals = [1, 2].map((id) => ({
    id,
    text: `Question ${id}`,
    start_ms: id * 500,
    duration_ms: 500,
    captured_at: id * 1000,
  }));
  await act(async () =>
    emit([idle, { ...idle, transcription: { ...idle.transcription, finals } }]),
  );
  const list = document.querySelector(".transcript .history-list");
  await act(async () => list?.querySelector<HTMLButtonElement>(".context-action")?.click());
  expect(panel?.hidden).toBe(false);
  expect(panel?.querySelector("textarea")?.value).toContain("Question 1");
  expect(panel?.querySelector(".speech")?.textContent).toBe("A reply");
  expect(panel?.querySelector(".composer input")).toBeTruthy();
  expect(document.querySelector(".transcript .current")?.textContent).toContain("Question 2");
  expect(document.querySelector(".history-list")).toBe(list);
  expect(list?.textContent).not.toContain("Question 2");
});

test("remote speaker labels follow turns into history and selected context", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  await act(async () => root.render(<Screen />));
  const finals = [0, 1, 2].map((speaker) => ({
    id: speaker + 1,
    speaker,
    text: `Turn ${speaker}`,
    start_ms: speaker * 500,
    duration_ms: 500,
    captured_at: 1000,
  }));
  await act(async () =>
    emit([idle, { ...idle, transcription: { ...idle.transcription, finals } }]),
  );
  expect(document.querySelector(".current strong")?.textContent).toBe("Participante 3");
  expect(document.querySelector(".past strong")?.textContent).toBe("Participante 2");
  await act(async () =>
    document.querySelector<HTMLButtonElement>(".current .context-action")?.click(),
  );
  expect(invoke).toHaveBeenCalledWith(
    "request_assistance",
    expect.objectContaining({
      text: "Participant 3: Turn 2",
    }),
  );
  await click("Participante 3");
  await act(async () => document.querySelector<HTMLButtonElement>("dialog[open] button")?.click());
  expect(document.querySelector(".current strong")?.textContent).toBe("Participante 1");
  expect(document.querySelector("textarea")?.value).toBe("Participant 1: Turn 2");
  const next = { ...finals[2], id: 4, text: "New turn", captured_at: 2000 };
  await act(async () =>
    emit([
      idle,
      {
        ...idle,
        transcription: {
          ...idle.transcription,
          sequence: 2,
          finals: [...finals, next],
        },
      },
    ]),
  );
  expect(document.querySelector(".current strong")?.textContent).toBe("Participante 1");
  await act(async () =>
    emit([
      idle,
      {
        ...idle,
        transcription: {
          ...idle.transcription,
          sequence: 3,
          finals: [...finals, { ...next, connection: 1 }],
        },
      },
    ]),
  );
  expect(document.querySelector(".current strong")?.textContent).toBe("Participante 3");
});

test.each(["canceled", "interrupted", "network"])("local voice handles %s", async (error) => {
  vi.mocked(invoke).mockImplementation(async (name) =>
    name === "request_assistance"
      ? { kind: "reply", english: "Synthetic reply", spanish: "Respuesta" }
      : null,
  );
  vi.stubGlobal("SpeechSynthesisUtterance", class {});
  const speak = vi.fn();
  vi.stubGlobal("speechSynthesis", {
    getVoices: () => [{ localService: true, lang: "en-US" }],
    speak,
    cancel: () => speak.mock.calls[0][0].onerror({ error }),
  });
  await act(async () => root.render(<Screen />));
  await act(async () =>
    emit([
      idle,
      {
        ...idle,
        transcription: {
          ...idle.transcription,
          finals: [{ id: 1, text: "Question", start_ms: 0, duration_ms: 500, captured_at: 1000 }],
        },
      },
    ]),
  );
  await act(async () => document.querySelector<HTMLButtonElement>(".context-action")?.click());
  await click("Escuchar");
  await click("Detener");
  expect(document.body.textContent?.includes("Se interrumpió la reproducción.")).toBe(
    error === "network",
  );
});
