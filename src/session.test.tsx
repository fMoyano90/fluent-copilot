// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  type AssistanceIdea,
  assistanceDisclosure,
  autoSuggestDisclosure,
  includeMicDisclosure,
  memoryDisclosure,
} from "./assistance";
import * as audio from "./audio";
import { LiveSession } from "./LiveSession";
import { CaptureIndicators } from "./SessionControls";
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
  vi.useRealTimers();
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

function Screen({ settings = false, background = false, prefs = defaults }) {
  const controls = useAudio(prefs);
  return settings ? (
    <Settings
      prefs={{ ...prefs, useProfile: true }}
      save={save}
      audio={controls}
      saving={false}
      setSaving={vi.fn()}
    />
  ) : (
    <>
      <CaptureIndicators audio={controls} />
      <LiveSession
        settings={background}
        prefs={prefs}
        save={save}
        audio={controls}
        configure={vi.fn()}
      />
    </>
  );
}

function accessibleName(element: Element) {
  return (
    element.getAttribute("aria-label")?.trim() ||
    element.textContent?.trim() ||
    element.getAttribute("title")?.trim() ||
    ""
  );
}

function findButton(name: string, root: ParentNode = document) {
  return (
    Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => accessibleName(button) === name,
    ) ?? null
  );
}

async function click(label: string, root: ParentNode = document) {
  const button = findButton(label, root);
  if (!button) throw new Error(`Missing button: ${label}`);
  await act(async () => button.click());
}

type SessionMode = "Responder" | "Redactar" | "Traducir";

function composerElement() {
  const composer = document.querySelector<HTMLElement>(".composer");
  if (!composer) throw new Error("Missing .composer");
  return composer;
}

function replyField() {
  const field = composerElement().querySelector<HTMLTextAreaElement>("#reply-context");
  if (!field) throw new Error("Missing #reply-context in .composer");
  return field;
}

function submitComposer() {
  const submit = composerElement().querySelector<HTMLButtonElement>('[type="submit"]');
  if (!submit) throw new Error("Missing composer submit button");
  return submit;
}

function modeButton(mode: SessionMode) {
  const button = Array.from(composerElement().querySelectorAll<HTMLButtonElement>("button")).find(
    (item) => item.textContent?.trim() === mode,
  );
  if (!button) throw new Error(`Missing composer mode: ${mode}`);
  return button;
}

function expectMode(mode: SessionMode) {
  for (const candidate of ["Responder", "Redactar", "Traducir"] as const) {
    expect(modeButton(candidate).getAttribute("aria-pressed")).toBe(String(candidate === mode));
  }
}

async function clickMode(mode: SessionMode) {
  await act(async () => modeButton(mode).click());
}

async function clickSubmit() {
  await act(async () => submitComposer().click());
}

test("resetting devices and services keeps the active profile and session language", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  const prefs = {
    ...defaults,
    language: "es" as const,
    micDevice: "0123456789abcdef",
    openai: false,
  };
  await act(async () => root.render(<Screen settings prefs={prefs} />));
  await click("Restablecer");
  await click("Guardar cambios");
  expect(save).toHaveBeenCalledWith({ ...defaults, language: "es", useProfile: true });
});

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
  expectMode("Responder");
  expect(replyField().value).toBe("");
  expect(document.querySelectorAll(".signal")).toHaveLength(2);
  expect(document.querySelector(".session-feed .signal")).toBeNull();
  expect(document.querySelectorAll(".signals meter")).toHaveLength(2);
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

test("jump to latest returns to the newest turn even without a measurable scroll anchor", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  await act(async () => root.render(<Screen />));
  const list = document.querySelector(".history-list");
  if (!list) throw new Error("Missing conversation history");
  expect(document.querySelector(".jump-live")).toBeNull();
  await act(async () => {
    list.scrollTop = 180;
    list.dispatchEvent(new Event("scroll"));
  });
  await click("Volver a lo último");
  expect(list.scrollTop).toBe(0);
  expect(document.querySelector(".jump-live")).toBeNull();
});

test("OpenAI disclosure previews on hover, stays on click and closes with Escape", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  await act(async () => root.render(<Screen />));
  const info = document.querySelector(".assistance-info");
  const tooltip = document.querySelector<HTMLElement>('[role="tooltip"]');
  if (!info || !tooltip) throw new Error("Missing assistance disclosure");
  expect(tooltip.hidden).toBe(true);
  await act(async () => {
    info.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  });
  expect(tooltip.hidden).toBe(false);
  expect(tooltip.textContent).toBe(assistanceDisclosure);
  await click("Qué se envía a OpenAI");
  await act(async () => {
    info.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
  });
  expect(tooltip.hidden).toBe(false);
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });
  expect(tooltip.hidden).toBe(true);
});

function optionInfo(descriptionId: string): HTMLButtonElement | null {
  return (
    document.getElementById(descriptionId)?.closest<HTMLButtonElement>(".assistance-info") ?? null
  );
}

test("auto suggestions disclosure lives in an info icon that never toggles the checkbox", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  await act(async () => root.render(<Screen />));
  await act(async () => emit([idle, listeningStatus(1)]));
  const box = autoSuggestions();
  const describedBy = box.getAttribute("aria-describedby") ?? "";
  const info = optionInfo(describedBy);
  if (!info) throw new Error("Missing auto suggestions info icon");
  const tooltip = document.getElementById(describedBy);
  if (!tooltip) throw new Error("Checkbox description is not linked");
  expect(describedBy).not.toBe("assistance-disclosure");
  expect(tooltip.getAttribute("role")).toBe("tooltip");
  expect(tooltip.hidden).toBe(true);
  expect(tooltip.textContent).toBe(`Sugerencias automáticas: ${autoSuggestDisclosure}`);
  expect(box.checked).toBe(false);
  await act(async () => info.click());
  expect(box.checked).toBe(false);
  expect(tooltip.hidden).toBe(false);
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });
  expect(tooltip.hidden).toBe(true);
  await act(async () => box.click());
  expect(box.checked).toBe(true);
  expect(optionInfo(describedBy)).toBe(info);
  expect(document.getElementById(describedBy)).toBe(tooltip);
});

test("compact option groups keep native checkboxes accessible with independent info icons", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  await act(async () => root.render(<Screen />));
  await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
  await act(async () => memoryBox().click());
  const groups = [
    {
      name: "Sugerencias automáticas",
      id: "auto-suggestions-disclosure",
      disclosure: autoSuggestDisclosure,
      box: autoSuggestions(),
    },
    {
      name: "Memoria conversacional",
      id: "memory-disclosure",
      disclosure: memoryDisclosure,
      box: memoryBox(),
    },
    {
      name: "Incluir mis intervenciones",
      id: "auto-mic-disclosure",
      disclosure: includeMicDisclosure,
      box: micBox(),
    },
  ];
  for (const { name, id, disclosure, box } of groups) {
    const label = box.closest("label");
    const info = optionInfo(id);
    const tooltip = document.getElementById(id);
    if (!label || !info || !tooltip) throw new Error(`Missing option group: ${name}`);
    expect(box.type).toBe("checkbox");
    expect(label.title).toBe(name);
    expect(label.querySelector(".sr-only")?.textContent).toBe(name);
    expect(label.querySelector("svg")).toBeTruthy();
    expect(label.contains(info)).toBe(false);
    expect(box.getAttribute("aria-describedby")).toBe(id);
    expect(tooltip.getAttribute("role")).toBe("tooltip");
    expect(tooltip.textContent).toBe(`${name}: ${disclosure}`);
    const checked = box.checked;
    await act(async () => info.click());
    expect(box.checked).toBe(checked);
    expect(box.getAttribute("aria-describedby")).toBe(id);
    expect(tooltip.hidden).toBe(false);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(tooltip.hidden).toBe(true);
    await act(async () => {
      info.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(tooltip.hidden).toBe(false);
    await act(async () => {
      info.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    });
    expect(tooltip.hidden).toBe(true);
  }
});

test("Responder on any turn replaces the question with its raw text and opens suggestions", async () => {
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
  for (const action of document.querySelectorAll<HTMLButtonElement>(".context-action")) {
    expect(action.title).toBe("Responder");
    expect(action.getAttribute("aria-label")).toBe("Responder");
    expect(action.getAttribute("aria-pressed")).toBeNull();
  }
  const list = document.querySelector(".transcript .history-list");
  await act(async () => list?.querySelector<HTMLButtonElement>(".context-action")?.click());
  expect(panel?.hidden).toBe(false);
  expect(replyField().value).toBe("Question 1");
  expectMode("Responder");
  expect(invoke).toHaveBeenCalledWith(
    "request_assistance",
    expect.objectContaining({ action: "reply", text: "Question 1" }),
  );
  expect(panel?.querySelector(".speech")?.textContent).toBe("A reply");
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await click("Copiar");
  expect(writeText).toHaveBeenCalledWith("A reply");
  expect(replyField()).toBeTruthy();
  expect(document.querySelector(".transcript .current")?.textContent).toContain("Question 2");
  expect(document.querySelector(".history-list")).toBe(list);
  expect(list?.textContent).not.toContain("Question 2");
  const currentAction = document.querySelector<HTMLButtonElement>(".current .context-action");
  await act(async () => currentAction?.click());
  expect(replyField().value).toBe("Question 2");
  await act(async () => currentAction?.click());
  expect(replyField().value).toBe("Question 2");
  expect(requestCalls().at(-1)?.[1]).toEqual(expect.objectContaining({ text: "Question 2" }));
  expect(requestCalls()).toHaveLength(3);
  await click("Limpiar respuesta");
  expect(replyField().value).toBe("");
  expect(panel?.querySelector(".speech")).toBeNull();
  expect(list?.textContent).toContain("Question 1");
  expect(vi.mocked(invoke).mock.calls.some(([name]) => name.endsWith("_profile"))).toBe(false);
});

test("composer exposes three modes with independent info, icon submit and one question textarea", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  await act(async () => root.render(<Screen />));
  expect(document.querySelectorAll("#reply-context")).toHaveLength(1);
  expect(document.querySelectorAll(".composer #reply-context")).toHaveLength(1);
  expect(composerElement().querySelectorAll("textarea")).toHaveLength(1);
  expectMode("Responder");
  const submitLabels = {
    Responder: "Sugerir respuesta",
    Redactar: "Redactar en inglés con OpenAI",
    Traducir: "Traducir al inglés con OpenAI",
  } as const;
  const explanations: string[] = [];
  let currentMode: SessionMode = "Responder";
  for (const mode of ["Responder", "Redactar", "Traducir"] as const) {
    const info = findButton(`Información de ${mode}`);
    if (!info) throw new Error(`Missing ${mode} info button`);
    expect(modeButton(mode).contains(info)).toBe(false);
    const tooltip = info.querySelector<HTMLElement>('[role="tooltip"]');
    if (!tooltip) throw new Error(`Missing ${mode} info tooltip`);
    expect(tooltip.hidden).toBe(true);
    await act(async () => info.click());
    expect(tooltip.hidden).toBe(false);
    expect(tooltip.textContent).toContain("OpenAI");
    expect((tooltip.textContent ?? "").length).toBeGreaterThan(30);
    explanations.push(tooltip.textContent ?? "");
    expectMode(currentMode);
    expect(requestCalls()).toHaveLength(0);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(tooltip.hidden).toBe(true);
    await clickMode(mode);
    expectMode(mode);
    currentMode = mode;
    expect(modeButton(mode).textContent?.trim()).toBe(mode);
    expect(submitComposer().getAttribute("aria-label")).toBe(submitLabels[mode]);
    expect(submitComposer().textContent?.trim()).toBe("");
  }
  expect(new Set(explanations).size).toBe(3);
});

test("composer Enter sends once while Shift+Enter and IME composition do not", async () => {
  vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "Answer", spanish: "Respuesta" });
  await act(async () => root.render(<Screen />));
  await act(async () => typeInto(replyField(), "Keyboard question"));
  const pressEnter = async (init: KeyboardEventInit = {}) => {
    await act(async () => {
      replyField().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
      );
    });
  };
  await pressEnter({ shiftKey: true });
  expect(requestCalls()).toHaveLength(0);
  await act(async () => {
    const field = replyField();
    field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    const ime = new KeyboardEvent("keydown", {
      key: "Enter",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(ime, "keyCode", { value: 229 });
    field.dispatchEvent(ime);
    field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  });
  expect(requestCalls()).toHaveLength(0);
  await pressEnter();
  expect(requestCalls()).toHaveLength(1);
  expect(requestCalls()[0][1]).toEqual({
    requestId: expect.any(Number),
    action: "reply",
    text: "Keyboard question",
  });
});

