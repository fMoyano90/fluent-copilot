import {
  Flag,
  HelpCircle,
  Languages,
  Mic,
  RotateCcw,
  Send,
  Settings as Gear,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  type AssistanceLevel,
  assistanceLevels,
  type CoachHistoryTurn,
  type CoachScenario,
  cancelCoachRequest,
  coachScenarios,
  countCodePoints,
  createCoachTracker,
  maxAttemptChars,
  maxContextChars,
  runCoachRequest,
  type TurnFeedback,
  type TurnHint,
  validateAttempt,
  validatePracticeContext,
} from "./coach";
import type { Preferences } from "./session";
import type { AudioControls } from "./useAudio";
import { useVoicePlayer } from "./useSpeech";

interface CoachProps {
  audio: AudioControls;
  prefs: Preferences;
  active: boolean;
  configure: () => void;
  onCoachMicSession?: (sessionId: number) => void;
}

interface CompletedTurn {
  id: number;
  coachEnglish: string;
  coachSpanish: string;
  attempt: string;
  feedback: TurnFeedback;
}

interface ActiveTurn {
  number: number;
  coachEnglish: string;
  coachSpanish: string;
  hint?: TurnHint;
}

interface SessionSummary {
  strengths: string[];
  patterns: string[];
}

function collectMicSpeech(
  audio: AudioControls,
  baselineSession: number | null,
  baselineSegmentId: number,
): string {
  const transcription = audio.info("mic").current?.transcription;
  if (!transcription) return "";
  const sameSession = baselineSession !== null && transcription.session === baselineSession;
  const finals = transcription.finals
    .filter((segment) => (sameSession ? segment.id > baselineSegmentId : true))
    .map((segment) => segment.text.trim())
    .filter(Boolean);
  const partial = (transcription.partial ?? "").trim();
  return [...finals, ...(partial ? [partial] : [])].join(" ").trim();
}

function takeCodePoints(text: string, limit: number): string {
  let out = "";
  let count = 0;
  for (const ch of text) {
    if (count >= limit) break;
    out += ch;
    count++;
  }
  return out;
}

function HintPanel({
  level,
  hint,
  onDemandStep,
  onRevealMore,
  playingText,
  onTogglePlay,
  canRequestHint,
  hintGuidance,
  onHintGuidanceChange,
  onRequestHint,
  hintPending,
}: {
  level: AssistanceLevel;
  hint?: TurnHint;
  onDemandStep: 0 | 1 | 2;
  onRevealMore: () => void;
  playingText: string | null;
  onTogglePlay: (text: string) => void;
  canRequestHint: boolean;
  hintGuidance: string;
  onHintGuidanceChange: (value: string) => void;
  onRequestHint: () => void;
  hintPending: boolean;
}) {
  if (level === "independent") {
    return (
      <p className="coach-note">
        Modo <strong>Independiente</strong>: sin pistas durante este turno. Responde con tus propias
        palabras.
      </p>
    );
  }
  const showKeywords =
    !!hint &&
    (level === "keywords" || level === "full" || (level === "on_demand" && onDemandStep >= 1));
  const showFull = !!hint && (level === "full" || (level === "on_demand" && onDemandStep >= 2));
  const showRefineForm =
    canRequestHint && (showFull || (!hint && level !== "on_demand") || onDemandStep >= 1);
  return (
    <div className="coach-stack">
      {!hint && !canRequestHint && (
        <p className="coach-note">
          Inicia una práctica para ver pistas y sugerencias para cada turno.
        </p>
      )}
      {!hint && canRequestHint && level === "on_demand" && (
        <div>
          <button
            type="button"
            className="coach-muted-btn"
            disabled={hintPending}
            onClick={onRequestHint}
          >
            <HelpCircle />
            {hintPending ? "Generando ayuda…" : "Pedir ayuda"}
          </button>
        </div>
      )}
      {!hint && canRequestHint && level !== "on_demand" && (
        <p className="coach-note">
          Este turno empezó sin pistas. Pulsa <strong>Otra sugerencia</strong> para generarlas ahora.
        </p>
      )}
      {hint && level === "on_demand" && onDemandStep < 2 && (
        <div>
          <button type="button" className="coach-muted-btn" onClick={onRevealMore}>
            <HelpCircle />
            {onDemandStep === 0 ? "Pedir ayuda (ver palabras clave)" : "Ver sugerencia completa"}
          </button>
        </div>
      )}
      {showKeywords && hint && (
        <div>
          <small>Estructura: {hint.structureCue}</small>
          <div className="coach-hint-chips">
            {hint.keywords.map((word) => (
              <span key={word} className="coach-chip">
                {word}
              </span>
            ))}
          </div>
        </div>
      )}
      {showFull && hint && (
        <div className="coach-fb-block">
          <strong>Sugerencia completa</strong>
          <div className="coach-fb-natural">
            <span lang="en">{hint.fullEnglish}</span>
            <button
              type="button"
              className="coach-muted-btn"
              aria-pressed={playingText === hint.fullEnglish.trim()}
              title={
                playingText === hint.fullEnglish.trim() ? "Detener lectura" : "Escuchar sugerencia"
              }
              aria-label={
                playingText === hint.fullEnglish.trim() ? "Detener sugerencia" : "Escuchar sugerencia"
              }
              onClick={() => onTogglePlay(hint.fullEnglish)}
            >
              {playingText === hint.fullEnglish.trim() ? <Square /> : <Volume2 />}
            </button>
          </div>
          <p className="coach-subtext">{hint.fullSpanish}</p>
        </div>
      )}
      {showRefineForm && (
        <form
          className="coach-hint-refine"
          onSubmit={(event) => {
            event.preventDefault();
            onRequestHint();
          }}
        >
          <input
            type="text"
            className="coach-hint-input"
            aria-label="Matiz o idea para otra sugerencia"
            placeholder="Matiz opcional (ej.: quiero decir que usamos caché)…"
            maxLength={maxContextChars}
            disabled={hintPending}
            value={hintGuidance}
            onChange={(event) => onHintGuidanceChange(event.currentTarget.value)}
          />
          <button type="submit" className="coach-muted-btn" disabled={hintPending}>
            <RotateCcw />
            {hintPending ? "Generando…" : "Otra sugerencia"}
          </button>
        </form>
      )}
    </div>
  );
}

