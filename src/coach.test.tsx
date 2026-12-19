// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Coach } from "./CoachPanel";
import type { Preferences } from "./session";
import type { AudioControls } from "./useAudio";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

let container: HTMLDivElement;
let root: Root;

const defaultPrefs: Preferences = {
  mic: true,
  system: true,
  micDevice: "mic-1",
  systemDevice: "sys-1",
  deepgram: true,
  openai: true,
  profile: false,
  language: "en",
  translate: "live",
  micTranslate: false,
  opacity: 84,
};

function makeAudio(overrides?: {
  systemRunning?: boolean;
  micRunning?: boolean;
  micError?: string;
  micSession?: number;
  micSegments?: { id: number; text: string }[];
  micPartial?: string;
  onMicChange?: (start: boolean) => void;
}): AudioControls {
  let micRunning = Boolean(overrides?.micRunning);
  const micError = overrides?.micError;
  const micSession = overrides?.micSession ?? 1;
  const micSegments = overrides?.micSegments ?? [];
  const change = vi.fn(async (source, start) => {
    if (source === "mic") {
      overrides?.onMicChange?.(start);
      if (!overrides?.onMicChange) {
        micRunning = start;
      }
    }
  });
  return {
    status: undefined,
    unavailable: false,
    resetting: false,
    sessionKey: 0,
    reset: vi.fn(async () => {}),
    change,
    info: (source) => {
      const running = source === "system" ? Boolean(overrides?.systemRunning) : micRunning;
      return {
        list: undefined,
        refresh: vi.fn(async () => {}),
        selected: source === "mic" ? "mic-1" : "sys-1",
        running,
        stopping: false,
        canStart: !running,
        device: undefined,
        error: source === "mic" ? micError : undefined,
        current: {
          meter: {
            phase: running ? "running" : "idle",
            session: micSession,
            sequence: 1,
            peak: 0,
            signal_seen: false,
            elapsed_ms: 0,
            frames: 0,
            dropped: 0,
            rate: 48000,
            channels: 1,
            input: "mic-1",
            output: null,
            error: null,
          },
          transcription: {
            session: micSession,
            sequence: 1,
            phase: running ? "listening" : "off",
            language: "en",
            partial: source === "mic" ? (overrides?.micPartial ?? null) : null,
            finals:
              source === "mic"
                ? micSegments.map((s) => ({
                    id: s.id,
                    text: s.text,
                    captured_at: 0,
                    start_ms: 0,
                    duration_ms: 500,
                  }))
                : [],
            error: source === "mic" ? (micError ?? null) : null,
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
        },
      };
    },
  };
}

function buttonByText(label: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll("button")).find((button) =>
    button.textContent?.includes(label),
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

function typeInto(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(textarea, value);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.mocked(invoke).mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

test("starts practice, reveals on-demand hints in two steps, toggles translation, submits attempt and shows summary", async () => {
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "speak_english" || command === "stop_speech") return null;
    if (command === "request_coach") {
      const payload = args as { kind: string };
      if (payload.kind === "start") {
        return {
          kind: "start",
          coachEnglish: "Can you walk me through your architecture?",
          coachSpanish: "¿Puedes explicarme tu arquitectura?",
          hint: {
            keywords: ["bounded queue", "trade-off"],
            structureCue: "Contexto + decisión",
            fullEnglish: "We used a bounded queue to keep audio nonblocking.",
            fullSpanish: "Usamos una cola acotada para no bloquear el audio.",
          },
        };
      }
      if (payload.kind === "turn") {
        return {
          kind: "turn",
          feedback: {
            workedWell: "Explicación clara y directa.",
            naturalEnglish: "We used a bounded queue so the audio callback stays nonblocking.",
            adjustment: "Usa «stays nonblocking» en presente para describir el diseño actual.",
          },
          coachEnglish: "What trade-off did that introduce?",
          coachSpanish: "¿Qué trade-off introdujo eso?",
        };
      }
      if (payload.kind === "summary") {
        return {
          kind: "summary",
          strengths: ["Explicación concreta sin rodeos."],
          patterns: ["Preferir presente simple al describir arquitectura actual."],
        };
      }
    }
    return null;
  });

  const audio = makeAudio();
  await act(async () => {
    root.render(<Coach audio={audio} prefs={defaultPrefs} active configure={vi.fn()} />);
  });

  // Summary disabled before any attempt.
  expect(buttonByText("Terminar y ver resumen").disabled).toBe(true);

  await act(async () => buttonByText("Iniciar práctica").click());
  expect(document.body.textContent).toContain("Can you walk me through your architecture?");
  expect(document.body.textContent).not.toContain("¿Puedes explicarme tu arquitectura?");

  // Toggle translation.
  await act(async () => buttonByText("Ver traducción").click());
  expect(document.body.textContent).toContain("¿Puedes explicarme tu arquitectura?");

  // On-demand help: click 1 reveals keywords, click 2 reveals full suggestion.
  expect(document.body.textContent).not.toContain("bounded queue");
  await act(async () => buttonByText("Pedir ayuda").click());
  expect(document.body.textContent).toContain("bounded queue");
  expect(document.body.textContent).not.toContain(
    "We used a bounded queue to keep audio nonblocking.",
  );
  await act(async () => buttonByText("Ver sugerencia completa").click());
  expect(document.body.textContent).toContain(
    "We used a bounded queue to keep audio nonblocking.",
  );

  // Submit typed attempt.
  const textarea = document.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Tu intento en inglés"]',
  );
  if (!textarea) throw new Error("Missing attempt textarea");
  await act(async () => typeInto(textarea, "We used a bounded queue for audio."));
  await act(async () => buttonByText("Enviar intento").click());

  expect(document.body.textContent).toContain("Explicación clara y directa.");
  expect(document.body.textContent).toContain("What trade-off did that introduce?");
  expect(textarea.value).toBe("");

  // Request summary now enabled.
  expect(buttonByText("Terminar y ver resumen").disabled).toBe(false);
  await act(async () => buttonByText("Terminar y ver resumen").click());
  expect(document.body.textContent).toContain("Resumen de práctica");
  expect(document.body.textContent).toContain("Explicación concreta sin rodeos.");
});