test("switching modes restores question anchor and shared idea while line Responder changes mode and sends", async () => {
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name !== "request_assistance") return null;
    const { action, text } = args as { action: string; text: string };
    return action === "reply"
      ? { kind: "reply", english: "Reply", spanish: "Respuesta" }
      : { kind: "idea", english: `English ${text}` };
  });
  await act(async () => root.render(<Screen />));
  await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
  await act(async () => memoryBox().click());
  const before = finalTurn(1, "Before question.", 10_000);
  const older = finalTurn(2, "Older question?", 11_000);
  const after = finalTurn(3, "After question.", 12_000);
  await act(async () =>
    emit([listeningStatus(2), listeningStatus(2, [before, older, after])]),
  );

  expectMode("Responder");
  await clickMode("Redactar");
  expectMode("Redactar");
  await act(async () => typeInto(replyField(), "Mi idea"));
  await click("Redactar en inglés con OpenAI");
  expect(lastReplyPayload()).toEqual({
    requestId: expect.any(Number),
    action: "draft",
    text: "Mi idea",
  });
  await clickMode("Traducir");
  expectMode("Traducir");
  expect(replyField().value).toBe("Mi idea");
  await click("Traducir al inglés con OpenAI");
  expect(lastReplyPayload()).toEqual({
    requestId: expect.any(Number),
    action: "idea",
    text: "Mi idea",
  });

  const olderAction = Array.from(
    document.querySelectorAll<HTMLElement>(".history-list article"),
  )
    .find((article) => article.querySelector(".speech")?.textContent === "Older question?")
    ?.querySelector<HTMLButtonElement>(".context-action");
  if (!olderAction) throw new Error("Missing older question Responder");
  await act(async () => olderAction.click());
  expectMode("Responder");
  expect(replyField().value).toBe("Older question?");
  expect(lastReplyPayload()).toEqual({
    requestId: expect.any(Number),
    action: "reply",
    text: "Older question?",
    recentConversation: {
      includeMicrophone: false,
      turns: [{ source: "system", text: "Before question." }],
    },
  });

  const latest = finalTurn(4, "Even later.", 13_000);
  await act(async () =>
    emit([listeningStatus(3), listeningStatus(3, [before, older, after, latest])]),
  );
  await clickMode("Redactar");
  expect(replyField().value).toBe("Mi idea");
  await clickMode("Responder");
  expect(replyField().value).toBe("Older question?");
  await click("Sugerir respuesta");
  expect(lastReplyPayload()).toEqual({
    requestId: expect.any(Number),
    action: "reply",
    text: "Older question?",
    recentConversation: {
      includeMicrophone: false,
      turns: [{ source: "system", text: "Before question." }],
    },
  });
  expect(requestCalls()).toHaveLength(4);
});

test("auto question fills an empty Responder draft and anchors history while preserving the Redactar idea", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "A", spanish: "B" });
    await act(async () => root.render(<Screen />));
    await act(async () => emit([idle, listeningStatus(1)]));
    await act(async () => memoryBox().click());
    await clickMode("Redactar");
    await act(async () => typeInto(replyField(), "Idea guardada"));
    await clickMode("Responder");
    expectMode("Responder");
    expect(replyField().value).toBe("");
    await act(async () => autoSuggestions().click());
    expect(autoSuggestions().checked).toBe(true);
    const prior = finalTurn(1, "Prior context.", 1000);
    const question = finalTurn(2, "What's next?", 2000);
    await act(async () => emit([idle, listeningStatus(2, [prior, question])]));
    expect(replyField().value).toBe("What's next?");
    expect(replyField().getAttribute("aria-label")).toBe("Pregunta actual");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(349);
    });
    expect(requestCalls()).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(requestCalls()).toHaveLength(1);
    expect(lastReplyPayload()).toEqual({
      requestId: expect.any(Number),
      action: "reply",
      text: "What's next?",
      recentConversation: {
        includeMicrophone: false,
        turns: [{ source: "system", text: "Prior context." }],
      },
    });
    await clickMode("Redactar");
    expectMode("Redactar");
    expect(replyField().value).toBe("Idea guardada");
  } finally {
    vi.useRealTimers();
  }
});

test("remote speaker labels follow turns into history and the current question", async () => {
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
      text: "Turn 2",
    }),
  );
  await click("Participante 3");
  await act(async () => document.querySelector<HTMLButtonElement>("dialog[open] button")?.click());
  expect(document.querySelector(".current strong")?.textContent).toBe("Participante 1");
  expect(replyField().value).toBe("Turn 2");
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

test("switching from translation to drafting keeps the idea and ignores a late translation", async () => {
  let finish!: (value: AssistanceIdea) => void;
  const late = new Promise<AssistanceIdea>((resolve) => {
    finish = resolve;
  });
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name !== "request_assistance") return null;
    return (args as { action: string }).action === "idea"
      ? late
      : { kind: "idea", english: "I can't work tomorrow." };
  });
  await act(async () => root.render(<Screen />));
  await clickMode("Traducir");
  expectMode("Traducir");
  expect(submitComposer().getAttribute("aria-label")).toBe("Traducir al inglés con OpenAI");
  const text = "Quiero decirle que mañana no puedo trabajar";
  await act(async () => typeInto(replyField(), text));
  await click("Traducir al inglés con OpenAI");
  expect(invoke).toHaveBeenCalledWith(
    "request_assistance",
    expect.objectContaining({ action: "idea", text }),
  );
  await clickMode("Redactar");
  expectMode("Redactar");
  expect(replyField().value).toBe(text);
  expect(submitComposer().getAttribute("aria-label")).toBe("Redactar en inglés con OpenAI");
  expect(invoke).toHaveBeenCalledWith("cancel_assistance", expect.anything());
  await click("Redactar en inglés con OpenAI");
  expect(invoke).toHaveBeenCalledWith("request_assistance", {
    requestId: expect.any(Number),
    action: "draft",
    text,
  });
  await act(async () => finish({ kind: "idea", english: "Late translation" }));
  expect(document.querySelector(".suggestion .speech")?.textContent).toBe("I can't work tomorrow.");
  vi.stubGlobal("speechSynthesis", { getVoices: () => [] });
  await click("Escuchar");
  expect(invoke).toHaveBeenCalledWith("speak_english", {
    requestId: expect.any(Number),
    text: "I can't work tomorrow.",
  });
});

test("voice setup opens macOS settings and retries native speech without a WebView voice", async () => {
  vi.stubGlobal("speechSynthesis", { getVoices: () => [] });
  let attempts = 0;
  vi.mocked(invoke).mockImplementation(async (name) => {
    if (name !== "speak_english") return null;
    if (++attempts === 1) throw "No English voice";
    return new Promise(() => {});
  });
  await act(async () => root.render(<Screen settings />));
  await click("Probar voz");
  expect(document.body.textContent).toContain("Descarga una voz en Configuración");
  await click("Abrir voces de macOS");
  expect(invoke).toHaveBeenCalledWith("open_voice_settings");
  await click("Probar voz");
  await click("Detener");
  const ids = vi
    .mocked(invoke)
    .mock.calls.filter(([name]) => name === "speak_english")
    .map(([, args]) => (args as { requestId: number }).requestId);
  expect(ids[1]).toBeGreaterThan(ids[0]);
  expect(invoke).toHaveBeenCalledWith("stop_speech", { requestId: ids[1] });
  expect(attempts).toBe(2);
});

test.each(["voice-unavailable", "language-unavailable"])(
  "falls back to cancellable native speech on %s",
  async (error) => {
    vi.mocked(invoke).mockImplementation(async (name) =>
      name === "speak_english" ? new Promise(() => {}) : null,
    );
    vi.stubGlobal("SpeechSynthesisUtterance", class {});
    const speak = vi.fn();
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => [{ localService: true, lang: "en-US" }],
      speak,
    });
    await act(async () => root.render(<Screen settings />));
    await click("Probar voz");
    await act(async () => speak.mock.calls[0][0].onerror({ error }));
    expect(invoke).toHaveBeenCalledWith("speak_english", {
      requestId: expect.any(Number),
      text: expect.any(String),
    });
    await act(async () => root.render(<Screen />));
    expect(invoke).toHaveBeenCalledWith("stop_speech", { requestId: expect.any(Number) });
  },
);

test.each(["canceled", "interrupted", "network", "switch-view", "voice-unavailable"])(
  "local voice handles %s",
  async (error) => {
    vi.mocked(invoke).mockImplementation(async (name) =>
      name === "request_assistance"
        ? { kind: "reply", english: "Synthetic reply", spanish: "Respuesta" }
        : null,
    );
    vi.stubGlobal("SpeechSynthesisUtterance", class {});
    const speak = vi.fn();
    const cancel = vi.fn(() => speak.mock.calls[0][0].onerror({ error }));
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => [{ localService: true, lang: "en-US" }],
      speak,
      cancel,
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
    if (error === "switch-view") await act(async () => root.render(<Screen background />));
    else if (error === "voice-unavailable") await click("Detener");
    else await act(async () => speak.mock.calls[0][0].onerror({ error }));
    expect(cancel).toHaveBeenCalledTimes(
      error === "switch-view" || error === "voice-unavailable" ? 1 : 0,
    );
    expect(invoke).not.toHaveBeenCalledWith("speak_english", expect.anything());
    expect(document.body.textContent?.includes("Se interrumpió la reproducción.")).toBe(
      error === "network",
    );
  },
);

function typeInto(el: HTMLTextAreaElement | HTMLInputElement | null, value: string) {
  if (!el) throw new Error("Missing text field");
  const prototype =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function sessionField() {
  return document.querySelector<HTMLTextAreaElement>("#session-context");
}

function detailsShowsActive(details: HTMLElement) {
  return (
    (details.textContent ?? "").includes("Activo") ||
    !!details.querySelector('[aria-label="Activo"], [title="Activo"]')
  );
}

test("session context is a separate bounded field with an active indicator and its own clear", async () => {
  vi.mocked(invoke).mockImplementation(async (name) =>
    name === "request_assistance"
      ? { kind: "reply", english: "Answer", spanish: "Respuesta" }
      : null,
  );
  await act(async () => root.render(<Screen />));
  const details = document.querySelector<HTMLDetailsElement>("details.session-context");
  if (!details) throw new Error("Missing collapsible session context");
  const summary = details.querySelector("summary");
  if (!summary) throw new Error("Missing session context summary");
  const session = sessionField();
  if (!session) throw new Error("Missing session context");
  expect(details.open).toBe(false);
  expect(summary.textContent).toContain("Contexto de sesión");
  expect(summary.textContent).not.toContain("2048");
  expect(details.contains(session)).toBe(true);

  await act(async () => summary.click());
  expect(details.open).toBe(true);
  await act(async () => typeInto(session, "Planning sprint"));
  expect(details.textContent).toContain("15 / 2048");
  expect(detailsShowsActive(details)).toBe(true);
  expect(session.getAttribute("aria-invalid")).toBeNull();
  expect(session.getAttribute("aria-describedby")).toBe("session-context-limit");

  await act(async () => typeInto(replyField(), "Question"));
  await act(async () => summary.click());
  expect(details.open).toBe(false);
  await click("Sugerir respuesta");
  expect(lastReplyPayload()).toEqual(
    expect.objectContaining({ action: "reply", text: "Question", sessionContext: "Planning sprint" }),
  );
  expect(details.open).toBe(false);
  expect(summary.textContent).not.toContain("2048");

  // Separate from the manual question: clearing the reply keeps the session context.
  await click("Limpiar respuesta");
  expect(replyField().value).toBe("");
  expect(sessionField()?.value).toBe("Planning sprint");
  await act(async () => summary.click());
  expect(details.open).toBe(true);
  expect(sessionField()?.value).toBe("Planning sprint");

  await click("Borrar contexto de sesión");
  expect(sessionField()?.value).toBe("");
  expect(detailsShowsActive(details)).toBe(false);
});

test("oversized session context shows the limit and blocks replies without truncating", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  await act(async () => root.render(<Screen />));
  await act(async () => typeInto(sessionField(), "x".repeat(2049)));
  const details = document.querySelector<HTMLDetailsElement>("details.session-context");
  if (!details) throw new Error("Missing collapsible session context");
  expect(details.textContent).toContain("2049 / 2048");
  expect(details.textContent).toContain("Supera los 2048 caracteres");
  expect(detailsShowsActive(details)).toBe(false);
  expect(sessionField()?.getAttribute("aria-invalid")).toBe("true");
  expect(sessionField()?.getAttribute("aria-describedby")).toContain("session-context-error");
  await act(async () => typeInto(replyField(), "Question"));
  expect(submitComposer().getAttribute("aria-label")).toBe("Sugerir respuesta");
  expect(submitComposer().disabled).toBe(true);
  expect(invoke).not.toHaveBeenCalledWith("request_assistance", expect.anything());
});

test("new session discards the session context", async () => {
  vi.mocked(invoke).mockImplementation(async (name) =>
    name === "reset_session" ? [{ ...idle, source: "mic" }, { ...idle, source: "system" }] : null,
  );
  await act(async () => root.render(<Screen />));
  await act(async () => typeInto(sessionField(), "Goal"));
  expect(sessionField()?.value).toBe("Goal");
  const details = document.querySelector<HTMLDetailsElement>("details.session-context");
  if (!details) throw new Error("Missing collapsible session context");
  expect(detailsShowsActive(details)).toBe(true);
  await click("Nueva sesión");
  await click("Limpiar y continuar");
  expect(sessionField()?.value).toBe("");
  const nextDetails = document.querySelector<HTMLDetailsElement>("details.session-context");
  expect(nextDetails?.open).toBe(false);
  if (nextDetails) expect(detailsShowsActive(nextDetails)).toBe(false);
});