function FeedbackBlocks({
  feedback,
  playingText,
  onTogglePlay,
}: {
  feedback: TurnFeedback;
  playingText: string | null;
  onTogglePlay: (text: string) => void;
}) {
  const playingNatural = playingText === feedback.naturalEnglish.trim();
  return (
    <div className="coach-feedback-list">
      <div className="coach-fb-block">
        <strong>Qué funcionó bien</strong>
        <p>{feedback.workedWell}</p>
      </div>
      <div className="coach-fb-block">
        <strong>Cómo decirlo más natural</strong>
        <div className="coach-fb-natural">
          <span lang="en">{feedback.naturalEnglish}</span>
          <button
            type="button"
            className="coach-muted-btn"
            aria-pressed={playingNatural}
            title={playingNatural ? "Detener lectura" : "Escuchar frase natural"}
            aria-label={playingNatural ? "Detener frase natural" : "Escuchar frase natural"}
            onClick={() => onTogglePlay(feedback.naturalEnglish)}
          >
            {playingNatural ? <Square /> : <Volume2 />}
          </button>
        </div>
      </div>
      {feedback.adjustment && (
        <div className="coach-fb-block">
          <strong>Ajuste puntual</strong>
          <p>{feedback.adjustment}</p>
        </div>
      )}
    </div>
  );
}