test("preserves attempt text when OpenAI fails and blocks mic when Live Session is capturing", async () => {
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "speak_english" || command === "stop_speech") return null;
    if (command === "request_coach") {
      const payload = args as { kind: string };
      if (payload.kind === "start") {
        return {
          kind: "start",
          coachEnglish: "What is your main blocker today?",
          coachSpanish: "¿Cuál es tu bloqueo principal hoy?",
        };
      }
      throw "OpenAI rate limit reached. Retry later.";
    }
    return null;
  });

  const audio = makeAudio({ systemRunning: true });
  await act(async () => {
    root.render(<Coach audio={audio} prefs={defaultPrefs} active configure={vi.fn()} />);
  });

  expect(document.body.textContent).toContain("Live Session está capturando audio");
  await act(async () => buttonByText("Iniciar práctica").click());
  expect(buttonByText("Hablar intento").disabled).toBe(true);

  const textarea = document.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Tu intento en inglés"]',
  );
  if (!textarea) throw new Error("Missing attempt textarea");
  await act(async () => typeInto(textarea, "Waiting on API credentials."));
  await act(async () => buttonByText("Enviar intento").click());

  expect(document.body.textContent).toContain("límite temporal");
  expect(textarea.value).toBe("Waiting on API credentials.");
});

test("records voice attempt into editable textarea, locks scenario while active, recovers from mic start error, and cleans up when leaving tab", async () => {
  let resolveTurn!: (value: unknown) => void;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "speak_english" || command === "stop_speech" || command === "cancel_coach") {
      return null;
    }
    if (command === "request_coach") {
      const payload = args as { kind: string };
      if (payload.kind === "start") {
        return {
          kind: "start",
          coachEnglish: "Tell me about your Rust backend.",
          coachSpanish: "Cuéntame sobre tu backend en Rust.",
        };
      }
      return new Promise((resolve) => {
        resolveTurn = resolve;
      });
    }
    return null;
  });

  // 1) Mic start failure resets coachOwnsMic and displays mic error.
  const failedMicAudio = makeAudio({
    micError: "Microphone permission denied.",
    onMicChange: () => {
      // Simulate failed start: running stays false.
    },
  });
  await act(async () => {
    root.render(<Coach audio={failedMicAudio} prefs={defaultPrefs} active configure={vi.fn()} />);
  });
  await act(async () => buttonByText("Iniciar práctica").click());
  // Scenario buttons lock once a practice session is active.
  expect(buttonByText("Daily standup").disabled).toBe(true);

  await act(async () => buttonByText("Hablar intento").click());
  expect(failedMicAudio.change).toHaveBeenCalledWith("mic", true, true, false, "en");
  expect(buttonByText("Hablar intento")).toBeTruthy();
  expect(document.body.textContent).toContain("Microphone permission denied.");

  // 2) Successful voice attempt transfers transcript to editable textarea and registers session.
  const recordedSessions: number[] = [];
  let activeAudio = makeAudio({ micSession: 9, micSegments: [{ id: 1, text: "Old text" }] });
  await act(async () => {
    root.render(
      <Coach
        audio={activeAudio}
        prefs={defaultPrefs}
        active
        onCoachMicSession={(id) => recordedSessions.push(id)}
        configure={vi.fn()}
      />,
    );
  });
  await act(async () => buttonByText("Hablar intento").click());
  expect(recordedSessions).toContain(9);

  // Simulate new speech finalized in the same mic session.
  activeAudio = makeAudio({
    micRunning: true,
    micSession: 9,
    micSegments: [
      { id: 1, text: "Old text" },
      { id: 2, text: "We use bounded queues" },
    ],
    micPartial: "in Rust",
  });
  await act(async () => {
    root.render(
      <Coach
        audio={activeAudio}
        prefs={defaultPrefs}
        active
        onCoachMicSession={(id) => recordedSessions.push(id)}
        configure={vi.fn()}
      />,
    );
  });
  await act(async () => buttonByText("Detener y revisar").click());
  const textarea = document.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Tu intento en inglés"]',
  );
  if (!textarea) throw new Error("Missing attempt textarea");
  expect(textarea.value).toBe("We use bounded queues in Rust");

  // 3) Switching away (active=false) cancels in-flight request and stops speech.
  await act(async () => buttonByText("Enviar intento").click());
  await act(async () => {
    root.render(
      <Coach audio={activeAudio} prefs={defaultPrefs} active={false} configure={vi.fn()} />,
    );
  });
  expect(vi.mocked(invoke)).toHaveBeenCalledWith(
    "cancel_coach",
    expect.objectContaining({ requestId: expect.any(Number) }),
  );
  resolveTurn({
    kind: "turn",
    feedback: { workedWell: "Late", naturalEnglish: "Late", adjustment: "" },
    coachEnglish: "Late?",
    coachSpanish: "¿Tarde?",
  });
});