test("session context renders directly below the composer and stays collapsed until opened", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  await act(async () => root.render(<Screen />));
  const composer = composerElement();
  const details = document.querySelector<HTMLDetailsElement>("details.session-context");
  if (!details) throw new Error("Missing collapsible session context");
  expect(composer.nextElementSibling).toBe(details);
  expect(composer.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(details.open).toBe(false);
  const summary = details.querySelector("summary");
  const session = sessionField();
  if (!summary || !session) throw new Error("Missing session context controls");
  await act(async () => summary.click());
  expect(details.open).toBe(true);
  await act(async () => typeInto(session, "Goal"));
  expect(session.value).toBe("Goal");
  expect(detailsShowsActive(details)).toBe(true);
});

test("session context and profile ride with replies plus memory and are omitted from idea and draft", async () => {
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name !== "request_assistance") return null;
    const action = (args as { action: string }).action;
    return action === "reply"
      ? { kind: "reply", english: "Answer", spanish: "Respuesta" }
      : { kind: "idea", english: "Synthetic." };
  });
  await act(async () => root.render(<Screen prefs={{ ...defaults, useProfile: true }} />));
  await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
  await act(async () => memoryBox().click());
  await act(async () =>
    emit([listeningStatus(2), listeningStatus(2, [finalTurn(1, "Prior context.", 1000, 1)])]),
  );
  await act(async () => typeInto(sessionField(), "Goal"));
  await act(async () => typeInto(replyField(), "Question"));
  await click("Sugerir respuesta");
  const replyCall = vi
    .mocked(invoke)
    .mock.calls.find(
      ([name, args]) =>
        name === "request_assistance" && (args as { action: string }).action === "reply",
    );
  expect(replyCall?.[1]).toEqual({
    requestId: expect.any(Number),
    action: "reply",
    text: "Question",
    includeProfile: true,
    sessionContext: "Goal",
    recentConversation: {
      includeMicrophone: false,
      turns: [{ source: "system", text: "Prior context.", speaker: 1 }],
    },
  });

  await clickMode("Traducir");
  expectMode("Traducir");
  expect(replyField().value).toBe("");
  await act(async () => typeInto(replyField(), "Idea"));
  await click("Traducir al inglés con OpenAI");
  const ideaCall = vi
    .mocked(invoke)
    .mock.calls.find(
      ([name, args]) =>
        name === "request_assistance" && (args as { action: string }).action === "idea",
    );
  expect(ideaCall?.[1]).toEqual({ requestId: expect.any(Number), action: "idea", text: "Idea" });

  await clickMode("Redactar");
  expectMode("Redactar");
  expect(replyField().value).toBe("Idea");
  await act(async () => typeInto(replyField(), "Draft me"));
  await click("Redactar en inglés con OpenAI");
  const draftCall = vi
    .mocked(invoke)
    .mock.calls.find(
      ([name, args]) =>
        name === "request_assistance" && (args as { action: string }).action === "draft",
    );
  expect(draftCall?.[1]).toEqual({
    requestId: expect.any(Number),
    action: "draft",
    text: "Draft me",
  });
});

test("Responder sends the session context with the raw turn", async () => {
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name !== "request_assistance") return null;
    const action = (args as { action: string }).action;
    return action === "reply"
      ? { kind: "reply", english: "Answer", spanish: "Respuesta" }
      : { kind: "idea", english: "Synthetic." };
  });
  await act(async () => root.render(<Screen />));
  await act(async () => typeInto(sessionField(), "Goal"));
  await act(async () =>
    emit([
      idle,
      {
        ...idle,
        transcription: {
          ...idle.transcription,
          finals: [{ id: 1, text: "Turn", start_ms: 0, duration_ms: 500, captured_at: 1000 }],
        },
      },
    ]),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>(".current .context-action")?.click(),
  );
  expect(invoke).toHaveBeenCalledWith(
    "request_assistance",
    expect.objectContaining({ action: "reply", sessionContext: "Goal", text: "Turn" }),
  );
});

test("overlong session context blocks Responder replies without a toggle state", async () => {
  vi.mocked(invoke).mockImplementation(async (name) =>
    name === "request_assistance"
      ? { kind: "reply", english: "Answer", spanish: "Respuesta" }
      : null,
  );
  await act(async () => root.render(<Screen />));
  await act(async () => typeInto(sessionField(), "x".repeat(2049)));
  await act(async () =>
    emit([
      idle,
      {
        ...idle,
        transcription: {
          ...idle.transcription,
          finals: [{ id: 1, text: "Turn", start_ms: 0, duration_ms: 500, captured_at: 1000 }],
        },
      },
    ]),
  );
  const action = document.querySelector<HTMLButtonElement>(".current .context-action");
  expect(action?.title).toBe("Responder");
  expect(action?.getAttribute("aria-label")).toBe("Responder");
  expect(action?.getAttribute("aria-pressed")).toBeNull();
  await act(async () => action?.click());
  expect(document.body.textContent).toContain(
    "El contexto de sesión supera los 2048 caracteres",
  );
  expect(invoke).not.toHaveBeenCalledWith("request_assistance", expect.anything());
  await act(async () => action?.click());
  expect(invoke).not.toHaveBeenCalledWith("request_assistance", expect.anything());
  await click("Limpiar respuesta");
  expect(replyField().value).toBe("");
});

test("editing session context cancels a pending reply and ignores its late result", async () => {
  let finish!: (value: unknown) => void;
  const late = new Promise<unknown>((resolve) => {
    finish = resolve;
  });
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "cancel_assistance") return null;
    if (name !== "request_assistance") return null;
    return (args as { action: string }).action === "reply"
      ? late
      : { kind: "idea", english: "Synthetic." };
  });
  await act(async () => root.render(<Screen />));
  await act(async () => typeInto(replyField(), "Question"));
  await click("Sugerir respuesta");
  expect(invoke).toHaveBeenCalledWith(
    "request_assistance",
    expect.objectContaining({ action: "reply" }),
  );
  expect(document.body.textContent).toContain("Generando…");
  await act(async () => typeInto(sessionField(), "Goal"));
  expect(invoke).toHaveBeenCalledWith("cancel_assistance", expect.anything());
  await act(async () => finish({ kind: "reply", english: "Stale", spanish: "Viejo" }));
  expect(document.querySelector(".suggestion .speech")).toBeNull();
});

// FC-041 auto suggestions. The production renders an accessible checkbox named
// "Sugerencias automáticas" (aria-label or wrapping label) in the suggestions
// panel. It observes only NEW system finals, debounces 350 ms, and reports the
// measured latency in milliseconds in the panel after a successful reply.
function checkbox(label: string): HTMLInputElement | null {
  return (
    Array.from(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).find(
      (input) =>
        input.getAttribute("aria-label") === label ||
        input.closest("label")?.textContent?.trim() === label,
    ) ?? null
  );
}

function autoSuggestions(): HTMLInputElement {
  const box = checkbox("Sugerencias automáticas");
  if (!box) throw new Error("Missing 'Sugerencias automáticas' checkbox");
  return box;
}

function finalTurn(
  id: number,
  text: string,
  capturedAt = id * 1000,
  speaker?: number,
): audio.FinalSegment {
  return {
    id,
    text,
    start_ms: 0,
    duration_ms: 500,
    captured_at: capturedAt,
    ...(speaker === undefined ? {} : { speaker }),
  };
}

function finalQuestion(id: number, text: string): audio.FinalSegment {
  return finalTurn(id, text);
}

function listeningStatus(
  sequence: number,
  finals: audio.FinalSegment[] = [],
  partial: string | null = null,
): audio.SourceStatus {
  return {
    ...idle,
    meter: { ...idle.meter, phase: "running", sequence },
    transcription: {
      ...idle.transcription,
      phase: "listening",
      sequence,
      partial,
      finals,
    },
  };
}

function newSession(
  sequence: number,
  phase: "connecting" | "listening",
): audio.SourceStatus {
  return {
    ...idle,
    meter: { ...idle.meter, session: 2, phase: "running", sequence },
    transcription: {
      ...idle.transcription,
      session: 2,
      phase,
      sequence,
      partial: null,
      finals: [],
    },
    translation: { ...idle.translation, session: 2 },
  };
}

function requestCalls() {
  return vi
    .mocked(invoke)
    .mock.calls.filter(([name]) => name === "request_assistance");
}

function lastReplyPayload() {
  const call = requestCalls().at(-1);
  if (!call) throw new Error("Missing request_assistance call");
  return call[1] as {
    requestId: number;
    action: string;
    text: string;
    includeProfile?: boolean;
    sessionContext?: string;
    recentConversation?: {
      includeMicrophone: boolean;
      turns: { source: "mic" | "system"; text: string; speaker?: number }[];
    };
  };
}

// FC-043 conversation memory is independent of automatic suggestions. System
// turns need "Memoria conversacional"; microphone turns also need the
// microphone consent checkbox while it listens. Both ride in recentConversation
// for manual and automatic replies.
function memoryOptIn(): HTMLInputElement | null {
  return checkbox("Memoria conversacional");
}

function memoryBox(): HTMLInputElement {
  const box = memoryOptIn();
  if (!box) throw new Error("Missing 'Memoria conversacional' checkbox");
  return box;
}

function micOptIn(): HTMLInputElement | null {
  return checkbox("Incluir mis intervenciones");
}

function micBox(): HTMLInputElement {
  const box = micOptIn();
  if (!box) throw new Error("Missing 'Incluir mis intervenciones' checkbox");
  return box;
}

function micConsentAvailable(): boolean {
  const box = micOptIn();
  return !!box && !box.disabled;
}

function translated(status: audio.SourceStatus, segments: [number, string][]): audio.SourceStatus {
  return {
    ...status,
    translation: {
      ...status.translation,
      session: status.transcription.session,
      phase: "active",
      segments: segments.map(([segment_id, text]) => ({ segment_id, text })),
    },
  };
}

test("auto suggestions default off and enable only while system transcription listens", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  await act(async () => root.render(<Screen />));
  const idleBox = autoSuggestions();
  expect(idleBox.checked).toBe(false);
  expect(idleBox.disabled).toBe(true);

  await act(async () => emit([idle, listeningStatus(1)]));
  const box = autoSuggestions();
  expect(box.disabled).toBe(false);
  expect(box.checked).toBe(false);
  await act(async () => box.click());
  expect(box.checked).toBe(true);
});

test("conversation memory defaults off and is independent of automatic suggestions", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  await act(async () => root.render(<Screen />));
  expect(memoryBox().checked).toBe(false);
  expect(memoryBox().disabled).toBe(true);
  await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
  expect(memoryBox().checked).toBe(false);
  expect(memoryBox().disabled).toBe(false);
  expect(micConsentAvailable()).toBe(false);

  await act(async () => autoSuggestions().click());
  expect(autoSuggestions().checked).toBe(true);
  expect(memoryBox().checked).toBe(false);
  expect(micConsentAvailable()).toBe(false);
  await act(async () => autoSuggestions().click());
  expect(memoryBox().checked).toBe(false);

  await act(async () => memoryBox().click());
  expect(memoryBox().checked).toBe(true);
  expect(autoSuggestions().checked).toBe(false);
  expect(micConsentAvailable()).toBe(true);
  expect(micBox().checked).toBe(false);
  await act(async () => micBox().click());
  expect(micBox().checked).toBe(true);
  await act(async () => autoSuggestions().click());
  expect(memoryBox().checked).toBe(true);
  expect(micBox().checked).toBe(true);
  await act(async () => autoSuggestions().click());
  expect(autoSuggestions().checked).toBe(false);
  expect(memoryBox().checked).toBe(true);
  expect(micBox().checked).toBe(true);
});

test("auto suggestions stay disabled without OpenAI", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  await act(async () => root.render(<Screen prefs={{ ...defaults, openai: false }} />));
  await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
  expect(autoSuggestions().disabled).toBe(true);
  expect(autoSuggestions().checked).toBe(false);
  expect(memoryBox().disabled).toBe(true);
  expect(memoryBox().checked).toBe(false);
  expect(micConsentAvailable()).toBe(false);
});

test("enabling auto suggestions never replays pre-existing finals", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "A", spanish: "B" });
    await act(async () => root.render(<Screen />));
    await act(async () =>
      emit([idle, listeningStatus(1, [finalQuestion(1, "Earlier question?")])]),
    );
    await act(async () => autoSuggestions().click());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(requestCalls()).toHaveLength(0);

    await act(async () => typeInto(replyField(), "My written question"));
    expect(autoSuggestions().checked).toBe(false);
    expect(replyField().value).toBe("My written question");
    await act(async () => autoSuggestions().click());
    expect(autoSuggestions().checked).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(requestCalls()).toHaveLength(0);
    expect(replyField().value).toBe("My written question");
  } finally {
    vi.useRealTimers();
  }
});

