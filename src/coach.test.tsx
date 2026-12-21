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

test("starts practice without optional context bar, auto-sends voice attempt on stop, reveals on-demand hints and shows summary", async () => {
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "speak_english" || command === "stop_speech") return null;
    if (command === "request_coach") {
      const payload = args as { kind: string; attempt?: string };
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
      if (payload.kind === "hint") {
        return {
          kind: "hint",
          hint: {
            keywords: ["ring buffer", "nonblocking"],
            structureCue: "Problema + solución concreta",
            fullEnglish: "We used a fixed ring buffer so audio never blocks on locks.",
            fullSpanish: "Usamos un ring buffer fijo para que el audio nunca se bloquee.",
          },
        };
      }
      if (payload.kind === "turn") {
        expect(payload.attempt).toBe("We use bounded queues in Rust");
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

  // Optional context bar is removed and no editable attempt textarea is shown in voice mode.
  expect(document.body.textContent).not.toContain("Contexto temporal y perfil");
  expect(document.querySelector('textarea[aria-label="Tu intento en inglés"]')).toBeNull();
  expect(buttonByText("Terminar y ver resumen").disabled).toBe(true);

  await act(async () => buttonByText("Iniciar práctica").click());
  expect(document.body.textContent).toContain("Can you walk me through your architecture?");
  expect(document.body.textContent).not.toContain("¿Puedes explicarme tu arquitectura?");
  expect(buttonByText("Daily standup").disabled).toBe(true);
  expect(vi.mocked(invoke)).toHaveBeenCalledWith(
    "speak_english",
    expect.objectContaining({ text: "Can you walk me through your architecture?" }),
  );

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

  // Request another complete suggestion with custom Spanish guidance.
  const refineInput = document.querySelector<HTMLInputElement>(
    'input[aria-label="Matiz o idea para otra sugerencia"]',
  );
  if (!refineInput) throw new Error("Missing hint refine input");
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(refineInput, "quiero mencionar el ring buffer");
    refineInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => buttonByText("Otra sugerencia").click());
  expect(vi.mocked(invoke)).toHaveBeenCalledWith(
    "request_coach",
    expect.objectContaining({
      kind: "hint",
      currentCoachTurn: "Can you walk me through your architecture?",
      hintRequest: "quiero mencionar el ring buffer",
    }),
  );
  expect(document.body.textContent).toContain(
    "We used a fixed ring buffer so audio never blocks on locks.",
  );

  // Speak attempt -> stop auto-sends directly without manual editing.
  await act(async () => buttonByText("Hablar intento").click());
  expect(recordedSessions).toContain(9);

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

  await act(async () => buttonByText("Detener y enviar").click());
  expect(document.body.textContent).toContain("Explicación clara y directa.");
  expect(document.body.textContent).toContain("What trade-off did that introduce?");
  expect(vi.mocked(invoke)).toHaveBeenCalledWith(
    "speak_english",
    expect.objectContaining({ text: "What trade-off did that introduce?" }),
  );

  // Request summary now enabled.
  expect(buttonByText("Terminar y ver resumen").disabled).toBe(false);
  await act(async () => buttonByText("Terminar y ver resumen").click());
  expect(document.body.textContent).toContain("Resumen de práctica");
  expect(document.body.textContent).toContain("Explicación concreta sin rodeos.");
});

test("falls back to typed input when Live Session is capturing and preserves typed attempt on OpenAI failure", async () => {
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

  const textarea = document.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Tu intento en inglés"]',
  );
  if (!textarea) throw new Error("Missing fallback attempt textarea");
  await act(async () => typeInto(textarea, "Waiting on API credentials."));
  await act(async () => buttonByText("Enviar intento").click());

  expect(document.body.textContent).toContain("límite temporal");
  expect(textarea.value).toBe("Waiting on API credentials.");
});

test("recovers from mic start error, offers retry on failed spoken attempt, and cancels on tab switch", async () => {
  let failNextTurn = true;
  let resolveSecondTurn!: (value: unknown) => void;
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
      if (failNextTurn) {
        failNextTurn = false;
        throw "Could not reach OpenAI for coaching. Check your connection and retry.";
      }
      return new Promise((resolve) => {
        resolveSecondTurn = resolve;
      });
    }
    return null;
  });

  // 1) Mic start failure resets coachOwnsMic and shows error.
  const failedMicAudio = makeAudio({
    micError: "Microphone permission denied.",
    onMicChange: () => {},
  });
  await act(async () => {
    root.render(<Coach audio={failedMicAudio} prefs={defaultPrefs} active configure={vi.fn()} />);
  });
  await act(async () => buttonByText("Iniciar práctica").click());
  await act(async () => buttonByText("Hablar intento").click());
  expect(failedMicAudio.change).toHaveBeenCalledWith("mic", true, true, false, "en");
  expect(buttonByText("Hablar intento")).toBeTruthy();
  expect(document.body.textContent).toContain("Microphone permission denied.");

  // 2) Failed auto-send of spoken attempt offers non-editable retry button.
  let activeAudio = makeAudio({ micSession: 12 });
  await act(async () => {
    root.render(<Coach audio={activeAudio} prefs={defaultPrefs} active configure={vi.fn()} />);
  });
  await act(async () => buttonByText("Hablar intento").click());
  activeAudio = makeAudio({
    micRunning: true,
    micSession: 12,
    micSegments: [{ id: 1, text: "We use nonblocking queues" }],
  });
  await act(async () => {
    root.render(<Coach audio={activeAudio} prefs={defaultPrefs} active configure={vi.fn()} />);
  });
  await act(async () => buttonByText("Detener y enviar").click());
  expect(document.body.textContent).toContain("No se pudo conectar con OpenAI");
  expect(buttonByText("Reintentar envío")).toBeTruthy();

  // 3) Retry starts a pending request, and switching away (active=false) cancels it.
  await act(async () => buttonByText("Reintentar envío").click());
  await act(async () => {
    root.render(
      <Coach audio={activeAudio} prefs={defaultPrefs} active={false} configure={vi.fn()} />,
    );
  });
  expect(vi.mocked(invoke)).toHaveBeenCalledWith(
    "cancel_coach",
    expect.objectContaining({ requestId: expect.any(Number) }),
  );
  await act(async () => {
    resolveSecondTurn({
      kind: "turn",
      feedback: { workedWell: "Late", naturalEnglish: "Late", adjustment: "" },
      coachEnglish: "Late?",
      coachSpanish: "¿Tarde?",
    });
  });
});