export function Coach({ audio, prefs, active, configure, onCoachMicSession }: CoachProps) {
  const [scenario, setScenario] = useState<CoachScenario>("interview");
  const [level, setLevelState] = useState<AssistanceLevel>("on_demand");
  const [autoVoice, setAutoVoice] = useState(true);
  const [showTranslation, setShowTranslation] = useState(false);
  const [onDemandStep, setOnDemandStep] = useState<0 | 1 | 2>(0);
  const [draft, setDraft] = useState("");
  const [hintGuidance, setHintGuidance] = useState("");
  const [failedSpokenAttempt, setFailedSpokenAttempt] = useState<{
    text: string;
    truncated: boolean;
  } | null>(null);
  const [completed, setCompleted] = useState<CompletedTurn[]>([]);
  const [currentTurn, setCurrentTurn] = useState<ActiveTurn | null>(null);
  const [summary, setSummary] = useState<SessionSummary | null>(null);
  const [pending, setPending] = useState<"start" | "turn" | "hint" | "summary" | null>(null);
  const [pendingAttemptText, setPendingAttemptText] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [coachOwnsMic, setCoachOwnsMic] = useState(false);
  const [micStarting, setMicStarting] = useState(false);
  const [micAttempted, setMicAttempted] = useState(false);

  const tracker = useRef(createCoachTracker()).current;
  const feedRef = useRef<HTMLDivElement>(null);
  const autoVoiceRef = useRef(autoVoice);
  autoVoiceRef.current = autoVoice;
  const micBaseline = useRef<{ session: number | null; segmentId: number }>({
    session: null,
    segmentId: -1,
  });
  const {
    playingText,
    play: playVoice,
    stop: stopVoice,
    message: voiceMessage,
  } = useVoicePlayer();

  function toggleVoice(text: string) {
    if (playingText === text.trim()) stopVoice();
    else playVoice(text);
  }

  const micInfo = audio.info("mic");
  const systemInfo = audio.info("system");
  const liveSessionCapturing = systemInfo.running || (micInfo.running && !coachOwnsMic);
  const voiceMode = prefs.deepgram && !liveSessionCapturing;
  const liveTranscript = coachOwnsMic
    ? collectMicSpeech(audio, micBaseline.current.session, micBaseline.current.segmentId)
    : "";
  const micSessionId = micInfo.current?.transcription.session;
  const micError = micAttempted ? (micInfo.error ?? "") : "";
  const sessionLocked = pending !== null || currentTurn !== null || summary !== null;

  const attemptLength = countCodePoints(draft);
  const overAttempt = attemptLength > maxAttemptChars;
  const latestFeedback = completed[completed.length - 1]?.feedback;
  const scenarioInfo = coachScenarios.find((item) => item.id === scenario) ?? coachScenarios[0];

  // Auto-scroll conversation feed to the latest turn as messages grow.
  const scrollKey = `${completed.length}:${currentTurn?.number ?? 0}:${showTranslation}:${pending ?? ""}`;
  useEffect(() => {
    void scrollKey;
    const feed = feedRef.current;
    if (!feed) return;
    feed.scrollTop = feed.scrollHeight;
  }, [scrollKey]);

  // Release coach mic ownership if capture fails to start or stops unexpectedly.
  useEffect(() => {
    if (coachOwnsMic && !micStarting && !micInfo.running) {
      setCoachOwnsMic(false);
    }
  }, [coachOwnsMic, micInfo.running, micStarting]);

  // Register mic transcription sessions started by Coach so Live Session ignores them.
  useEffect(() => {
    if (coachOwnsMic && micInfo.running && micSessionId !== undefined) {
      onCoachMicSession?.(micSessionId);
    }
  }, [coachOwnsMic, micInfo.running, micSessionId, onCoachMicSession]);

  // Stop local voice, cancel in-flight requests, and release mic when leaving Coach view.
  useEffect(() => {
    if (active) return;
    stopVoice();
    cancelCoachRequest(tracker);
    setPending(null);
    setPendingAttemptText(null);
    if (coachOwnsMic) {
      setCoachOwnsMic(false);
      void audio.change("mic", false);
    }
  }, [active, audio, coachOwnsMic, stopVoice, tracker]);

  useEffect(
    () => () => {
      stopVoice();
      cancelCoachRequest(tracker);
    },
    [stopVoice, tracker],
  );

  function setLevel(next: AssistanceLevel) {
    setLevelState(next);
    setOnDemandStep(0);
  }

  function resetSession() {
    stopVoice();
    cancelCoachRequest(tracker);
    if (coachOwnsMic) {
      setCoachOwnsMic(false);
      void audio.change("mic", false);
    }
    setPending(null);
    setPendingAttemptText(null);
    setCompleted([]);
    setCurrentTurn(null);
    setSummary(null);
    setDraft("");
    setHintGuidance("");
    setFailedSpokenAttempt(null);
    setShowTranslation(false);
    setOnDemandStep(0);
    setError("");
    setMicAttempted(false);
  }

  function historyTurns(): CoachHistoryTurn[] {
    return completed.map(({ coachEnglish, attempt }) => ({
      coach: coachEnglish,
      attempt,
    }));
  }

  async function startPractice() {
    if (!prefs.openai) {
      setError("Activa OpenAI en Configuración para iniciar una práctica.");
      return;
    }
    stopVoice();
    if (coachOwnsMic) {
      setCoachOwnsMic(false);
      await audio.change("mic", false);
    }
    setError("");
    setSummary(null);
    setCompleted([]);
    setCurrentTurn(null);
    setDraft("");
    setHintGuidance("");
    setFailedSpokenAttempt(null);
    setShowTranslation(false);
    setOnDemandStep(0);
    setPending("start");
    try {
      const result = await runCoachRequest(tracker, {
        kind: "start",
        scenario,
        level,
        history: [],
      });
      if (result?.kind !== "start") return;
      setCurrentTurn({
        number: 1,
        coachEnglish: result.coachEnglish,
        coachSpanish: result.coachSpanish,
        hint: result.hint,
      });
      if (autoVoiceRef.current) playVoice(result.coachEnglish);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo iniciar la práctica.");
    } finally {
      setPending((current) => (current === "start" ? null : current));
    }
  }

  async function submitAttempt(spokenText?: string) {
    if (!currentTurn || pending) return;
    if (!prefs.openai) {
      setError("Activa OpenAI en Configuración para enviar tu intento.");
      return;
    }
    const isSpoken = spokenText !== undefined;
    const sourceText = isSpoken ? spokenText : draft;
    const attemptError = validateAttempt(sourceText);
    if (attemptError) {
      if (isSpoken && countCodePoints(sourceText) > maxAttemptChars) {
        setFailedSpokenAttempt({
          text: takeCodePoints(sourceText.trim(), maxAttemptChars),
          truncated: true,
        });
      }
      setError(attemptError);
      return;
    }
    stopVoice();
    if (coachOwnsMic) {
      setCoachOwnsMic(false);
      await audio.change("mic", false);
    }
    const attemptText = sourceText.trim();
    const priorHistory = historyTurns();
    setError("");
    setFailedSpokenAttempt(null);
    setPendingAttemptText(attemptText);
    setPending("turn");
    try {
      const result = await runCoachRequest(tracker, {
        kind: "turn",
        scenario,
        level,
        history: priorHistory,
        currentCoachTurn: currentTurn.coachEnglish,
        attempt: attemptText,
      });
      if (result?.kind !== "turn") return;
      const finished: CompletedTurn = {
        id: currentTurn.number,
        coachEnglish: currentTurn.coachEnglish,
        coachSpanish: currentTurn.coachSpanish,
        attempt: attemptText,
        feedback: result.feedback,
      };
      setCompleted((prev) => [...prev, finished]);
      setCurrentTurn({
        number: currentTurn.number + 1,
        coachEnglish: result.coachEnglish,
        coachSpanish: result.coachSpanish,
        hint: result.hint,
      });
      if (!isSpoken) setDraft("");
      setHintGuidance("");
      setShowTranslation(false);
      setOnDemandStep(0);
      if (autoVoiceRef.current) playVoice(result.coachEnglish);
    } catch (err) {
      if (isSpoken) setFailedSpokenAttempt({ text: attemptText, truncated: false });
      setError(err instanceof Error ? err.message : "No se pudo evaluar el intento.");
    } finally {
      setPendingAttemptText(null);
      setPending((current) => (current === "turn" ? null : current));
    }
  }

  async function requestAlternativeHint() {
    if (!currentTurn || pending || coachOwnsMic || !prefs.openai) return;
    const guidanceError = validatePracticeContext(hintGuidance);
    if (guidanceError) {
      setError(guidanceError);
      return;
    }
    setError("");
    setPending("hint");
    try {
      const result = await runCoachRequest(tracker, {
        kind: "hint",
        scenario,
        level,
        history: historyTurns(),
        currentCoachTurn: currentTurn.coachEnglish,
        hintRequest: hintGuidance,
      });
      if (result?.kind !== "hint") return;
      setCurrentTurn((prev) => (prev ? { ...prev, hint: result.hint } : prev));
      setOnDemandStep(2);
      setHintGuidance("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo generar otra sugerencia.");
    } finally {
      setPending((current) => (current === "hint" ? null : current));
    }
  }

  async function requestSummary() {
    if (completed.length === 0 || pending) return;
    stopVoice();
    if (coachOwnsMic) {
      setCoachOwnsMic(false);
      await audio.change("mic", false);
    }
    setError("");
    setFailedSpokenAttempt(null);
    setPending("summary");
    try {
      const result = await runCoachRequest(tracker, {
        kind: "summary",
        scenario,
        level,
        history: historyTurns(),
      });
      if (result?.kind !== "summary") return;
      setSummary({ strengths: result.strengths, patterns: result.patterns });
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo generar el resumen.");
    } finally {
      setPending((current) => (current === "summary" ? null : current));
    }
  }

  async function toggleVoiceAttempt() {
    if (coachOwnsMic) {
      const captured = collectMicSpeech(
        audio,
        micBaseline.current.session,
        micBaseline.current.segmentId,
      );
      setCoachOwnsMic(false);
      await audio.change("mic", false);
      if (!captured) {
        setError("No se detectó voz en tu intento. Habla en inglés y vuelve a detener.");
        return;
      }
      await submitAttempt(captured);
      return;
    }
    if (liveSessionCapturing || !prefs.deepgram || !micInfo.canStart) return;
    stopVoice();
    const currentStt = micInfo.current?.transcription;
    const maxId =
      currentStt && currentStt.finals.length > 0
        ? currentStt.finals[currentStt.finals.length - 1].id
        : -1;
    micBaseline.current = {
      session: currentStt?.session ?? null,
      segmentId: maxId,
    };
    setError("");
    setFailedSpokenAttempt(null);
    setMicAttempted(true);
    setMicStarting(true);
    setCoachOwnsMic(true);
    try {
      await audio.change("mic", true, true, false, "en");
      const nextSession = audio.info("mic").current?.transcription.session;
      if (audio.info("mic").running && nextSession !== undefined) {
        onCoachMicSession?.(nextSession);
      }
    } finally {
      setMicStarting(false);
    }
  }

  async function discardVoiceAttempt() {
    if (!coachOwnsMic) return;
    setCoachOwnsMic(false);
    setError("");
    setFailedSpokenAttempt(null);
    await audio.change("mic", false);
  }

  function cancelActive() {
    cancelCoachRequest(tracker);
    setPending(null);
    setPendingAttemptText(null);
  }

  const canRecordVoice =
    voiceMode && (coachOwnsMic || micInfo.canStart) && !pending && currentTurn !== null;

  return (
    <section className="coach-view" aria-label="English Coach">
      <div className="coach-card coach-header">
        <div className="coach-pill-row">
          <span className="coach-badge">
            <Sparkles /> English Coach
          </span>
          {coachScenarios.map((item) => (
            <button
              key={item.id}
              type="button"
              className="coach-pill"
              aria-pressed={scenario === item.id}
              disabled={sessionLocked}
              title={
                sessionLocked ? "Pulsa Nueva práctica para cambiar de escenario" : undefined
              }
              onClick={() => setScenario(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="coach-pill-row">
          <button
            type="button"
            className="coach-muted-btn"
            aria-pressed={autoVoice}
            onClick={() => {
              if (autoVoice) stopVoice();
              setAutoVoice(!autoVoice);
            }}
          >
            {autoVoice ? <Volume2 /> : <VolumeX />}
            {autoVoice ? "Auto-voz" : "Silenciado"}
          </button>
          {(currentTurn || summary) && (
            <button
              type="button"
              className="coach-muted-btn"
              disabled={pending !== null}
              onClick={resetSession}
            >
              <RotateCcw /> Nueva práctica
            </button>
          )}
          <button
            type="button"
            className="outline"
            disabled={completed.length === 0 || pending !== null || summary !== null}
            onClick={() => void requestSummary()}
          >
            <Flag /> Terminar y ver resumen
          </button>
        </div>
      </div>

      {!prefs.openai && (
        <div className="coach-card coach-notice" role="status">
          <p>
            Necesitas activar OpenAI y guardar una clave para practicar con English Coach. Los
            turnos se envían a <code>api.openai.com</code> (<code>gpt-5.4-mini</code>,{" "}
            <code>store: false</code>) y nunca se guardan en disco.
          </p>
          <button type="button" className="outline" onClick={configure}>
            <Gear /> Abrir Configuración
          </button>
        </div>
      )}

      {liveSessionCapturing && (
        <div className="coach-card coach-notice" role="status">
          <p>
            <strong>Live Session</strong> está capturando audio. Detén la captura antes de usar el
            micrófono en Coach (puedes seguir practicando por texto).
          </p>
        </div>
      )}

      {!prefs.deepgram && prefs.openai && (
        <div className="coach-card coach-notice" role="status">
          <p>
            Deepgram no está activado: el micrófono está deshabilitado, pero puedes practicar
            escribiendo tus intentos en inglés.
          </p>
        </div>
      )}

      {(error || micError) && (
        <div className="coach-card coach-error" role="alert">
          <span>{error || micError}</span>
          <div className="coach-pill-row">
            {failedSpokenAttempt && !pending && (
              <button
                type="button"
                className="outline"
                onClick={() => void submitAttempt(failedSpokenAttempt.text)}
              >
                {failedSpokenAttempt.truncated
                  ? `Enviar primeros ${maxAttemptChars} caracteres`
                  : "Reintentar envío"}
              </button>
            )}
            <button
              type="button"
              className="coach-muted-btn"
              aria-label="Cerrar error"
              onClick={() => {
                setError("");
                setFailedSpokenAttempt(null);
                setMicAttempted(false);
              }}
            >
              <X />
            </button>
          </div>
        </div>
      )}

      {voiceMessage && (
        <p className="coach-note" role="status">
          {voiceMessage}
        </p>
      )}

      {summary ? (
        <section className="coach-card coach-summary" aria-label="Resumen de práctica">
          <div className="coach-summary-head">
            <div>
              <h2>Resumen de práctica (solo en memoria)</h2>
              <small>
                Basado únicamente en el texto de tus {completed.length} intentos. Sin puntajes de
                pronunciación ni nivel CEFR.
              </small>
            </div>
            <button type="button" className="primary" onClick={resetSession}>
              <RotateCcw /> Nueva práctica
            </button>
          </div>
          <div className="coach-fb-block">
            <strong>Fortalezas observadas</strong>
            <ul className="coach-bullets">
              {summary.strengths.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
          <div className="coach-fb-block">
            <strong>Patrones para reforzar</strong>
            <ul className="coach-bullets">
              {summary.patterns.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        </section>
      ) : (
        <div className="coach-grid">
          <div className="coach-dialog-col">
            <div ref={feedRef} className="coach-card coach-feed">
              {!currentTurn && pending !== "start" && (
                <div className="coach-empty">
                  <h2>{scenarioInfo.label}</h2>
                  <p>
                    Practicarás con un <strong>{scenarioInfo.role}</strong>. Al iniciar, se envía el
                    escenario seleccionado a OpenAI (<code>gpt-5.4-mini</code>,{" "}
                    <code>store: false</code>). Nada se guarda en disco.
                  </p>
                  <button
                    type="button"
                    className="primary"
                    disabled={!prefs.openai}
                    onClick={() => void startPractice()}
                  >
                    <Sparkles /> Iniciar práctica
                  </button>
                </div>
              )}

              {pending === "start" && !currentTurn && (
                <div className="coach-empty">
                  <p>Preparando el primer turno del Coach…</p>
                  <button type="button" className="outline" onClick={cancelActive}>
                    Cancelar
                  </button>
                </div>
              )}

              {completed.map((turn) => (
                <div key={turn.id} className="coach-turn-pair">
                  <div className="coach-bubble coach">
                    <small>Coach · Turno {turn.id}</small>
                    <p lang="en">{turn.coachEnglish}</p>
                  </div>
                  <div className="coach-bubble user">
                    <small>Tu intento</small>
                    <p lang="en">{turn.attempt}</p>
                  </div>
                </div>
              ))}

              {currentTurn && (
                <div className="coach-bubble coach current">
                  <div className="coach-bubble-head">
                    <small>
                      {scenarioInfo.role} · Turno {currentTurn.number}
                    </small>
                    <div className="coach-pill-row">
                      <button
                        type="button"
                        className="coach-muted-btn"
                        aria-pressed={playingText === currentTurn.coachEnglish.trim()}
                        onClick={() => toggleVoice(currentTurn.coachEnglish)}
                      >
                        {playingText === currentTurn.coachEnglish.trim() ? (
                          <>
                            <Square /> Detener
                          </>
                        ) : (
                          <>
                            <Volume2 /> Repetir
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        className="coach-muted-btn"
                        aria-expanded={showTranslation}
                        onClick={() => setShowTranslation((value) => !value)}
                      >
                        <Languages /> {showTranslation ? "Ocultar traducción" : "Ver traducción"}
                      </button>
                    </div>
                  </div>
                  <p className="coach-current-text" lang="en">
                    {currentTurn.coachEnglish}
                  </p>
                  {showTranslation && (
                    <div className="coach-translation">{currentTurn.coachSpanish}</div>
                  )}
                </div>
              )}

              {pending === "turn" && (
                <div className="coach-bubble user">
                  <small>Tu intento · evaluando…</small>
                  {pendingAttemptText && <p lang="en">{pendingAttemptText}</p>}
                </div>
              )}
            </div>

            {voiceMode ? (
              <div className="coach-card coach-composer">
                {coachOwnsMic && (
                  <p className="coach-live-preview" role="status">
                    Escuchando (inglés): {liveTranscript || "habla cuando estés listo…"}
                  </p>
                )}
                <div className="coach-composer-actions">
                  <div className="coach-pill-row">
                    <button
                      type="button"
                      className={`coach-mic-btn ${coachOwnsMic ? "recording" : ""}`}
                      disabled={!canRecordVoice}
                      onClick={() => void toggleVoiceAttempt()}
                    >
                      {coachOwnsMic ? <Square /> : <Mic />}
                      {coachOwnsMic ? "Detener y enviar" : "Hablar intento"}
                    </button>
                    {coachOwnsMic && (
                      <button
                        type="button"
                        className="outline"
                        onClick={() => void discardVoiceAttempt()}
                      >
                        <RotateCcw /> Descartar y reintentar
                      </button>
                    )}
                  </div>
                  <div className="coach-pill-row">
                    {pending ? (
                      <button type="button" className="outline" onClick={cancelActive}>
                        Cancelar
                      </button>
                    ) : (
                      <small>
                        {coachOwnsMic
                          ? "Al detener se envía automáticamente para evaluar tu fluidez oral."
                          : "Habla en inglés; al detener se enviará automáticamente."}
                      </small>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <form
                className="coach-card coach-composer"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submitAttempt();
                }}
              >
                <textarea
                  aria-label="Tu intento en inglés"
                  aria-invalid={overAttempt || undefined}
                  className="coach-textarea"
                  rows={2}
                  disabled={!currentTurn || pending !== null}
                  placeholder={
                    currentTurn
                      ? "Escribe tu intento en inglés… (Enter envía, Shift+Enter salto de línea)"
                      : "Inicia una práctica para responder al Coach."
                  }
                  value={draft}
                  onChange={(event) => setDraft(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void submitAttempt();
                    }
                  }}
                />
                <div className="coach-composer-actions">
                  <small className={overAttempt ? "coach-over" : undefined}>
                    {attemptLength} / {maxAttemptChars}
                  </small>
                  {pending ? (
                    <button type="button" className="outline" onClick={cancelActive}>
                      Cancelar
                    </button>
                  ) : (
                    <button
                      type="submit"
                      className="primary"
                      disabled={!currentTurn || !draft.trim() || overAttempt || !prefs.openai}
                    >
                      <Send /> Enviar intento
                    </button>
                  )}
                </div>
              </form>
            )}
          </div>

          <aside className="coach-rail-col" aria-label="Asistencia y feedback">
            <div className="coach-rail-scroll">
              <section className="coach-card">
                <h3>Nivel de asistencia</h3>
                <div className="coach-pill-row coach-level-row">
                  {assistanceLevels.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="coach-pill"
                      title={item.description}
                      aria-pressed={level === item.id}
                      onClick={() => setLevel(item.id)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <HintPanel
                  level={level}
                  hint={currentTurn?.hint}
                  onDemandStep={onDemandStep}
                  onRevealMore={() => setOnDemandStep((step) => (step === 0 ? 1 : 2))}
                  playingText={playingText}
                  onTogglePlay={toggleVoice}
                  canRequestHint={
                    currentTurn !== null &&
                    prefs.openai &&
                    !coachOwnsMic &&
                    (pending === null || pending === "hint")
                  }
                  hintGuidance={hintGuidance}
                  onHintGuidanceChange={setHintGuidance}
                  onRequestHint={() => void requestAlternativeHint()}
                  hintPending={pending === "hint"}
                />
              </section>

              <section className="coach-card">
                <h3>Feedback del último turno</h3>
                {latestFeedback ? (
                  <FeedbackBlocks
                    feedback={latestFeedback}
                    playingText={playingText}
                    onTogglePlay={toggleVoice}
                  />
                ) : (
                  <p className="coach-note">
                    Envía tu primer intento para recibir feedback breve en español y una versión más
                    natural en inglés (sin puntajes de fluidez ni pronunciación).
                  </p>
                )}
              </section>
            </div>
          </aside>
        </div>
      )}
    </section>
  );
}