test("a newer mic line hiding an older system question at enable is not sent after the mic session changes", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "A", spanish: "B" });
  await act(async () => root.render(<Screen />));
  await act(async () =>
    emit([
      listeningStatus(1, [finalQuestion(2, "Okay")]),
      listeningStatus(1, [finalQuestion(1, "System question?")]),
    ]),
  );
  await act(async () => autoSuggestions().click());
  await act(async () =>
    emit([
      newSession(2, "listening"),
      listeningStatus(1, [finalQuestion(1, "System question?")]),
    ]),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(900);
  });
  expect(requestCalls()).toHaveLength(0);
});

test("only a new trimmed system question triggers after the debounce", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "A", spanish: "B" });
    await act(async () => root.render(<Screen />));
    await act(async () => emit([idle, listeningStatus(1)]));
    await act(async () => autoSuggestions().click());

    // A microphone question is ignored.
    await act(async () =>
      emit([listeningStatus(2, [finalQuestion(1, "Mic question?")]), listeningStatus(1)]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    // A partial and a statement are ignored.
    await act(async () => emit([idle, listeningStatus(2, [], "A partial question?")]));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    await act(async () =>
      emit([idle, listeningStatus(3, [finalQuestion(2, "Just a statement.")])]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(requestCalls()).toHaveLength(0);

    await act(async () =>
      emit([idle, listeningStatus(4, [finalQuestion(3, "  What's next?  ")])]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(349);
    });
    expect(requestCalls()).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(invoke).toHaveBeenCalledWith("request_assistance", {
      requestId: expect.any(Number),
      action: "reply",
      text: "What's next?",
    });
  } finally {
    vi.useRealTimers();
  }
});

test("the latest question wins and repeats or late translations do not duplicate", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "A", spanish: "B" });
    await act(async () => root.render(<Screen />));
    await act(async () => emit([idle, listeningStatus(1)]));
    await act(async () => autoSuggestions().click());
    await act(async () =>
      emit([idle, listeningStatus(2, [finalQuestion(1, "First question?")])]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    await act(async () =>
      emit([idle, listeningStatus(3, [finalQuestion(2, "Second question?")])]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(349);
    });
    expect(requestCalls()).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(requestCalls()).toHaveLength(1);
    expect(requestCalls()[0][1]).toEqual(
      expect.objectContaining({ action: "reply", text: "Second question?" }),
    );

    // Re-emitting the same final after a late translation must not trigger again.
    await act(async () =>
      emit([idle, listeningStatus(4, [finalQuestion(2, "Second question?")])]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(requestCalls()).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

test("a new mic line during the debounce neither cancels nor restarts it", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "A", spanish: "B" });
  await act(async () => root.render(<Screen />));
  await act(async () => emit([idle, listeningStatus(1)]));
  await act(async () => autoSuggestions().click());
  await act(async () =>
    emit([idle, listeningStatus(2, [finalQuestion(1, "System question?")])]),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(349);
  });
  await act(async () =>
    emit([
      listeningStatus(3, [finalQuestion(2, "Okay")]),
      listeningStatus(2, [finalQuestion(1, "System question?")]),
    ]),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(requestCalls()).toHaveLength(1);
  expect(requestCalls()[0][1]).toEqual(
    expect.objectContaining({ action: "reply", text: "System question?" }),
  );
});

test("auto reply carries the session context and profile consent", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "A", spanish: "B" });
    await act(async () => root.render(<Screen prefs={{ ...defaults, useProfile: true }} />));
    await act(async () => emit([idle, listeningStatus(1)]));
    await act(async () => typeInto(sessionField(), "Planning sprint"));
    await act(async () => autoSuggestions().click());
    await act(async () =>
      emit([idle, listeningStatus(2, [finalQuestion(1, "What's next?")])]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(invoke).toHaveBeenCalledWith("request_assistance", {
      requestId: expect.any(Number),
      action: "reply",
      text: "What's next?",
      sessionContext: "Planning sprint",
      includeProfile: true,
    });
  } finally {
    vi.useRealTimers();
  }
});

test("editing manual context turns auto off, cancels the debounce and keeps manual replies working", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "Manual", spanish: "Manual" });
    await act(async () => root.render(<Screen />));
    await act(async () => emit([idle, listeningStatus(1)]));
    await act(async () => autoSuggestions().click());
    await act(async () =>
      emit([idle, listeningStatus(2, [finalQuestion(1, "Auto question?")])]),
    );
    await act(async () => typeInto(replyField(), "Manual question"));
    expect(autoSuggestions().checked).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(requestCalls()).toHaveLength(0);
    await click("Sugerir respuesta");
    expect(invoke).toHaveBeenCalledWith(
      "request_assistance",
      expect.objectContaining({ action: "reply", text: "Manual question" }),
    );
  } finally {
    vi.useRealTimers();
  }
});

test("an in-flight auto reply is cancelled on manual edit and its late result is ignored", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    let finish!: (value: unknown) => void;
    const late = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    vi.mocked(invoke).mockImplementation((name) => {
      if (name === "cancel_assistance") return Promise.resolve(null);
      if (name === "request_assistance") return late;
      return Promise.resolve(null);
    });
    await act(async () => root.render(<Screen />));
    await act(async () => emit([idle, listeningStatus(1)]));
    await act(async () => autoSuggestions().click());
    await act(async () =>
      emit([idle, listeningStatus(2, [finalQuestion(1, "Auto question?")])]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(invoke).toHaveBeenCalledWith(
      "request_assistance",
      expect.objectContaining({ text: "Auto question?" }),
    );
    await act(async () => typeInto(replyField(), "Manual"));
    expect(invoke).toHaveBeenCalledWith("cancel_assistance", expect.anything());
    expect(autoSuggestions().checked).toBe(false);
    await act(async () => finish({ kind: "reply", english: "Stale", spanish: "Viejo" }));
    expect(document.querySelector(".suggestion .speech")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("a failed auto suggestion turns itself off", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    vi.mocked(invoke).mockImplementation((name) =>
      name === "request_assistance"
        ? Promise.reject("OpenAI reported insufficient credits. Check your OpenAI plan and billing.")
        : Promise.resolve(null),
    );
    await act(async () => root.render(<Screen />));
    await act(async () => emit([idle, listeningStatus(1)]));
    await act(async () => autoSuggestions().click());
    await act(async () =>
      emit([idle, listeningStatus(2, [finalQuestion(1, "Auto question?")])]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(autoSuggestions().checked).toBe(false);
    expect(document.querySelector("#suggestions [role=alert]")?.textContent).toContain(
      "insufficient credits",
    );
  } finally {
    vi.useRealTimers();
  }
});

test("a successful auto suggestion reports latency including the 350 ms debounce", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  let finish!: (value: unknown) => void;
  const pending = new Promise<unknown>((resolve) => {
    finish = resolve;
  });
  vi.mocked(invoke).mockImplementation((name) =>
    name === "request_assistance" ? pending : Promise.resolve(null),
  );
  await act(async () => root.render(<Screen />));
  await act(async () => emit([idle, listeningStatus(1)]));
  await act(async () => autoSuggestions().click());
  await act(async () =>
    emit([idle, listeningStatus(2, [finalQuestion(1, "Auto question?")])]),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(invoke).toHaveBeenCalledWith("request_assistance", expect.anything());
  await act(async () =>
    finish({ kind: "reply", english: "Auto answer", spanish: "Respuesta" }),
  );
  const indicator = document.querySelector("#suggestions .auto-indicator")?.textContent ?? "";
  expect(Number(indicator.match(/\d+/)?.[0])).toBeGreaterThanOrEqual(350);
});

const loseStateScenarios = [
  {
    name: "audio becomes unavailable",
    lose: () => act(async () => emit(null)),
    recover: () => act(async () => emit([idle, listeningStatus(3)])),
  },
  {
    name: "system session changes",
    lose: () => act(async () => emit([idle, newSession(3, "connecting")])),
    recover: () => act(async () => emit([idle, newSession(4, "listening")])),
  },
  {
    name: "system session id changes while staying listening",
    lose: () => act(async () => emit([idle, newSession(3, "listening")])),
    recover: () => act(async () => emit([idle, newSession(4, "listening")])),
  },
  {
    name: "entering Settings",
    lose: () => act(async () => root.render(<Screen background />)),
    recover: () => act(async () => root.render(<Screen />)),
  },
];

test.each(loseStateScenarios)(
  "losing state ($name) turns auto off, discards the scheduled send and never re-arms",
  async ({ lose, recover }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "A", spanish: "B" });
    await act(async () => root.render(<Screen />));
    await act(async () => emit([idle, listeningStatus(1)]));
    await act(async () => autoSuggestions().click());
    await act(async () =>
      emit([idle, listeningStatus(2, [finalQuestion(1, "Auto question?")])]),
    );
    expect(autoSuggestions().checked).toBe(true);

    await lose();
    expect(autoSuggestions().checked).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(requestCalls()).toHaveLength(0);

    await recover();
    expect(autoSuggestions().checked).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(requestCalls()).toHaveLength(0);
  },
);

// FC-043 unified conversation memory is independent of automatic suggestions:
// manual and automatic replies share an explicit opt-in for system turns plus
// microphone consent, limited to finals received after opt-in, oldest first,
// newest 20 turns and 6000 raw code points.
const baselineQuestion = finalTurn(10, "Old baseline question?", 10_000);
const nextQuestion = finalTurn(12, "What's next?", 12_000);

async function startAuto(micConsent: boolean) {
  vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "A", spanish: "B" });
  await act(async () => root.render(<Screen />));
  await act(async () => emit([listeningStatus(1), listeningStatus(1, [baselineQuestion])]));
  await act(async () => autoSuggestions().click());
  await act(async () => memoryBox().click());
  if (micConsent) await act(async () => micBox().click());
}

test("microphone consent appears only with conversation memory and a listening microphone, independent of auto", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  await act(async () => root.render(<Screen />));
  await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
  expect(micConsentAvailable()).toBe(false);
  await act(async () => autoSuggestions().click());
  expect(autoSuggestions().checked).toBe(true);
  expect(micConsentAvailable()).toBe(false);
  await act(async () => autoSuggestions().click());
  await act(async () => memoryBox().click());
  expect(autoSuggestions().checked).toBe(false);
  expect(micConsentAvailable()).toBe(true);
  expect(micBox().checked).toBe(false);
  await act(async () => micBox().click());
  expect(micBox().checked).toBe(true);
  expect(autoSuggestions().checked).toBe(false);
  await act(async () =>
    emit([
      { ...idle, transcription: { ...idle.transcription, sequence: 2 } },
      listeningStatus(2),
    ]),
  );
  expect(micConsentAvailable()).toBe(false);
  expect(memoryBox().checked).toBe(true);
});

test("enabling microphone consent never backfills earlier finals", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const oldMic = finalTurn(3, "Old microphone line.", 9000);
    vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "A", spanish: "B" });
    await act(async () => root.render(<Screen />));
    await act(async () =>
      emit([listeningStatus(1, [oldMic]), listeningStatus(1, [baselineQuestion])]),
    );
    await act(async () => autoSuggestions().click());
    await act(async () => memoryBox().click());
    await act(async () => micBox().click());
    await act(async () =>
      emit([
        listeningStatus(2, [oldMic]),
        listeningStatus(2, [baselineQuestion, nextQuestion]),
      ]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(invoke).toHaveBeenCalledWith("request_assistance", {
      requestId: expect.any(Number),
      action: "reply",
      text: "What's next?",
    });
  } finally {
    vi.useRealTimers();
  }
});

test("microphone consent adds prior finals oldest first without the question or echoes", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await startAuto(true);
    const echo = finalTurn(5, "We need to ship this tomorrow.", 10_500);
    const okay = finalTurn(6, "Okay", 11_000);
    await act(async () =>
      emit([listeningStatus(2, [echo, okay]), listeningStatus(2, [baselineQuestion])]),
    );
    const statement = finalTurn(11, "We need to ship this tomorrow.", 10_500, 1);
    await act(async () =>
      emit([
        listeningStatus(3, [echo, okay]),
        translated(listeningStatus(3, [baselineQuestion, statement, nextQuestion]), [
          [11, "Necesitamos enviar esto mañana."],
        ]),
      ]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(invoke).toHaveBeenCalledWith("request_assistance", {
      requestId: expect.any(Number),
      action: "reply",
      text: "What's next?",
      recentConversation: {
        includeMicrophone: true,
        turns: [
          { source: "system", text: "We need to ship this tomorrow.", speaker: 1 },
          { source: "mic", text: "Okay" },
        ],
      },
    });
    expect(JSON.stringify(vi.mocked(invoke).mock.calls)).not.toContain("Necesitamos");
  } finally {
    vi.useRealTimers();
  }
});

