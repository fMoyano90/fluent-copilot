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

function HintPanel({
  level,
  hint,
  onDemandStep,
  onRevealMore,
  onPlay,
}: {
  level: AssistanceLevel;
  hint?: TurnHint;
  onDemandStep: 0 | 1 | 2;
  onRevealMore: () => void;
  onPlay: (text: string) => void;
}) {
  if (level === "independent") {
    return (
      <p className="coach-note">
        Modo <strong>Independiente</strong>: sin pistas durante este turno. Responde con tus propias
        palabras.
      </p>
    );
  }
  if (!hint) {
    return (
      <p className="coach-note">
        Las pistas aparecerán a partir del siguiente turno del Coach con este nivel.
      </p>
    );
  }
  const showKeywords =
    level === "keywords" || level === "full" || (level === "on_demand" && onDemandStep >= 1);
  const showFull = level === "full" || (level === "on_demand" && onDemandStep >= 2);
  return (
    <div className="coach-stack">
      {level === "on_demand" && onDemandStep < 2 && (
        <div>
          <button type="button" className="coach-muted-btn" onClick={onRevealMore}>
            <HelpCircle />
            {onDemandStep === 0 ? "Pedir ayuda (ver palabras clave)" : "Ver sugerencia completa"}
          </button>
        </div>
      )}
      {showKeywords && (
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
      {showFull && (
        <div className="coach-fb-block">
          <strong>Sugerencia completa</strong>
          <div className="coach-fb-natural">
            <span lang="en">{hint.fullEnglish}</span>
            <button
              type="button"
              className="coach-muted-btn"
              title="Escuchar sugerencia"
              aria-label="Escuchar sugerencia"
              onClick={() => onPlay(hint.fullEnglish)}
            >
              <Volume2 />
            </button>
          </div>
          <p className="coach-subtext">{hint.fullSpanish}</p>
        </div>
      )}
    </div>
  );
}

function FeedbackBlocks({
  feedback,
  onPlay,
}: {
  feedback: TurnFeedback;
  onPlay: (text: string) => void;
}) {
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
            title="Escuchar frase natural"
            aria-label="Escuchar frase natural"
            onClick={() => onPlay(feedback.naturalEnglish)}
          >
            <Volume2 />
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
  const [scenarioContext, setScenarioContext] = useState("");
  const [includeProfile, setIncludeProfile] = useState(false);
  const [level, setLevelState] = useState<AssistanceLevel>("on_demand");
  const [autoVoice, setAutoVoice] = useState(true);
  const [showTranslation, setShowTranslation] = useState(false);
  const [onDemandStep, setOnDemandStep] = useState<0 | 1 | 2>(0);
  const [draft, setDraft] = useState("");
  const [completed, setCompleted] = useState<CompletedTurn[]>([]);
  const [currentTurn, setCurrentTurn] = useState<ActiveTurn | null>(null);
  const [summary, setSummary] = useState<SessionSummary | null>(null);
  const [pending, setPending] = useState<"start" | "turn" | "summary" | null>(null);
  const [error, setError] = useState("");
  const [coachOwnsMic, setCoachOwnsMic] = useState(false);
  const [micStarting, setMicStarting] = useState(false);
  const [micAttempted, setMicAttempted] = useState(false);

  const tracker = useRef(createCoachTracker()).current;
  const micBaseline = useRef<{ session: number | null; segmentId: number }>({
    session: null,
    segmentId: -1,
  });
  const { play: playVoice, stop: stopVoice, message: voiceMessage } = useVoicePlayer();

  const micInfo = audio.info("mic");
  const systemInfo = audio.info("system");
  const liveSessionCapturing = systemInfo.running || (micInfo.running && !coachOwnsMic);
  const liveTranscript = coachOwnsMic
    ? collectMicSpeech(audio, micBaseline.current.session, micBaseline.current.segmentId)
    : "";
  const micSessionId = micInfo.current?.transcription.session;
  const micError = micAttempted ? (micInfo.error ?? "") : "";
  const sessionLocked = pending !== null || currentTurn !== null || summary !== null;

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

  const attemptLength = countCodePoints(draft);
  const contextLength = countCodePoints(scenarioContext);
  const overAttempt = attemptLength > maxAttemptChars;
  const overContext = contextLength > maxContextChars;
  const latestFeedback = completed[completed.length - 1]?.feedback;
  const scenarioInfo = coachScenarios.find((item) => item.id === scenario) ?? coachScenarios[0];

  // Stop local voice, cancel in-flight requests, and release mic when leaving Coach view.
  useEffect(() => {
    if (active) return;
    stopVoice();
    cancelCoachRequest(tracker);
    setPending(null);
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
    setCompleted([]);
    setCurrentTurn(null);
    setSummary(null);
    setDraft("");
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
    const contextError = validatePracticeContext(scenarioContext);
    if (contextError) {
      setError(contextError);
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
    setShowTranslation(false);
    setOnDemandStep(0);
    setPending("start");
    try {
      const result = await runCoachRequest(tracker, {
        kind: "start",
        scenario,
        level,
        scenarioContext,
        includeProfile,
        history: [],
      });
      if (result?.kind !== "start") return;
      setCurrentTurn({
        number: 1,
        coachEnglish: result.coachEnglish,
        coachSpanish: result.coachSpanish,
        hint: result.hint,
      });
      if (autoVoice) playVoice(result.coachEnglish);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo iniciar la práctica.");
    } finally {
      setPending((current) => (current === "start" ? null : current));
    }
  }

  async function submitAttempt() {
    if (!currentTurn || pending) return;
    if (!prefs.openai) {
      setError("Activa OpenAI en Configuración para enviar tu intento.");
      return;
    }
    const attemptError = validateAttempt(draft);
    if (attemptError) {
      setError(attemptError);
      return;
    }
    const contextError = validatePracticeContext(scenarioContext);
    if (contextError) {
      setError(contextError);
      return;
    }
    stopVoice();
    if (coachOwnsMic) {
      setCoachOwnsMic(false);
      await audio.change("mic", false);
    }
    const attemptText = draft.trim();
    const priorHistory = historyTurns();
    setError("");
    setPending("turn");
    try {
      const result = await runCoachRequest(tracker, {
        kind: "turn",
        scenario,
        level,
        scenarioContext,
        includeProfile,
        history: priorHistory,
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
      setDraft("");
      setShowTranslation(false);
      setOnDemandStep(0);
      if (autoVoice) playVoice(result.coachEnglish);
    } catch (err) {
      // Preserve draft on failure so the user can retry without losing their attempt.
      setError(err instanceof Error ? err.message : "No se pudo evaluar el intento.");
    } finally {
      setPending((current) => (current === "turn" ? null : current));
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
    setPending("summary");
    try {
      const result = await runCoachRequest(tracker, {
        kind: "summary",
        scenario,
        level,
        scenarioContext,
        includeProfile,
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
      if (captured) {
        setDraft((prev) => (prev.trim() ? `${prev.trim()} ${captured}` : captured));
      }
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

  function cancelActive() {
    cancelCoachRequest(tracker);
    setPending(null);
  }

  const canRecordVoice =
    prefs.deepgram && !liveSessionCapturing && (coachOwnsMic || micInfo.canStart) && !pending;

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

      <details className="coach-card coach-setup-details">
        <summary className="coach-setup-summary">
          <span>Contexto temporal y perfil (opcional)</span>
          {scenarioContext.trim() && (
            <span className="coach-badge">Contexto activo ({contextLength})</span>
          )}
          {includeProfile && <span className="coach-badge">Perfil incluido</span>}
        </summary>
        <div className="coach-setup-body">
          <textarea
            aria-label="Contexto de práctica"
            aria-invalid={overContext || undefined}
            className="coach-textarea"
            rows={2}
            placeholder="Ej.: Entrevista backend en Rust enfocada en latencia y trade-offs…"
            value={scenarioContext}
            onChange={(event) => setScenarioContext(event.currentTarget.value)}
          />
          <div className="coach-setup-meta">
            <label className="coach-check">
              <input
                type="checkbox"
                checked={includeProfile}
                onChange={(event) => setIncludeProfile(event.currentTarget.checked)}
              />
              Incluir mi perfil Markdown (opt-in)
            </label>
            <small className={overContext ? "coach-over" : undefined}>
              {contextLength} / {maxContextChars}
            </small>
          </div>
        </div>
      </details>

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
          <button
            type="button"
            className="coach-muted-btn"
            aria-label="Cerrar error"
            onClick={() => {
              setError("");
              setMicAttempted(false);
            }}
          >
            <X />
          </button>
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
            <div className="coach-card coach-feed">
              {!currentTurn && pending !== "start" && (
                <div className="coach-empty">
                  <h2>{scenarioInfo.label}</h2>
                  <p>
                    Practicarás con un <strong>{scenarioInfo.role}</strong>. Al iniciar, se envía el
                    escenario seleccionado (y contexto/perfil solo si los activas) a OpenAI (
                    <code>gpt-5.4-mini</code>, <code>store: false</code>). Nada se guarda en disco.
                  </p>
                  <button
                    type="button"
                    className="primary"
                    disabled={!prefs.openai || overContext}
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
                        onClick={() => playVoice(currentTurn.coachEnglish)}
                      >
                        <Volume2 /> Repetir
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
            </div>

            <form
              className="coach-card coach-composer"
              onSubmit={(event) => {
                event.preventDefault();
                void submitAttempt();
              }}
            >
              {coachOwnsMic && (
                <p className="coach-live-preview" role="status">
                  Escuchando (inglés): {liveTranscript || "habla cuando estés listo…"}
                </p>
              )}
              <textarea
                aria-label="Tu intento en inglés"
                aria-invalid={overAttempt || undefined}
                className="coach-textarea"
                rows={2}
                disabled={!currentTurn || pending !== null}
                placeholder={
                  currentTurn
                    ? "Dicta con el micrófono para revisar aquí, o escribe tu intento en inglés… (Enter envía, Shift+Enter salto de línea)"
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
                <button
                  type="button"
                  className={`coach-mic-btn ${coachOwnsMic ? "recording" : ""}`}
                  disabled={!currentTurn || !canRecordVoice}
                  title={
                    liveSessionCapturing
                      ? "Detén Live Session antes de usar el micrófono en Coach"
                      : !prefs.deepgram
                        ? "Activa Deepgram en Configuración para dictar por voz"
                        : undefined
                  }
                  onClick={() => void toggleVoiceAttempt()}
                >
                  {coachOwnsMic ? <Square /> : <Mic />}
                  {coachOwnsMic ? "Detener y revisar" : "Hablar intento"}
                </button>
                <div className="coach-pill-row">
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
              </div>
            </form>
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
                  onPlay={playVoice}
                />
              </section>

              <section className="coach-card">
                <h3>Feedback del último turno</h3>
                {latestFeedback ? (
                  <FeedbackBlocks feedback={latestFeedback} onPlay={playVoice} />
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