test("handles empty voice stop, hides hint requests while recording, and avoids blank panel when switching from independent to on-demand", async () => {
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "speak_english" || command === "stop_speech") return null;
    if (command === "request_coach") {
      const payload = args as { kind: string };
      if (payload.kind === "start") {
        return {
          kind: "start",
          coachEnglish: "How do you handle backpressure?",
          coachSpanish: "¿Cómo manejas el backpressure?",
        };
      }
      if (payload.kind === "hint") {
        return {
          kind: "hint",
          hint: {
            keywords: ["bounded queue", "drop oldest"],
            structureCue: "Política + razón",
            fullEnglish: "We drop full blocks when the bounded queue fills up.",
            fullSpanish: "Descartamos bloques completos cuando se llena la cola acotada.",
          },
        };
      }
    }
    return null;
  });

  const audio = makeAudio({ micSession: 20 });
  await act(async () => {
    root.render(<Coach audio={audio} prefs={defaultPrefs} active configure={vi.fn()} />);
  });

  // Start in Independent mode (hint === undefined), then switch to Ayuda bajo demanda.
  await act(async () => buttonByText("Independiente").click());
  await act(async () => buttonByText("Iniciar práctica").click());
  await act(async () => buttonByText("Ayuda bajo demanda").click());
  expect(buttonByText("Pedir ayuda")).toBeTruthy();

  // While recording, hint request controls are hidden/blocked so Detener y enviar stays available.
  await act(async () => buttonByText("Hablar intento").click());
  expect(
    Array.from(document.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Pedir ayuda"),
    ),
  ).toBeUndefined();

  // Stopping with no captured speech reports a clear error without calling request_coach.
  const callsBeforeStop = vi.mocked(invoke).mock.calls.filter(([c]) => c === "request_coach").length;
  await act(async () => buttonByText("Detener y enviar").click());
  expect(document.body.textContent).toContain("No se detectó voz en tu intento");
  const callsAfterStop = vi.mocked(invoke).mock.calls.filter(([c]) => c === "request_coach").length;
  expect(callsAfterStop).toBe(callsBeforeStop);

  // Clicking Pedir ayuda after stopping fetches a hint on demand.
  await act(async () => buttonByText("Pedir ayuda").click());
  expect(document.body.textContent).toContain(
    "We drop full blocks when the bounded queue fills up.",
  );

  // Toggling suggestion playback shows stop state and stops on second click.
  let resolveSpeak!: () => void;
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "speak_english") {
      return new Promise<null>((resolve) => {
        resolveSpeak = () => resolve(null);
      });
    }
    return null;
  });
  const playHintBtn = document.querySelector<HTMLButtonElement>(
    'button[aria-label="Escuchar sugerencia"]',
  );
  if (!playHintBtn) throw new Error("Missing Escuchar sugerencia button");
  await act(async () => playHintBtn.click());
  const stopHintBtn = document.querySelector<HTMLButtonElement>(
    'button[aria-label="Detener sugerencia"]',
  );
  if (!stopHintBtn) throw new Error("Missing Detener sugerencia button");
  await act(async () => stopHintBtn.click());
  expect(vi.mocked(invoke)).toHaveBeenCalledWith(
    "stop_speech",
    expect.objectContaining({ requestId: expect.any(Number) }),
  );
  expect(
    document.querySelector<HTMLButtonElement>('button[aria-label="Escuchar sugerencia"]'),
  ).toBeTruthy();
  await act(async () => resolveSpeak());

  // Clicking Descartar y reintentar while recording stops the mic without calling request_coach.
  await act(async () => buttonByText("Hablar intento").click());
  const callsBeforeDiscard = vi
    .mocked(invoke)
    .mock.calls.filter(([c]) => c === "request_coach").length;
  await act(async () => buttonByText("Descartar y reintentar").click());
  expect(audio.change).toHaveBeenLastCalledWith("mic", false);
  const callsAfterDiscard = vi
    .mocked(invoke)
    .mock.calls.filter(([c]) => c === "request_coach").length;
  expect(callsAfterDiscard).toBe(callsBeforeDiscard);
  expect(buttonByText("Hablar intento")).toBeTruthy();
});