test("without microphone consent the request carries system turns only", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await startAuto(false);
    const statement = finalTurn(11, "We need to ship this tomorrow.", 10_500, 1);
    await act(async () =>
      emit([
        listeningStatus(2, [finalTurn(6, "Okay", 11_000)]),
        listeningStatus(2, [baselineQuestion, statement, nextQuestion]),
      ]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(invoke).toHaveBeenCalledWith("request_assistance", {
      requestId: expect.any(Number),
      action: "reply",
      text: "What's next?",
      recentConversation: {
        includeMicrophone: false,
        turns: [{ source: "system", text: "We need to ship this tomorrow.", speaker: 1 }],
      },
    });
    expect(JSON.stringify(vi.mocked(invoke).mock.calls)).not.toContain("Okay");
  } finally {
    vi.useRealTimers();
  }
});

test("microphone speech after the question never enters the debounced request", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await startAuto(true);
    const okay = finalTurn(6, "Okay", 11_000);
    await act(async () =>
      emit([listeningStatus(2, [okay]), listeningStatus(2, [baselineQuestion, nextQuestion])]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await act(async () =>
      emit([
        listeningStatus(3, [okay, finalTurn(7, "Later microphone speech.", 13_000)]),
        listeningStatus(3, [baselineQuestion, nextQuestion], "A partial question?"),
      ]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(requestCalls()).toHaveLength(1);
    expect(requestCalls()[0][1]).toEqual(
      expect.objectContaining({
        text: "What's next?",
        recentConversation: { includeMicrophone: true, turns: [{ source: "mic", text: "Okay" }] },
      }),
    );
    const sent = JSON.stringify(vi.mocked(invoke).mock.calls);
    expect(sent).not.toContain("Later microphone");
    expect(sent).not.toContain("A partial question?");
  } finally {
    vi.useRealTimers();
  }
});

test("revoking microphone consent cancels the scheduled automatic request", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await startAuto(true);
    await act(async () =>
      emit([
        listeningStatus(2, [finalTurn(6, "Okay", 11_000)]),
        listeningStatus(2, [baselineQuestion, nextQuestion]),
      ]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await act(async () => micBox().click());
    expect(micBox().checked).toBe(false);
    expect(memoryBox().checked).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(requestCalls()).toHaveLength(0);
    expect(JSON.stringify(vi.mocked(invoke).mock.calls)).not.toContain("Okay");
  } finally {
    vi.useRealTimers();
  }
});

test("a microphone restart cancels automatic work that would carry microphone turns", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await startAuto(true);
    await act(async () =>
      emit([
        listeningStatus(2, [finalTurn(6, "Okay", 11_000)]),
        listeningStatus(2, [baselineQuestion, nextQuestion]),
      ]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await act(async () =>
      emit([newSession(2, "listening"), listeningStatus(3, [baselineQuestion, nextQuestion])]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(requestCalls()).toHaveLength(0);
    expect(micBox().checked).toBe(false);
    expect(memoryBox().checked).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test("a microphone restart without microphone consent keeps the system question", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await startAuto(false);
    await act(async () =>
      emit([
        listeningStatus(2, [finalTurn(6, "Okay", 11_000)]),
        listeningStatus(2, [baselineQuestion, nextQuestion]),
      ]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await act(async () =>
      emit([newSession(2, "listening"), listeningStatus(3, [baselineQuestion, nextQuestion])]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(invoke).toHaveBeenCalledWith("request_assistance", {
      requestId: expect.any(Number),
      action: "reply",
      text: "What's next?",
    });
  } finally {
    vi.useRealTimers();
  }
});

test("manual replies carry conversation memory and retain memory and microphone consent while turning auto off", async () => {
  await startAuto(true);
  expect(autoSuggestions().checked).toBe(true);
  const okay = finalTurn(6, "Okay", 11_000);
  const statement = finalTurn(11, "We need to ship this tomorrow.", 10_500, 1);
  await act(async () =>
    emit([listeningStatus(2, [okay]), listeningStatus(2, [baselineQuestion, statement])]),
  );
  await act(async () => typeInto(replyField(), "Manual question"));
  expect(autoSuggestions().checked).toBe(false);
  expect(memoryBox().checked).toBe(true);
  expect(micBox().checked).toBe(true);
  await click("Sugerir respuesta");
  expect(invoke).toHaveBeenCalledWith("request_assistance", {
    requestId: expect.any(Number),
    action: "reply",
    text: "Manual question",
    recentConversation: {
      includeMicrophone: true,
      turns: [
        { source: "system", text: "We need to ship this tomorrow.", speaker: 1 },
        { source: "mic", text: "Okay" },
      ],
    },
  });
});

test("turning auto suggestions off keeps conversation memory and microphone consent", async () => {
  await startAuto(true);
  const okay = finalTurn(6, "Okay", 11_000);
  await act(async () =>
    emit([listeningStatus(2, [okay]), listeningStatus(2, [baselineQuestion])]),
  );
  await act(async () => autoSuggestions().click());
  expect(autoSuggestions().checked).toBe(false);
  expect(memoryBox().checked).toBe(true);
  expect(micBox().checked).toBe(true);
  await act(async () => typeInto(replyField(), "Manual after auto off"));
  await click("Sugerir respuesta");
  expect(invoke).toHaveBeenCalledWith("request_assistance", {
    requestId: expect.any(Number),
    action: "reply",
    text: "Manual after auto off",
    recentConversation: {
      includeMicrophone: true,
      turns: [{ source: "mic", text: "Okay" }],
    },
  });
});

test("a microphone reconnect in the same session cancels pending work and drops microphone consent", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await startAuto(true);
    const okay = finalTurn(6, "Okay", 11_000);
    await act(async () =>
      emit([listeningStatus(2, [okay]), listeningStatus(2, [baselineQuestion, nextQuestion])]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    const reconnected = listeningStatus(3, [okay]);
    await act(async () =>
      emit([
        { ...reconnected, transcription: { ...reconnected.transcription, reconnects: 1 } },
        listeningStatus(3, [baselineQuestion, nextQuestion]),
      ]),
    );
    expect(micBox().checked).toBe(false);
    expect(memoryBox().checked).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(requestCalls()).toHaveLength(0);

    const laterQuestion = finalTurn(14, "Anything else?", 14_000);
    await act(async () =>
      emit([
        listeningStatus(4, [okay]),
        listeningStatus(4, [baselineQuestion, nextQuestion, laterQuestion]),
      ]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(requestCalls()).toHaveLength(1);
    expect(JSON.stringify(vi.mocked(invoke).mock.calls)).not.toContain("Okay");
  } finally {
    vi.useRealTimers();
  }
});

test("enabling conversation memory never backfills earlier system or microphone finals", async () => {
  vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "A", spanish: "B" });
  await act(async () => root.render(<Screen />));
  await act(async () =>
    emit([
      listeningStatus(1, [finalTurn(3, "Old microphone line.", 9000)]),
      listeningStatus(1, [finalTurn(10, "Old system line.", 8000)]),
    ]),
  );
  await act(async () => memoryBox().click());
  await act(async () => micBox().click());
  await act(async () => typeInto(replyField(), "Typed question"));
  await click("Sugerir respuesta");
  expect(invoke).toHaveBeenCalledWith("request_assistance", {
    requestId: expect.any(Number),
    action: "reply",
    text: "Typed question",
  });
});

test("Limpiar respuesta clears question, result and pending reply while preserving memory, profile, note and idea", async () => {
  let finish!: (value: unknown) => void;
  const late = new Promise<unknown>((resolve) => {
    finish = resolve;
  });
  vi.mocked(invoke).mockImplementation((name, args) => {
    if (name === "cancel_assistance") return Promise.resolve(null);
    if (name !== "request_assistance") return Promise.resolve(null);
    const { action, text } = args as { action: string; text: string };
    if (text === "Pending question") return late;
    if (action !== "reply") {
      return Promise.resolve({ kind: "idea", english: `English ${text}` });
    }
    return Promise.resolve(
      text === "Final question"
        ? { kind: "reply", english: "Final answer", spanish: "Final" }
        : { kind: "reply", english: "Answer", spanish: "Respuesta" },
    );
  });
  await act(async () => root.render(<Screen prefs={{ ...defaults, useProfile: true }} />));
  await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
  await act(async () => memoryBox().click());
  await act(async () => micBox().click());
  const priorSystem = finalTurn(1, "Earlier system.", 1000, 1);
  const priorMic = finalTurn(2, "Earlier mic.", 2000);
  await act(async () => emit([listeningStatus(2, [priorMic]), listeningStatus(2, [priorSystem])]));
  await act(async () => typeInto(sessionField(), "Meeting note"));
  await act(async () => typeInto(replyField(), "First question"));
  await click("Sugerir respuesta");
  expect(document.querySelector(".suggestion .speech")?.textContent).toBe("Answer");
  expect(document.body.textContent).toContain("Perfil activo");

  await clickMode("Traducir");
  expectMode("Traducir");
  expect(replyField().value).toBe("");
  await act(async () => typeInto(replyField(), "Typed idea"));
  await clickMode("Redactar");
  expect(replyField().value).toBe("Typed idea");
  await click("Limpiar idea");
  expect(replyField().value).toBe("");
  await clickMode("Responder");
  expect(replyField().value).toBe("First question");
  await clickMode("Traducir");
  await act(async () => typeInto(replyField(), "Typed idea"));
  await clickMode("Responder");
  expect(replyField().value).toBe("First question");

  await click("Limpiar respuesta");
  expect(replyField().value).toBe("");
  expect(document.querySelector(".suggestion .speech")).toBeNull();
  expect(memoryBox().checked).toBe(true);
  expect(micBox().checked).toBe(true);
  expect(sessionField()?.value).toBe("Meeting note");
  expect(document.body.textContent).toContain("Perfil activo");
  await clickMode("Traducir");
  expect(replyField().value).toBe("Typed idea");
  await clickMode("Responder");

  await act(async () => typeInto(replyField(), "Pending question"));
  await click("Sugerir respuesta");
  expect(document.body.textContent).toContain("Generando…");
  expect(findButton("Generando… Cancelar")).toBeTruthy();
  await click("Limpiar respuesta");
  expect(invoke).toHaveBeenCalledWith("cancel_assistance", expect.anything());
  expect(replyField().value).toBe("");
  expect(document.body.textContent).not.toContain("Generando…");
  await act(async () => finish({ kind: "reply", english: "Stale", spanish: "Viejo" }));
  expect(document.querySelector(".suggestion .speech")).toBeNull();
  expect(memoryBox().checked).toBe(true);
  expect(micBox().checked).toBe(true);
  await clickMode("Traducir");
  expect(replyField().value).toBe("Typed idea");
  await clickMode("Responder");

  await act(async () => typeInto(replyField(), "Final question"));
  await click("Sugerir respuesta");
  expect(lastReplyPayload()).toEqual({
    requestId: expect.any(Number),
    action: "reply",
    text: "Final question",
    includeProfile: true,
    sessionContext: "Meeting note",
    recentConversation: {
      includeMicrophone: true,
      turns: [
        { source: "system", text: "Earlier system.", speaker: 1 },
        { source: "mic", text: "Earlier mic." },
      ],
    },
  });
  expect(document.querySelector(".suggestion .speech")?.textContent).toBe("Final answer");
});

test("Reiniciar memoria rebaselines system and microphone turns without stopping capture or dropping consent", async () => {
  let finish!: (value: unknown) => void;
  const late = new Promise<unknown>((resolve) => {
    finish = resolve;
  });
  vi.mocked(invoke).mockImplementation((name, args) => {
    if (name === "cancel_assistance") return Promise.resolve(null);
    if (name !== "request_assistance") return Promise.resolve(null);
    const text = (args as { text: string }).text;
    return text === "Pending before reset"
      ? late
      : Promise.resolve({ kind: "reply", english: "After reset answer", spanish: "Después" });
  });
  await act(async () => root.render(<Screen />));
  await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
  await act(async () => memoryBox().click());
  await act(async () => micBox().click());
  const earlierSystem = finalTurn(11, "Earlier system.", 10_500, 1);
  const earlierMic = finalTurn(6, "Earlier mic.", 11_000);
  await act(async () =>
    emit([listeningStatus(2, [earlierMic]), listeningStatus(2, [earlierSystem])]),
  );
  const count = () => document.querySelector(".memory-count");
  expect(count()?.textContent?.trim()).toBe("2/20");
  expect(count()?.getAttribute("role")).toBe("status");
  await act(async () =>
    typeInto(replyField(), "Pending before reset"),
  );
  await click("Sugerir respuesta");
  expect(requestCalls()).toHaveLength(1);

  await click("Reiniciar memoria");
  const resetButton = document.querySelector<HTMLButtonElement>(
    'button[aria-label="Reiniciar memoria"]',
  );
  expect(resetButton?.title).toBe("Reiniciar memoria");
  expect(resetButton?.textContent?.trim()).toBe("");
  expect(count()?.textContent?.trim()).toBe("0/20");
  expect(invoke).toHaveBeenCalledWith("cancel_assistance", expect.anything());
  expect(memoryBox().checked).toBe(true);
  expect(micBox().checked).toBe(true);
  expect(invoke).not.toHaveBeenCalledWith("set_capture", expect.anything());
  expect(invoke).not.toHaveBeenCalledWith("reset_session");
  expect(stop).not.toHaveBeenCalled();
  await act(async () => finish({ kind: "reply", english: "Stale", spanish: "Viejo" }));
  expect(document.querySelector(".suggestion .speech")).toBeNull();

  const laterSystem = finalTurn(12, "Later system.", 12_500, 1);
  const laterMic = finalTurn(7, "Later mic.", 13_000);
  await act(async () =>
    emit([
      listeningStatus(3, [earlierMic, laterMic]),
      listeningStatus(3, [earlierSystem, laterSystem]),
    ]),
  );
  await act(async () => typeInto(replyField(), "After reset"));
  await click("Sugerir respuesta");
  expect(lastReplyPayload()).toEqual({
    requestId: expect.any(Number),
    action: "reply",
    text: "After reset",
    recentConversation: {
      includeMicrophone: true,
      turns: [
        { source: "system", text: "Later system.", speaker: 1 },
        { source: "mic", text: "Later mic." },
      ],
    },
  });
});

test("memory anchored to an older Responder question excludes it and later turns across edits and retries", async () => {
  let attempts = 0;
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "cancel_assistance") return null;
    if (name !== "request_assistance") return null;
    const text = (args as { text: string }).text;
    if (text.startsWith("Older question?")) {
      attempts++;
      if (attempts === 1) throw "OpenAI rate limit reached. Retry later.";
      return { kind: "reply", english: "Retried", spanish: "Reintento" };
    }
    return { kind: "reply", english: "Answer", spanish: "Respuesta" };
  });
  await act(async () => root.render(<Screen />));
  await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
  await act(async () => memoryBox().click());
  const before = finalTurn(1, "Before question.", 10_000, 0);
  const older = finalTurn(2, "Older question?", 11_000, 1);
  const after = finalTurn(3, "After older question.", 12_000, 0);
  await act(async () =>
    emit([listeningStatus(2), listeningStatus(2, [before, older, after])]),
  );
  const olderAction = Array.from(
    document.querySelectorAll<HTMLElement>(".history-list article"),
  )
    .find((article) => article.querySelector(".speech")?.textContent === "Older question?")
    ?.querySelector<HTMLButtonElement>(".context-action");
  if (!olderAction) throw new Error("Missing older question Responder");
  await act(async () => olderAction.click());
  expect(replyField().value).toBe(
    "Older question?",
  );
  expect(requestCalls()).toHaveLength(1);
  expect(requestCalls()[0][1]).toEqual({
    requestId: expect.any(Number),
    action: "reply",
    text: "Older question?",
    recentConversation: {
      includeMicrophone: false,
      turns: [{ source: "system", text: "Before question.", speaker: 0 }],
    },
  });
  expect(document.body.textContent).toContain("OpenAI rate limit reached");

  const later = finalTurn(4, "Even later.", 13_000, 1);
  await act(async () =>
    emit([listeningStatus(3), listeningStatus(3, [before, older, after, later])]),
  );
  await act(async () =>
    typeInto(replyField(), "Older question? edited"),
  );
  await click("Sugerir respuesta");
  expect(requestCalls()).toHaveLength(2);
  expect(requestCalls()[1][1]).toEqual({
    requestId: expect.any(Number),
    action: "reply",
    text: "Older question? edited",
    recentConversation: {
      includeMicrophone: false,
      turns: [{ source: "system", text: "Before question.", speaker: 0 }],
    },
  });
  expect(document.querySelector(".suggestion .speech")?.textContent).toBe("Retried");

  await click("Limpiar respuesta");
  await act(async () => typeInto(replyField(), "Typed question?"));
  await click("Sugerir respuesta");
  expect(requestCalls()).toHaveLength(3);
  expect(lastReplyPayload()).toEqual({
    requestId: expect.any(Number),
    action: "reply",
    text: "Typed question?",
    recentConversation: {
      includeMicrophone: false,
      turns: [
        { source: "system", text: "Before question.", speaker: 0 },
        { source: "system", text: "Older question?", speaker: 1 },
        { source: "system", text: "After older question.", speaker: 0 },
        { source: "system", text: "Even later.", speaker: 1 },
      ],
    },
  });
});

test("memory counter advances and resets independently of an anchored Responder question", async () => {
  vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "Answer", spanish: "Respuesta" });
  await act(async () => root.render(<Screen />));
  await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
  await act(async () => memoryBox().click());
  const count = () => document.querySelector(".memory-count")?.textContent?.trim();
  const before = finalTurn(1, "Before question.", 10_000, 0);
  const older = finalTurn(2, "Older question?", 11_000, 1);
  const after = finalTurn(3, "After older question.", 12_000, 0);
  await act(async () =>
    emit([listeningStatus(2), listeningStatus(2, [before, older, after])]),
  );
  const olderAction = Array.from(
    document.querySelectorAll<HTMLElement>(".history-list article"),
  )
    .find((article) => article.querySelector(".speech")?.textContent === "Older question?")
    ?.querySelector<HTMLButtonElement>(".context-action");
  if (!olderAction) throw new Error("Missing older question Responder");
  await act(async () => olderAction.click());
  expect(count()).toBe("3/20");
  expect(requestCalls()).toHaveLength(1);

  const later = finalTurn(4, "Later statement.", 13_000, 1);
  await act(async () =>
    emit([listeningStatus(3), listeningStatus(3, [before, older, after, later])]),
  );
  expect(count()).toBe("4/20");

  await click("Reiniciar memoria");
  expect(count()).toBe("0/20");
  const newAfterReset = finalTurn(5, "New after reset.", 14_000, 0);
  await act(async () =>
    emit([
      listeningStatus(4),
      listeningStatus(4, [before, older, after, later, newAfterReset]),
    ]),
  );
  expect(count()).toBe("1/20");

  await click("Sugerir respuesta");
  expect(requestCalls()).toHaveLength(2);
  expect(requestCalls()[1][1]).toEqual({
    requestId: expect.any(Number),
    action: "reply",
    text: "Older question?",
  });
  expect(replyField().value).toBe(
    "Older question?",
  );
});

test("auto suggestions keep firing with mixed microphone memory at 20/20 and a shifted window", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    let replies = 0;
    vi.mocked(invoke).mockImplementation(async (name) => {
      if (name === "request_assistance") {
        replies += 1;
        return { kind: "reply", english: `Answer ${replies}`, spanish: `Respuesta ${replies}` };
      }
      return null;
    });
    await act(async () => root.render(<Screen />));
    await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
    await act(async () => autoSuggestions().click());
    await act(async () => memoryBox().click());
    await act(async () => micBox().click());
    expect(autoSuggestions().checked).toBe(true);
    expect(memoryBox().checked).toBe(true);
    expect(micBox().checked).toBe(true);

    const systemFinals: audio.FinalSegment[] = [];
    const micFinals: audio.FinalSegment[] = [];
    const emitted: { source: "mic" | "system"; text: string }[] = [];
    const questions = new Set([5, 12, 20, 21, 23, 25, 28]);
    let previousAnswer = "";
    for (let turn = 1; turn <= 28; turn++) {
      const isQuestion = questions.has(turn);
      const source = !isQuestion && turn % 2 === 1 ? "mic" : "system";
      const text = isQuestion
        ? `System question ${turn}?`
        : source === "mic"
          ? `Mic ${turn}`
          : `System statement ${turn}.`;
      const final = finalTurn(
        source === "mic" ? micFinals.length + 1 : systemFinals.length + 1,
        text,
        turn * 1000,
      );
      if (source === "mic") micFinals.push(final);
      else systemFinals.push(final);
      const prior = emitted.map((item) => ({ ...item }));
      emitted.push({ source, text });
      await act(async () =>
        emit([
          listeningStatus(turn + 1, [...micFinals]),
          listeningStatus(turn + 1, [...systemFinals]),
        ]),
      );
      if (!isQuestion) continue;
      if (turn >= 20) {
        expect(document.querySelector(".memory-count")?.textContent?.trim()).toBe("20/20");
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(350);
      });
      expect(requestCalls()).toHaveLength(replies);
      expect(lastReplyPayload()).toEqual({
        requestId: expect.any(Number),
        action: "reply",
        text,
        recentConversation: {
          includeMicrophone: true,
          turns: prior.slice(-20),
        },
      });
      const answer = document.querySelector("#suggestions .suggestion .speech")?.textContent ?? "";
      expect(answer).toBe(`Answer ${replies}`);
      expect(answer).not.toBe(previousAnswer);
      previousAnswer = answer;
      expect(autoSuggestions().checked).toBe(true);
      expect(memoryBox().checked).toBe(true);
      expect(micBox().checked).toBe(true);
    }
    expect(requestCalls()).toHaveLength(questions.size);
    expect(requestCalls().at(-1)?.[1]).toMatchObject({ text: "System question 28?" });
    expect(invoke).not.toHaveBeenCalledWith("reset_session");
  } finally {
    vi.useRealTimers();
  }
});

test("auto suggestions keep rotating the 20-turn window after 100 system finals rotate", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    let replies = 0;
    vi.mocked(invoke).mockImplementation(async (name) => {
      if (name === "request_assistance") {
        replies += 1;
        return { kind: "reply", english: `Rotated ${replies}`, spanish: `Rotada ${replies}` };
      }
      return null;
    });
    await act(async () => root.render(<Screen />));
    await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
    await act(async () => autoSuggestions().click());
    await act(async () => memoryBox().click());
    let systemFinals = Array.from({ length: 100 }, (_, index) =>
      finalTurn(index + 1, `Statement ${index + 1}.`, (index + 1) * 1000),
    );
    await act(async () => emit([listeningStatus(2), listeningStatus(2, systemFinals)]));
    const ask = async (id: number, sequence: number) => {
      const prior = systemFinals.slice(-20).map((final) => ({
        source: "system" as const,
        text: final.text,
      }));
      const question = finalTurn(id, `Rotating question ${id}?`, id * 1000);
      systemFinals = [...systemFinals, question].slice(-100);
      await act(async () => emit([listeningStatus(sequence), listeningStatus(sequence, systemFinals)]));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(350);
      });
      expect(lastReplyPayload()).toEqual({
        requestId: expect.any(Number),
        action: "reply",
        text: question.text,
        recentConversation: { includeMicrophone: false, turns: prior },
      });
      expect(document.querySelector("#suggestions .suggestion .speech")?.textContent).toBe(
        `Rotated ${replies}`,
      );
      expect(autoSuggestions().checked).toBe(true);
    };
    await ask(101, 3);
    systemFinals = [
      ...systemFinals,
      finalTurn(102, "Statement 102.", 102_000),
    ].slice(-100);
    await act(async () => emit([listeningStatus(4), listeningStatus(4, systemFinals)]));
    await ask(103, 5);
    expect(requestCalls()).toHaveLength(2);
    expect(replies).toBe(2);
    expect(invoke).not.toHaveBeenCalledWith("reset_session");
  } finally {
    vi.useRealTimers();
  }
});

test("conversation memory keeps chronological order and corrected speakers", async () => {
  vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "Answer", spanish: "Respuesta" });
  await act(async () => root.render(<Screen />));
  await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
  await act(async () => memoryBox().click());
  const first = finalTurn(1, "First statement.", 10_000, 1);
  const second = finalTurn(2, "Second statement.", 11_000, 0);
  await act(async () =>
    emit([listeningStatus(2), listeningStatus(2, [first, second])]),
  );
  await click("Participante 2");
  await act(async () => {
    const choice = Array.from(
      document.querySelectorAll<HTMLButtonElement>("dialog[open] button"),
    ).find((button) => button.textContent?.trim() === "Participante 1");
    if (!choice) throw new Error("Missing speaker choice");
    choice.click();
  });
  expect(memoryBox().checked).toBe(true);
  await act(async () => typeInto(replyField(), "Manual question"));
  await click("Sugerir respuesta");
  expect(lastReplyPayload()).toEqual({
    requestId: expect.any(Number),
    action: "reply",
    text: "Manual question",
    recentConversation: {
      includeMicrophone: false,
      turns: [
        { source: "system", text: "First statement.", speaker: 0 },
        { source: "system", text: "Second statement.", speaker: 0 },
      ],
    },
  });
});

test("conversation memory keeps the latest 20 turns", async () => {
  vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "Answer", spanish: "Respuesta" });
  await act(async () => root.render(<Screen />));
  await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
  await act(async () => memoryBox().click());
  const turns = Array.from({ length: 22 }, (_, index) =>
    finalTurn(index + 1, `Turn ${index + 1}`, (index + 1) * 1000),
  );
  await act(async () => emit([listeningStatus(2), listeningStatus(2, turns)]));
  await act(async () => typeInto(replyField(), "Typed question"));
  await click("Sugerir respuesta");
  const recent = lastReplyPayload().recentConversation;
  expect(recent?.includeMicrophone).toBe(false);
  expect(recent?.turns).toHaveLength(20);
  expect(recent?.turns[0].text).toBe("Turn 3");
  expect(recent?.turns.at(-1)?.text).toBe("Turn 22");
});

test("conversation memory keeps the latest 6000 raw code points", async () => {
  vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "Answer", spanish: "Respuesta" });
  await act(async () => root.render(<Screen />));
  await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
  await act(async () => memoryBox().click());
  const chunk = (index: number) => `${index}${"😀".repeat(999)}`;
  const turns = Array.from({ length: 7 }, (_, index) =>
    finalTurn(index + 1, chunk(index + 1), (index + 1) * 1000),
  );
  await act(async () => emit([listeningStatus(2), listeningStatus(2, turns)]));
  await act(async () => typeInto(replyField(), "Typed question"));
  await click("Sugerir respuesta");
  const recent = lastReplyPayload().recentConversation;
  expect(recent?.turns.map((turn) => turn.text[0])).toEqual(["2", "3", "4", "5", "6", "7"]);
  expect(recent?.turns.map((turn) => [...turn.text].length)).toEqual([
    1000, 1000, 1000, 1000, 1000, 1000,
  ]);
});

test.each([
  { name: "restart", reconnect: false },
  { name: "reconnect", reconnect: true },
])(
  "a system %s expires conversation memory, cancels a pending reply and never replays history",
  async ({ reconnect }) => {
    let finish!: (value: unknown) => void;
    const late = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    vi.mocked(invoke).mockImplementation((name, args) => {
      if (name === "cancel_assistance") return Promise.resolve(null);
      if (name !== "request_assistance") return Promise.resolve(null);
      const text = (args as { text: string }).text;
      return text === "Pending before system change"
        ? late
        : Promise.resolve({ kind: "reply", english: "Fresh", spanish: "Nueva" });
    });
    await act(async () => root.render(<Screen />));
    await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
    await act(async () => memoryBox().click());
    await act(async () => micBox().click());
    const oldSystem = finalTurn(10, "Old system.", 10_000, 1);
    const oldMic = finalTurn(5, "Old mic.", 10_500);
    await act(async () =>
      emit([listeningStatus(2, [oldMic]), listeningStatus(2, [oldSystem])]),
    );
    await act(async () =>
      typeInto(replyField(), "Pending before system change"),
    );
    await click("Sugerir respuesta");
    expect(requestCalls()).toHaveLength(1);

    const currentSystem = listeningStatus(2, [oldSystem]);
    if (reconnect) {
      await act(async () =>
        emit([
          listeningStatus(2, [oldMic]),
          {
            ...currentSystem,
            transcription: { ...currentSystem.transcription, sequence: 3, reconnects: 1 },
          },
        ]),
      );
    } else {
      await act(async () => emit([listeningStatus(2, [oldMic]), newSession(3, "listening")]));
    }
    expect(memoryBox().checked).toBe(false);
    expect(invoke).toHaveBeenCalledWith("cancel_assistance", expect.anything());
    await act(async () => finish({ kind: "reply", english: "Stale", spanish: "Viejo" }));
    expect(document.querySelector(".suggestion .speech")).toBeNull();

    await act(async () => memoryBox().click());
    expect(memoryBox().checked).toBe(true);
    const baseSystem = reconnect
      ? { ...currentSystem, transcription: { ...currentSystem.transcription, sequence: 3, reconnects: 1 } }
      : newSession(3, "listening");
    const fresh = finalTurn(20, "Fresh system.", 20_000, 0);
    await act(async () =>
      emit([
        listeningStatus(2, [oldMic]),
        {
          ...baseSystem,
          transcription: {
            ...baseSystem.transcription,
            sequence: 4,
            finals: [...baseSystem.transcription.finals, fresh],
          },
        },
      ]),
    );
    await act(async () => typeInto(replyField(), "Fresh question"));
    await click("Sugerir respuesta");
    const payload = lastReplyPayload();
    expect(payload.text).toBe("Fresh question");
    expect(payload.recentConversation?.turns).toEqual([
      { source: "system", text: "Fresh system.", speaker: 0 },
    ]);
    expect(JSON.stringify(payload)).not.toContain("Old system");
    expect(JSON.stringify(payload)).not.toContain("Old mic");
    expect(document.querySelector(".suggestion .speech")?.textContent).toBe("Fresh");
  },
);

test.each([
  { name: "revoking microphone consent", reconnect: false },
  { name: "a microphone reconnect in the same session", reconnect: true },
])(
  "%s cancels a pending manual reply, ignores late results and excludes microphone history",
  async ({ reconnect }) => {
    let finish!: (value: unknown) => void;
    const late = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    vi.mocked(invoke).mockImplementation((name, args) => {
      if (name === "cancel_assistance") return Promise.resolve(null);
      if (name !== "request_assistance") return Promise.resolve(null);
      const text = (args as { text: string }).text;
      return text === "Pending manual"
        ? late
        : Promise.resolve({ kind: "reply", english: "Fresh", spanish: "Nueva" });
    });
    await act(async () => root.render(<Screen />));
    await act(async () => emit([listeningStatus(1), listeningStatus(1, [baselineQuestion])]));
    await act(async () => memoryBox().click());
    await act(async () => micBox().click());
    const okay = finalTurn(6, "Okay", 11_000);
    const statement = finalTurn(11, "System prior.", 10_500, 1);
    await act(async () =>
      emit([
        listeningStatus(2, [okay]),
        listeningStatus(2, [baselineQuestion, statement]),
      ]),
    );
    await act(async () => typeInto(replyField(), "Pending manual"));
    await click("Sugerir respuesta");
    expect(requestCalls()).toHaveLength(1);
    expect(document.body.textContent).toContain("Generando…");

    if (reconnect) {
      const mic = listeningStatus(3, [okay]);
      await act(async () =>
        emit([
          { ...mic, transcription: { ...mic.transcription, reconnects: 1 } },
          listeningStatus(3, [baselineQuestion, statement]),
        ]),
      );
    } else {
      await act(async () => micBox().click());
    }
    expect(micBox().checked).toBe(false);
    expect(memoryBox().checked).toBe(true);
    expect(invoke).toHaveBeenCalledWith("cancel_assistance", expect.anything());
    expect(document.body.textContent).not.toContain("Generando…");
    await act(async () => finish({ kind: "reply", english: "Stale", spanish: "Viejo" }));
    expect(document.querySelector(".suggestion .speech")).toBeNull();

    await act(async () => typeInto(replyField(), "After expiry"));
    await click("Sugerir respuesta");
    expect(lastReplyPayload()).toEqual({
      requestId: expect.any(Number),
      action: "reply",
      text: "After expiry",
      recentConversation: {
        includeMicrophone: false,
        turns: [{ source: "system", text: "System prior.", speaker: 1 }],
      },
    });
  },
);

test("a system reconnect cancels an in-flight automatic reply and ignores its late result", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    let finish!: (value: unknown) => void;
    const late = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    vi.mocked(invoke).mockImplementation((name) => {
      if (name === "cancel_assistance") return Promise.resolve(null);
      if (name === "request_assistance") return late;
      return Promise.resolve(null);
    });
    await act(async () => root.render(<Screen />));
    await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
    await act(async () => autoSuggestions().click());
    await act(async () => memoryBox().click());
    await act(async () => micBox().click());
    const okay = finalTurn(6, "Okay", 11_000);
    await act(async () =>
      emit([
        listeningStatus(2, [okay]),
        listeningStatus(2, [baselineQuestion, nextQuestion]),
      ]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(requestCalls()).toHaveLength(1);
    expect(lastReplyPayload().text).toBe("What's next?");
    const system = listeningStatus(3, [baselineQuestion, nextQuestion]);
    await act(async () =>
      emit([
        listeningStatus(3, [okay]),
        {
          ...system,
          transcription: { ...system.transcription, reconnects: 1 },
        },
      ]),
    );
    expect(memoryBox().checked).toBe(false);
    expect(invoke).toHaveBeenCalledWith("cancel_assistance", expect.anything());
    await act(async () => finish({ kind: "reply", english: "Stale", spanish: "Viejo" }));
    expect(document.querySelector(".suggestion .speech")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("new session resets conversation memory, automatic suggestions and microphone consent", async () => {
  vi.mocked(invoke).mockImplementation(async (name) => {
    if (name === "reset_session") {
      return [
        { ...listeningStatus(1), source: "mic" },
        { ...listeningStatus(1), source: "system" },
      ];
    }
    if (name === "request_assistance") {
      return { kind: "reply", english: "Fresh answer", spanish: "Nueva" };
    }
    return null;
  });
  await act(async () => root.render(<Screen />));
  await act(async () => emit([listeningStatus(1), listeningStatus(1)]));
  await act(async () => memoryBox().click());
  await act(async () => autoSuggestions().click());
  await act(async () => micBox().click());
  await act(async () =>
    emit([
      listeningStatus(2, [finalTurn(6, "Okay", 11_000)]),
      listeningStatus(2, [finalTurn(11, "Earlier statement.", 10_500, 1)]),
    ]),
  );
  await act(async () => typeInto(replyField(), "Old question"));
  await click("Sugerir respuesta");
  expect(document.querySelector(".suggestion .speech")?.textContent).toBe("Fresh answer");
  await act(async () => autoSuggestions().click());
  expect(memoryBox().checked).toBe(true);
  expect(autoSuggestions().checked).toBe(true);
  expect(micBox().checked).toBe(true);

  await click("Nueva sesión");
  await click("Limpiar y continuar");
  expect(invoke).toHaveBeenCalledWith("reset_session");
  expect(invoke).not.toHaveBeenCalledWith("set_capture", expect.anything());
  expect(memoryBox().checked).toBe(false);
  expect(autoSuggestions().checked).toBe(false);
  expect(micConsentAvailable()).toBe(false);
  expect(replyField().value).toBe("");
  expect(document.querySelector(".suggestion .speech")).toBeNull();

  await act(async () => memoryBox().click());
  expect(micBox().checked).toBe(false);
  await act(async () => typeInto(replyField(), "New question"));
  await click("Sugerir respuesta");
  expect(lastReplyPayload().recentConversation).toBeUndefined();
});

test("a single system reconnect snapshot with a new question expires memory and microphone before auto sends history", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    vi.mocked(invoke).mockResolvedValue({ kind: "reply", english: "A", spanish: "B" });
    await act(async () => root.render(<Screen />));
    const prior = finalTurn(10, "Pre-opt-in statement.", 10_000, 1);
    await act(async () => emit([listeningStatus(1), listeningStatus(1, [prior])]));
    await act(async () => memoryBox().click());
    await act(async () => micBox().click());
    await act(async () => autoSuggestions().click());
    expect(memoryBox().checked).toBe(true);
    expect(micBox().checked).toBe(true);
    expect(autoSuggestions().checked).toBe(true);

    const afterOptIn = finalTurn(11, "Post-opt-in statement.", 11_000, 0);
    await act(async () =>
      emit([listeningStatus(2), listeningStatus(2, [prior, afterOptIn])]),
    );
    const reconnected = listeningStatus(3, [
      prior,
      afterOptIn,
      finalQuestion(12, "New question?"),
    ]);
    await act(async () =>
      emit([
        listeningStatus(2),
        {
          ...reconnected,
          transcription: { ...reconnected.transcription, reconnects: 1 },
        },
      ]),
    );
    expect(memoryBox().checked).toBe(false);
    expect(micOptIn()?.checked ?? false).toBe(false);
    expect(micConsentAvailable()).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    for (const [, args] of requestCalls()) {
      expect(args as Record<string, unknown>).not.toHaveProperty("recentConversation");
    }
  } finally {
    vi.useRealTimers();
  }
});

test("a new automatic question hides the previous answer during debounce and after a non-question final cancels it", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    let calls = 0;
    vi.mocked(invoke).mockImplementation(async (name) => {
      if (name === "cancel_assistance") return null;
      if (name !== "request_assistance") return null;
      calls++;
      return calls === 1
        ? { kind: "reply", english: "Previous answer", spanish: "Anterior" }
        : { kind: "reply", english: "New answer", spanish: "Nueva" };
    });
    await act(async () => root.render(<Screen />));
    await act(async () => emit([idle, listeningStatus(1)]));
    await act(async () => autoSuggestions().click());
    await act(async () =>
      emit([idle, listeningStatus(2, [finalQuestion(1, "First question?")])]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(requestCalls()).toHaveLength(1);
    expect(document.querySelector(".suggestion .speech")?.textContent).toBe("Previous answer");

    await act(async () =>
      emit([
        idle,
        listeningStatus(3, [
          finalQuestion(1, "First question?"),
          finalQuestion(2, "Second question?"),
        ]),
      ]),
    );
    expect(document.querySelector(".suggestion .speech")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    await act(async () =>
      emit([
        idle,
        listeningStatus(4, [
          finalQuestion(1, "First question?"),
          finalQuestion(2, "Second question?"),
          finalTurn(3, "Just a statement.", 3000),
        ]),
      ]),
    );
    expect(document.querySelector(".suggestion .speech")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(requestCalls()).toHaveLength(1);
    expect(document.querySelector(".suggestion .speech")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

function sessionPerformance() {
  const details = document.querySelector<HTMLDetailsElement>(
    "dialog details.session-performance",
  );
  if (!details) throw new Error("Missing 'Rendimiento de la sesión' details");
  return details;
}

async function openPerformance() {
  if (!document.querySelector("dialog[open]")) {
    const trigger = document.querySelector<HTMLButtonElement>(".session-state");
    if (!trigger) throw new Error("Missing capture dialog trigger");
    await act(async () => trigger.click());
  }
  return sessionPerformance();
}

function performanceText() {
  return sessionPerformance().textContent ?? "";
}

function sourcePerformance(name: string) {
  const section = Array.from(
    sessionPerformance().querySelectorAll<HTMLElement>(".performance-source"),
  ).find((item) => item.querySelector("h4")?.textContent === name);
  if (!section) throw new Error(`Missing performance source: ${name}`);
  return section;
}

function metric(label: string, source?: "Micrófono" | "Audio del sistema") {
  const root = source ? sourcePerformance(source) : sessionPerformance();
  const item = Array.from(root.querySelectorAll("li")).find((li) =>
    li.textContent?.startsWith(label),
  );
  if (!item) throw new Error(`Missing performance metric: ${label}`);
  return item.textContent ?? "";
}

function timing(label: string) {
  const match = metric(label).match(/intentos: (\d+) · promedio: (.+?) · éxitos: (\d+)/);
  if (!match) throw new Error(`Missing performance timing: ${label}`);
  return { attempts: Number(match[1]), average: match[2], successes: Number(match[3]) };
}

function measured(
  status: audio.SourceStatus,
  transcription?: NonNullable<audio.Transcript["metrics"]>,
  translation?: NonNullable<audio.Translation["metrics"]>,
): audio.SourceStatus {
  return {
    ...status,
    transcription: {
      ...status.transcription,
      ...(transcription ? { metrics: transcription } : {}),
    },
    translation: {
      ...status.translation,
      ...(translation ? { metrics: translation } : {}),
    },
  };
}

test("session performance mounts collapsed in the open dialog after sources and shows metrics", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  await act(async () => root.render(<Screen />));
  expect(document.querySelector("dialog details.session-performance")).toBeNull();
  const details = await openPerformance();
  expect(details.open).toBe(false);
  expect(details.querySelector("summary")?.textContent).toBe("Rendimiento de la sesión");
  const sourceSections = Array.from(document.querySelectorAll("dialog .source"));
  expect(sourceSections).toHaveLength(2);
  expect(
    sourceSections.every(
      (source) => source.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING,
    ),
  ).toBe(true);
  expect(performanceText()).toContain("no facturación");
  expect(metric("Deepgram · audio enviado", "Micrófono")).toContain("–");
  expect(timing("Respuesta manual")).toEqual({ attempts: 0, average: "–", successes: 0 });

  const mic = measured(
    {
      ...idle,
      transcription: { ...idle.transcription, latency_ms: 321 },
      translation: { ...idle.translation, latency_ms: 654 },
    },
    { audio_ms: 125000, final_count: 3, final_lag_ms_total: 900 },
    { final_requests: 2, preview_requests: 5, completed: 2, latency_ms_total: 1500 },
  );
  const systemNoSamples = measured(
    {
      ...idle,
      meter: { ...idle.meter, phase: "running", sequence: 2 },
      transcription: { ...idle.transcription, phase: "listening", sequence: 2 },
      translation: { ...idle.translation, phase: "active", sequence: 2 },
    },
    { audio_ms: 0, final_count: 0, final_lag_ms_total: 0 },
    { final_requests: 0, preview_requests: 0, completed: 0, latency_ms_total: 0 },
  );
  await act(async () => emit([mic, systemNoSamples]));
  expect(metric("Deepgram · audio enviado", "Micrófono")).toContain("2 min 5 s");
  expect(metric("Deepgram · finalización estimada", "Micrófono")).toContain("300 ms · muestras: 3");
  expect(metric("Traducción final", "Micrófono")).toContain("750 ms · completadas: 2");
  expect(metric("Intentos de traducción", "Micrófono")).toContain("finales 2 · borradores 5");
  const micSource = document.querySelectorAll(".source")[0]?.textContent ?? "";
  expect(micSource).toContain("STT parcial: 321 ms");
  expect(micSource).toContain("Traducción: 654 ms");

  const system = "Audio del sistema" as const;
  expect(metric("Deepgram · audio enviado", system)).toContain("0 s");
  expect(metric("Deepgram · audio enviado", system)).not.toContain("–");
  expect(metric("Deepgram · finalización estimada", system)).toContain("– · muestras: 0");
  expect(metric("Traducción final", system)).toContain("– · completadas: 0");
  expect(metric("Intentos de traducción", system)).toContain("finales 0 · borradores 0");

  const systemZero = measured(
    {
      ...systemNoSamples,
      meter: { ...systemNoSamples.meter, sequence: 3 },
      transcription: { ...systemNoSamples.transcription, sequence: 3 },
      translation: { ...systemNoSamples.translation, sequence: 3 },
    },
    { audio_ms: 0, final_count: 1, final_lag_ms_total: 0 },
    { final_requests: 0, preview_requests: 0, completed: 1, latency_ms_total: 0 },
  );
  await act(async () => emit([mic, systemZero]));
  expect(metric("Deepgram · finalización estimada", system)).toContain("0 ms · muestras: 1");
  expect(metric("Traducción final", system)).toContain("0 ms · completadas: 1");

  const beforeRepeat = performanceText();
  await act(async () => emit([mic, systemZero]));
  await act(async () => emit([mic, systemZero]));
  expect(performanceText()).toBe(beforeRepeat);
  await click("Volver a Live Session");
  expect(document.querySelector("dialog details.session-performance")).toBeNull();
});

test("session performance separates manual, automatic and idea/draft timings", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    interface PendingRequest {
      action: string;
      resolve: (value: unknown) => void;
      reject: (error: unknown) => void;
    }
    const requests: PendingRequest[] = [];
    vi.mocked(invoke).mockImplementation((name, args) => {
      if (name === "cancel_assistance") return Promise.resolve(null);
      if (name === "request_assistance") {
        const action = (args as { action: string }).action;
        return new Promise<unknown>((resolve, reject) => {
          requests.push({ action, resolve, reject });
        });
      }
      return Promise.resolve(null);
    });
    await act(async () => root.render(<Screen />));
    await openPerformance();

    await act(async () => typeInto(replyField(), "Question"));
    await click("Sugerir respuesta");
    expect(requests.map(({ action }) => action)).toEqual(["reply"]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    await act(async () =>
      requests[0].resolve({ kind: "reply", english: "Answer", spanish: "Respuesta" }),
    );
    expect(timing("Respuesta manual")).toEqual({ attempts: 1, average: "250 ms", successes: 1 });
    expect(timing("Respuesta automática")).toEqual({ attempts: 0, average: "–", successes: 0 });
    expect(timing("Traducir/Redactar")).toEqual({ attempts: 0, average: "–", successes: 0 });

    await clickMode("Traducir");
    await act(async () => typeInto(replyField(), "Hola"));
    await clickSubmit();
    expect(requests[1]?.action).toBe("idea");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    await act(async () => requests[1].resolve({ kind: "idea", english: "Hello" }));
    await clickMode("Redactar");
    expect(replyField().value).toBe("Hola");
    await act(async () => typeInto(replyField(), "Saludo"));
    await clickSubmit();
    expect(requests[2]?.action).toBe("draft");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await act(async () => requests[2].resolve({ kind: "idea", english: "Greeting" }));
    expect(timing("Traducir/Redactar")).toEqual({ attempts: 2, average: "200 ms", successes: 2 });
    expect(timing("Respuesta manual")).toEqual({ attempts: 1, average: "250 ms", successes: 1 });

    await clickMode("Responder");
    await act(async () => typeInto(replyField(), "Retry question"));
    await click("Sugerir respuesta");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    await act(async () => requests[3].reject("OpenAI rate limit reached. Retry later."));
    expect(timing("Respuesta manual")).toEqual({ attempts: 2, average: "250 ms", successes: 1 });

    await act(async () => typeInto(replyField(), "Canceled question"));
    await click("Sugerir respuesta");
    await act(async () => typeInto(replyField(), "Edited question"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    await act(async () =>
      requests[4].resolve({ kind: "reply", english: "Stale", spanish: "Viejo" }),
    );
    expect(document.querySelector(".suggestion .speech")).toBeNull();
    expect(timing("Respuesta manual")).toEqual({ attempts: 3, average: "250 ms", successes: 1 });
  } finally {
    vi.useRealTimers();
  }
});

test("automatic assistance timing excludes debounce while its indicator includes wait", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    let finish!: (value: unknown) => void;
    const pending = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    vi.mocked(invoke).mockImplementation((name) =>
      name === "request_assistance" ? pending : Promise.resolve(null),
    );
    await act(async () => root.render(<Screen />));
    await act(async () => emit([idle, listeningStatus(1)]));
    await act(async () => autoSuggestions().click());
    await act(async () => emit([idle, listeningStatus(2, [finalQuestion(1, "First auto?")])]));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await act(async () => emit([idle, listeningStatus(3, [finalQuestion(2, "Statement.")])]));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(requestCalls()).toHaveLength(0);
    await openPerformance();
    expect(timing("Respuesta automática")).toEqual({ attempts: 0, average: "–", successes: 0 });

    await act(async () => emit([idle, listeningStatus(4, [finalQuestion(3, "Auto question?")])]));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(requestCalls()).toHaveLength(1);
    await act(async () => finish({ kind: "reply", english: "Auto answer", spanish: "Respuesta" }));
    expect(document.querySelector("#suggestions .auto-indicator")?.textContent).toContain("650 ms");
    expect(timing("Respuesta automática")).toEqual({ attempts: 1, average: "300 ms", successes: 1 });
    expect(timing("Respuesta manual")).toEqual({ attempts: 0, average: "–", successes: 0 });
  } finally {
    vi.useRealTimers();
  }
});

test("new session resets assistance and translation usage aggregates through the existing session key", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    let finish!: (value: unknown) => void;
    const pending = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    vi.mocked(invoke).mockImplementation((name) => {
      if (name === "request_assistance") return pending;
      if (name === "reset_session") {
        return Promise.resolve(
          (["mic", "system"] as const).map((source) => ({
            ...idle,
            source,
            meter: { ...idle.meter, sequence: 3 },
            transcription: { ...idle.transcription, sequence: 3 },
            translation: { ...idle.translation, sequence: 3 },
          })),
        );
      }
      return Promise.resolve(null);
    });
    await act(async () => root.render(<Screen />));
    await openPerformance();
    const usageTranslation = {
      final_usage: { input_tokens: 40, output_tokens: 10, reports: 1 },
      preview_usage: { input_tokens: 20, output_tokens: 5, reports: 2 },
    };
    await act(async () =>
      emit([
        measured(
          {
            ...idle,
            meter: { ...idle.meter, sequence: 2 },
            transcription: { ...idle.transcription, sequence: 2 },
            translation: { ...idle.translation, sequence: 2 },
          },
          undefined,
          {
            final_requests: 1,
            preview_requests: 2,
            completed: 1,
            latency_ms_total: 420,
            ...usageTranslation,
          },
        ),
        idle,
      ]),
    );
    await act(async () => typeInto(replyField(), "Question"));
    await click("Sugerir respuesta");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420);
    });
    await act(async () =>
      finish({
        kind: "reply",
        english: "Answer",
        spanish: "Respuesta",
        usage: { input_tokens: 100, output_tokens: 20 },
      }),
    );
    expect(timing("Respuesta manual")).toEqual({ attempts: 1, average: "420 ms", successes: 1 });
    expect(metric("Respuesta manual")).toContain(
      "tokens: entrada 100 · salida 20 · reportes 1",
    );
    expect(metric("OpenAI · finales", "Micrófono")).toContain(
      "entrada 40 · salida 10 · reportes 1",
    );
    expect(metric("OpenAI · borradores", "Micrófono")).toContain(
      "entrada 20 · salida 5 · reportes 2",
    );
    expect(metric("Total reportado")).toContain("entrada 160 · salida 35 · reportes 4");

    await click("Nueva sesión");
    await click("Limpiar y continuar");
    expect(invoke).toHaveBeenCalledWith("reset_session");
    await openPerformance();
    expect(timing("Respuesta manual")).toEqual({ attempts: 0, average: "–", successes: 0 });
    expect(timing("Respuesta automática")).toEqual({ attempts: 0, average: "–", successes: 0 });
    expect(timing("Traducir/Redactar")).toEqual({ attempts: 0, average: "–", successes: 0 });
    expect(metric("Respuesta manual")).toContain("tokens: entrada – · salida – · reportes 0");
    expect(metric("OpenAI · finales", "Micrófono")).toContain(
      "entrada – · salida – · reportes –",
    );
    expect(metric("OpenAI · borradores", "Micrófono")).toContain(
      "entrada – · salida – · reportes –",
    );
    expect(metric("Total reportado")).toContain("entrada – · salida – · reportes 0");
    expect(performanceText()).not.toContain("160");
    expect(metric("Deepgram · audio enviado", "Micrófono")).toContain("–");
  } finally {
    vi.useRealTimers();
  }
});
