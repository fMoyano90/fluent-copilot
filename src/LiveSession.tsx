import {
  ArrowUp,
  Bookmark,
  Brain,
  Check,
  ChevronDown,
  Copy,
  Info,
  Layers,
  MessageSquareText,
  Mic,
  PanelRight,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Target,
  Volume2,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type AssistanceAction,
  type AssistanceResult,
  actionUsesField,
  assistanceDisclosure,
  autoSuggestDebounceMs,
  autoSuggestDisclosure,
  cancelAssistance,
  createAssistanceTracker,
  emptyAssistanceTimings,
  includeMicDisclosure,
  maxSessionContext,
  memoryDisclosure,
  recordAssistanceAttempt,
  recordAssistanceSuccess,
  requestAssistance,
  finalizedQuestion,
  type AssistanceTimingKey,
  type AssistanceTimings,
  type AssistanceUsage,
} from "./assistance";
import { isRemoteTranscription } from "./audio";
import {
  conversation,
  type Line,
  maxRecentCharacters,
  maxRecentTurns,
  type RecentConversation,
  recentTurns,
  target,
} from "./session";
import { SessionControls, type SessionProps } from "./SessionControls";
import { useSpeech } from "./useSpeech";

const clock = new Intl.DateTimeFormat("es-CL", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function AssistanceInfo({ id, label, text }: { id: string; label: string; text: string }) {
  const [open, setOpen] = useState<"preview" | "pinned">();
  useEffect(() => {
    if (!open) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(undefined);
    }
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [open]);
  return (
    <button
      className="assistance-info"
      type="button"
      aria-label={label}
      aria-describedby={id}
      aria-expanded={!!open}
      onMouseEnter={() => setOpen((state) => state ?? "preview")}
      onMouseLeave={() => setOpen((state) => (state === "preview" ? undefined : state))}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible")) setOpen("preview");
      }}
      onBlur={() => setOpen(undefined)}
      onClick={(event) => {
        event.currentTarget.focus();
        setOpen(open === "pinned" ? undefined : "pinned");
      }}
    >
      <Info />
      <span id={id} className="assistance-disclosure" role="tooltip" hidden={!open}>
        {text}
      </span>
    </button>
  );
}

function ReplyActions({ result }: { result: AssistanceResult }) {
  const { message, notify, playing, listen } = useSpeech(result.english);
  return (
    <>
      <button
        type="button"
        title="Copiar"
        aria-label="Copiar"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(result.english);
            notify("Copiado");
          } catch {
            notify("No se pudo copiar. Selecciona el texto y pulsa ⌘C.");
          }
        }}
      >
        {message === "Copiado" ? <Check /> : <Copy />}
      </button>
      <button
        type="button"
        title={playing ? "Detener" : "Escuchar"}
        aria-label={playing ? "Detener" : "Escuchar"}
        onClick={listen}
      >
        {playing ? <Square /> : <Volume2 />}
      </button>
      <small className="reply-status" role="status">
        {message}
      </small>
    </>
  );
}

type AutoPhase = "armed" | "waiting" | "generating";
interface AutoState {
  on: boolean;
  phase: AutoPhase;
  latencyMs: number | null;
}
const AUTO_OFF: AutoState = { on: false, phase: "armed", latencyMs: null };

// Connection-scoped participant aliases are applied to the same lines shown in the UI.
function correctLine(aliases: Record<string, number>, line: Line): Line {
  if (line.speaker === undefined) return line;
  return { ...line, speaker: aliases[`${line.speakerScope}:${line.speaker}`] ?? line.speaker };
}

interface ConversationConsent {
  session: number | undefined;
  reconnects: number | undefined;
  after: number;
}

type LiveProps = SessionProps & { settings: boolean };

export function LiveSession(props: LiveProps) {
  return <Conversation key={props.audio.sessionKey} {...props} />;
}

function Conversation({ settings, ...props }: LiveProps) {
  const { audio, prefs } = props;
  const lines = useMemo(() => conversation(audio.status), [audio.status]);
  const [current, ...history] = lines;
  const [marks, mark] = useState<string[]>([]);
  const [markedOnly, filter] = useState(false);
  const [compact, setCompact] = useState(() => matchMedia("(max-width: 820px)").matches);
  const [suggestionsOpen, setSuggestionsOpen] = useState(!compact);
  const [reading, setReading] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ item: Element; top: number } | null>(null);

  useEffect(() => {
    const narrow = matchMedia("(max-width: 820px)");
    const resize = () => {
      setCompact(narrow.matches);
      setSuggestionsOpen(!narrow.matches);
    };
    narrow.addEventListener("change", resize);
    return () => narrow.removeEventListener("change", resize);
  }, []);

  function followLive() {
    anchor.current = null;
    setReading(false);
    if (list.current) list.current.scrollTop = 0;
  }

  function rememberPosition() {
    const pane = list.current;
    if (!pane) return;
    if (pane.scrollTop <= 1) {
      anchor.current = null;
      setReading(false);
      return;
    }
    setReading(true);
    anchor.current = null;
    const edge = pane.getBoundingClientRect().top;
    for (let item = pane.firstElementChild; item; item = item.nextElementSibling) {
      const rect = item.getBoundingClientRect();
      if (rect.bottom > edge) {
        anchor.current = { item, top: rect.top - edge };
        return;
      }
    }
  }

  // Keep the line being read in place when speech or a late translation arrives above it.
  useLayoutEffect(() => {
    const saved = anchor.current;
    const pane = list.current;
    if (!saved || !pane?.clientHeight) return;
    if (!pane.contains(saved.item)) {
      rememberPosition();
      return;
    }
    const shift =
      saved.item.getBoundingClientRect().top - pane.getBoundingClientRect().top - saved.top;
    if (Math.abs(shift) >= 1) pane.scrollTop += shift;
  });
  const [aliases, setAliases] = useState<Record<string, number>>({});
  const [editing, setEditing] = useState<Line>();
  const resetDialog = useRef<HTMLDialogElement>(null);
  const speakerDialog = useRef<HTMLDialogElement>(null);
  const [resetError, setResetError] = useState(false);
  function corrected(line: Line) {
    return correctLine(aliases, line);
  }
  // One corrected, echo-filtered history feeds both manual and automatic replies.
  const correctedLines = useMemo(
    () => lines.map((line) => correctLine(aliases, line)),
    [lines, aliases],
  );
  const speakers = Array.from(
    new Set(
      lines
        .filter((line) => line.speakerScope === editing?.speakerScope)
        .flatMap((line) => (line.speaker === undefined ? [] : [line.speaker])),
    ),
  ).sort((a, b) => a - b);
  const [question, setQuestion] = useState("");
  const [questionKey, setQuestionKey] = useState<string | undefined>(undefined);
  const [sessionContext, setSessionContext] = useState("");
  const sessionLength = [...sessionContext].length;
  const overSessionContext = sessionLength > maxSessionContext;
  const sessionActive = sessionContext.trim() !== "";
  const [idea, type] = useState("");
  const [mode, setMode] = useState<"idea" | "draft">("idea");
  const [pending, wait] = useState<AssistanceAction>();
  const [result, show] = useState<AssistanceResult>();
  const [error, fail] = useState("");
  const suggestions = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if ((result || error) && suggestions.current) suggestions.current.scrollTop = 0;
  }, [result, error]);
  const tracker = useRef(createAssistanceTracker()).current;
  const [assistanceTimings, setAssistanceTimings] =
    useState<AssistanceTimings>(emptyAssistanceTimings);
  const observeAssistance = useCallback(
    (key: AssistanceTimingKey) => ({
      onRequest: () =>
        setAssistanceTimings((current) => recordAssistanceAttempt(current, key)),
      onSuccess: (elapsedMs: number, usage?: AssistanceUsage) =>
        setAssistanceTimings((current) =>
          recordAssistanceSuccess(current, key, elapsedMs, usage),
        ),
    }),
    [],
  );
  // FC-041 optional auto suggestions: opt-in, default off, no persistence, manual priority.
  // Observe ONLY the original system finals (not the mixed transcript), keyed by the system
  // transcription session id and the latest final id of that session.
  const systemTranscript = audio.status?.[1]?.transcription;
  const systemSession = systemTranscript?.session;
  const systemReconnects = systemTranscript?.reconnects;
  const systemFinals = systemTranscript?.finals;
  const lastSystemFinal = systemFinals?.[systemFinals.length - 1];
  const lastFinalId = lastSystemFinal?.id;
  const lastFinalQuestion = finalizedQuestion(lastSystemFinal);
  const [auto, setAuto] = useState<AutoState>(AUTO_OFF);
  const autoRef = useRef<AutoState>(AUTO_OFF);
  const autoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoSession = useRef<number | null>(null);
  const autoMaxId = useRef<number>(-1);
  // FC-043 temporary conversation memory: consent and baseline expire together per source.
  const [memoryConsent, setMemoryConsent] = useState<ConversationConsent>();
  const [micConsent, setMicConsent] = useState<ConversationConsent>();
  const micTranscript = audio.status?.[0]?.transcription;
  const micSession = micTranscript?.session;
  const micReconnects = micTranscript?.reconnects;
  const micFinals = micTranscript?.finals;
  const lastMicFinal = micFinals?.[micFinals.length - 1];
  const micListening = micTranscript?.phase === "listening" && !audio.info("mic").stopping;
  const systemListening = systemTranscript?.phase === "listening";
  const systemStopping = audio.info("system").stopping;
  const memoryAllowed =
    systemListening &&
    prefs.openai &&
    !audio.unavailable &&
    !systemStopping &&
    !audio.resetting;
  const activeMemory =
    memoryConsent &&
    memoryAllowed &&
    memoryConsent.session === systemSession &&
    memoryConsent.reconnects === systemReconnects
      ? memoryConsent
      : undefined;
  const activeMicConsent =
    activeMemory &&
    micConsent &&
    micListening &&
    micConsent.session === micSession &&
    micConsent.reconnects === micReconnects
      ? micConsent
      : undefined;
  const memory = activeMemory !== undefined;
  const includeMic = activeMicConsent !== undefined;
  const requestKind = useRef<"manual" | "auto" | null>(null);
  const fireState = useRef({
    openai: prefs.openai,
    useProfile: prefs.useProfile,
    sessionContext,
  });
  useEffect(() => {
    fireState.current = {
      openai: prefs.openai,
      useProfile: prefs.useProfile,
      sessionContext,
    };
  });
  const updateAuto = useCallback((next: AutoState) => {
    autoRef.current = next;
    setAuto(next);
  }, []);
  // A newer system final supersedes only pending automatic work.
  const clearPendingAuto = useCallback(() => {
    if (autoTimer.current) {
      clearTimeout(autoTimer.current);
      autoTimer.current = null;
    }
    if (requestKind.current === "auto") {
      requestKind.current = null;
      void cancelAssistance(tracker);
    }
    if (autoRef.current.on) updateAuto({ on: true, phase: "armed", latencyMs: null });
  }, [tracker, updateAuto]);
  // Privacy change: drop manual and automatic pending replies (timer or in-flight) without replay.
  const stopPendingReplyWork = useCallback(() => {
    const activeAction = tracker.active?.action;
    const replyPending =
      autoTimer.current !== null ||
      requestKind.current === "auto" ||
      (requestKind.current === "manual" && activeAction === "reply");
    if (!replyPending) return;
    if (autoTimer.current) {
      clearTimeout(autoTimer.current);
      autoTimer.current = null;
    }
    requestKind.current = null;
    void cancelAssistance(tracker);
    wait(undefined);
    if (autoRef.current.on) updateAuto({ on: true, phase: "armed", latencyMs: null });
  }, [tracker, updateAuto]);
  const turnOffAuto = useCallback(() => {
    updateAuto(AUTO_OFF);
    clearPendingAuto();
  }, [updateAuto, clearPendingAuto]);
  const clearMicConsent = useCallback(() => {
    setMicConsent(undefined);
    stopPendingReplyWork();
  }, [stopPendingReplyWork]);
  const clearMemoryConsent = useCallback(() => {
    setMemoryConsent(undefined);
    setMicConsent(undefined);
    stopPendingReplyWork();
  }, [stopPendingReplyWork]);
  function enableAuto() {
    // Never backfill: only finals after the current system final are observed.
    autoSession.current = systemSession ?? null;
    autoMaxId.current = lastFinalId ?? -1;
    updateAuto({ on: true, phase: "armed", latencyMs: null });
  }
  function toggleMemory(checked: boolean) {
    if (!checked) {
      clearMemoryConsent();
      return;
    }
    if (!memoryAllowed) return;
    stopPendingReplyWork();
    setMemoryConsent({
      session: systemSession,
      reconnects: systemReconnects,
      after: lastFinalId ?? -1,
    });
    setMicConsent(undefined);
  }
  function toggleIncludeMic(checked: boolean) {
    if (checked && (!memory || !micListening)) return;
    stopPendingReplyWork();
    setMicConsent(
      checked
        ? { session: micSession, reconnects: micReconnects, after: lastMicFinal?.id ?? -1 }
        : undefined,
    );
  }
  function resetMemory() {
    if (!activeMemory) return;
    stopPendingReplyWork();
    setMemoryConsent({ ...activeMemory, after: lastFinalId ?? -1 });
    setMicConsent(
      activeMicConsent ? { ...activeMicConsent, after: lastMicFinal?.id ?? -1 } : undefined,
    );
  }
  const buildRecent = useCallback(
    (anchor: string | undefined): RecentConversation | undefined => {
      if (!activeMemory) return undefined;
      const turns = recentTurns(
        correctedLines,
        anchor,
        activeMemory.after,
        activeMicConsent?.after,
      );
      return turns.length
        ? { includeMicrophone: activeMicConsent !== undefined, turns }
        : undefined;
    },
    [activeMemory, activeMicConsent, correctedLines],
  );
  const memoryCount = buildRecent(questionKey)?.turns.length ?? 0;
  const fireAuto = useCallback(
    (question: string, at: number, recent: RecentConversation | undefined) => {
      if (!autoRef.current.on || !fireState.current.openai) return;
      if (requestKind.current === "manual") return;
      requestKind.current = "auto";
      if (tracker.active) void cancelAssistance(tracker);
      updateAuto({ on: true, phase: "generating", latencyMs: null });
      fail("");
      show(undefined);
      void (async () => {
        const outcome = await requestAssistance(
          tracker,
          "reply",
          question,
          undefined,
          fireState.current.useProfile,
          fireState.current.sessionContext,
          recent,
          observeAssistance("autoReply"),
        );
        if (!outcome.current) return;
        requestKind.current = null;
        if (outcome.error) {
          fail(outcome.error);
          turnOffAuto();
        } else {
          fail("");
          show(outcome.result);
          updateAuto({
            on: true,
            phase: "armed",
            latencyMs: Math.max(0, Math.round(performance.now() - at)),
          });
        }
      })();
    },
    [tracker, updateAuto, turnOffAuto, observeAssistance],
  );
  const scheduleAutoTimer = useCallback(
    (question: string, at: number, recent: RecentConversation | undefined) => {
      if (autoTimer.current) clearTimeout(autoTimer.current);
      autoTimer.current = setTimeout(() => {
        autoTimer.current = null;
        fireAuto(question, at, recent);
      }, autoSuggestDebounceMs);
    },
    [fireAuto],
  );
  const autoAllowed =
    systemListening &&
    prefs.openai &&
    suggestionsOpen &&
    !settings &&
    !audio.unavailable &&
    !systemStopping &&
    !audio.resetting &&
    !pending &&
    !overSessionContext;
  // Expire stale consents after render; history already failed closed during render.
  useLayoutEffect(() => {
    if (memoryConsent !== undefined && activeMemory === undefined) clearMemoryConsent();
  }, [memoryConsent, activeMemory, clearMemoryConsent]);
  // Microphone consent expires independently without discarding system memory.
  useLayoutEffect(() => {
    if (micConsent !== undefined && activeMicConsent === undefined) clearMicConsent();
  }, [micConsent, activeMicConsent, clearMicConsent]);
  // Invalidate synchronously when the opt-in conditions drop or the system session changes.
  useLayoutEffect(() => {
    if (!autoRef.current.on) return;
    if (!autoAllowed) turnOffAuto();
    else if (autoSession.current !== systemSession) turnOffAuto();
  }, [autoAllowed, systemSession, turnOffAuto]);
  useEffect(() => {
    if (!autoRef.current.on) return;
    if (systemSession !== autoSession.current) return;
    if (lastFinalId === undefined) return;
    if (lastFinalId <= autoMaxId.current) return;
    autoMaxId.current = lastFinalId;
    // A newer system final supersedes any pending auto work (waiting or in flight).
    clearPendingAuto();
    if (lastFinalQuestion === undefined) {
      updateAuto({ on: true, phase: "armed", latencyMs: null });
      return;
    }
    const at = performance.now();
    updateAuto({ on: true, phase: "waiting", latencyMs: null });
    fail("");
    show(undefined);
    const key = `system:${systemSession}:${lastFinalId}`;
    setQuestion(lastFinalQuestion);
    setQuestionKey(key);
    // Snapshot history and consent now, not after the debounce.
    scheduleAutoTimer(lastFinalQuestion, at, buildRecent(key));
  }, [
    lastFinalId,
    lastFinalQuestion,
    systemSession,
    buildRecent,
    updateAuto,
    scheduleAutoTimer,
    clearPendingAuto,
  ]);
  useEffect(
    () => () => {
      if (autoTimer.current) clearTimeout(autoTimer.current);
      void cancelAssistance(tracker);
    },
    [tracker],
  );
  useEffect(() => {
    if (!prefs.openai) {
      turnOffAuto();
      clearMemoryConsent();
      requestKind.current = null;
      void cancelAssistance(tracker);
      wait(undefined);
    }
  }, [prefs.openai, tracker, turnOffAuto, clearMemoryConsent]);
  function cancel() {
    turnOffAuto();
    requestKind.current = null;
    void cancelAssistance(tracker);
    wait(undefined);
    fail("");
  }
  function clearResponse() {
    stopPendingReplyWork();
    setQuestion("");
    setQuestionKey(undefined);
    show(undefined);
    fail("");
  }
  function invalidate(action: AssistanceResult["kind"]) {
    if (pending && actionUsesField(pending, action === "reply" ? "context" : "idea")) cancel();
    if (result?.kind === action) show(undefined);
    fail("");
  }
  async function send(action: AssistanceAction, text: string, anchor = questionKey) {
    if (!prefs.openai) return;
    turnOffAuto();
    if (action === "reply" && overSessionContext) {
      fail(
        `El contexto de sesión supera los ${maxSessionContext} caracteres. Acórtalo antes de pedir una respuesta.`,
      );
      return;
    }
    const recent = action === "reply" ? buildRecent(anchor) : undefined;
    requestKind.current = "manual";
    if (tracker.active) void cancelAssistance(tracker);
    wait(action);
    fail("");
    show(undefined);
    const outcome = await requestAssistance(
      tracker,
      action,
      text,
      undefined,
      prefs.useProfile,
      sessionContext,
      recent,
      observeAssistance(action === "reply" ? "manualReply" : "ideaDraft"),
    );
    if (!outcome.current) return;
    requestKind.current = null;
    wait(undefined);
    fail(outcome.error ?? "");
    show(outcome.result);
  }
  function renderLine(line: Line, latest = false) {
    const marked = marks.includes(line.key);
    return (
      <article key={line.key} className={latest ? "current panel" : "past"}>
        <div className="row">
          {line.speaker === undefined ? (
            <strong>{line.source === "mic" ? "Tú" : "Audio del sistema"}</strong>
          ) : (
            <button
              type="button"
              className="speaker"
              title="Corregir participante"
              onClick={() => {
                setEditing(line);
                speakerDialog.current?.showModal();
              }}
            >
              <strong>Participante {(corrected(line).speaker ?? line.speaker) + 1}</strong>
              <ChevronDown size={14} />
            </button>
          )}
          <time>{clock.format(line.time)}</time>
          <button
            type="button"
            className="context-action"
            title="Responder"
            aria-label="Responder"
            onClick={() => {
              turnOffAuto();
              setQuestion(line.text);
              setQuestionKey(line.key);
              setSuggestionsOpen(true);
              if (prefs.openai) void send("reply", line.text, line.key);
              else invalidate("reply");
            }}
          >
            <MessageSquareText />
            {latest && "Responder"}
          </button>
          <button
            type="button"
            title="Marcar intervención"
            aria-pressed={marked}
            onClick={() =>
              mark(
                marked
                  ? marks.filter((key) => key !== line.key)
                  : [...marks.filter((key) => lines.some((item) => item.key === key)), line.key],
              )
            }
          >
            <Bookmark fill={marked ? "currentColor" : "none"} />
          </button>
        </div>
        <p className="speech" lang={line.language}>
          {line.text}
        </p>
        {line.translation && (
          <p className="meaning" lang={target[line.language]}>
            {line.translation}
          </p>
        )}
      </article>
    );
  }
  const visible = markedOnly ? history.filter((line) => marks.includes(line.key)) : history;
  const system = audio.status?.[1];
  const speech = system?.transcription;
  const preview =
    speech?.partial && system?.translation.session === speech.session && system.translation.preview;
  const draft = preview || speech?.partial || "…";
  const transcribing = audio.status?.some(({ transcription }) =>
    isRemoteTranscription(transcription),
  );
  return (
    <section className={suggestionsOpen ? "live split" : "live"}>
      <div className="toolbar row">
        <h1>Live Session</h1>
        <SessionControls {...props} assistance={assistanceTimings} />
        <button
          type="button"
          title="Limpiar conversación y mantener las capturas"
          onClick={() => {
            setResetError(false);
            resetDialog.current?.showModal();
          }}
        >
          <RotateCcw /> Nueva sesión
        </button>
        <button
          type="button"
          title="Solo marcadas"
          aria-pressed={markedOnly}
          onClick={() => {
            followLive();
            filter(!markedOnly);
            if (compact) setSuggestionsOpen(false);
          }}
        >
          <Bookmark fill={markedOnly ? "currentColor" : "none"} />
        </button>
        <button
          type="button"
          className="toggle-suggestions"
          aria-expanded={suggestionsOpen}
          aria-controls="suggestions"
          onClick={() => setSuggestionsOpen(!suggestionsOpen)}
        >
          {compact && suggestionsOpen ? (
            <>
              <MessageSquareText /> Conversación
            </>
          ) : (
            <>
              <PanelRight /> Sugerencias
            </>
          )}
        </button>
      </div>
      <dialog
        ref={resetDialog}
        aria-labelledby="reset-title"
        onCancel={(event) => {
          if (audio.resetting) event.preventDefault();
        }}
      >
        <h2 id="reset-title">¿Empezar una nueva sesión?</h2>
        <p>
          Se borrarán el historial, los marcadores, las correcciones de participantes, la pregunta,
          la memoria conversacional, el contexto de sesión y las respuestas. Las capturas activas
          seguirán funcionando.
        </p>
        {resetError && <p role="alert">No se pudo limpiar la sesión. Vuelve a intentarlo.</p>}
        <button
          type="button"
          disabled={audio.resetting}
          onClick={() => resetDialog.current?.close()}
        >
          Cancelar
        </button>
        <button
          type="button"
          className="primary"
          disabled={audio.resetting}
          onClick={async () => {
            cancel();
            clearMemoryConsent();
            try {
              await audio.reset();
            } catch {
              setResetError(true);
            }
          }}
        >
          {audio.resetting ? "Limpiando…" : "Limpiar y continuar"}
        </button>
      </dialog>
      <dialog
        ref={speakerDialog}
        aria-labelledby="speaker-title"
        onClose={() => setEditing(undefined)}
      >
        <h2 id="speaker-title">Corregir participante</h2>
        {editing?.speaker !== undefined && (
          <>
            <p>
              Deepgram identificó esta voz como Participante {editing.speaker + 1}. Elige a quién
              corresponde para corregir sus intervenciones anteriores y futuras en esta conexión.
            </p>
            {speakers.map((speaker) => (
              <button
                type="button"
                key={speaker}
                aria-pressed={corrected(editing).speaker === speaker}
                onClick={() => {
                  turnOffAuto();
                  setAliases({
                    ...aliases,
                    [`${editing.speakerScope}:${editing.speaker}`]: speaker,
                  });
                  invalidate("reply");
                  speakerDialog.current?.close();
                }}
              >
                Participante {speaker + 1}
                {speaker === editing.speaker ? " (original)" : ""}
              </button>
            ))}
          </>
        )}
        <button type="button" onClick={() => speakerDialog.current?.close()}>
          Cancelar
        </button>
      </dialog>
      <section className="session-feed" aria-label="Conversación">
        {speech && isRemoteTranscription(speech) && (
          <section className="partial" aria-label="Borrador en vivo">
            <div className="draft-line">
              <small>Sistema · Borrador</small>
              <p lang={preview ? target[speech.language] : speech.language} title={draft}>
                <span>{draft}</span>
              </p>
            </div>
          </section>
        )}
        <div className="transcript panel">
          {current ? (
            renderLine(current, true)
          ) : (
            <article className="current panel">
              <h2>
                {transcribing
                  ? "Esperando la primera intervención…"
                  : "Tu conversación aparecerá aquí"}
              </h2>
              {!transcribing && (
                <p>
                  En «Iniciar sesión», elige una fuente y activa la transcripción. Puedes añadir la
                  traducción antes de iniciar.
                </p>
              )}
            </article>
          )}
          <section className="history" aria-label="Historial de conversación">
            {reading && (
              <button type="button" className="jump-live primary" onClick={followLive}>
                <ArrowUp /> Volver a lo último
              </button>
            )}
            <div className="history-list" ref={list} onScroll={rememberPosition}>
              {visible.length ? (
                visible.map((line) => renderLine(line))
              ) : (
                <p>
                  {markedOnly
                    ? "Sin intervenciones anteriores marcadas."
                    : "Aquí verás las intervenciones anteriores."}
                </p>
              )}
            </div>
          </section>
        </div>
      </section>
      <aside id="suggestions" hidden={!suggestionsOpen} aria-label="Sugerencias">
        <section className="suggestion panel" ref={suggestions}>
          <div className="row reply-heading">
            <h2 className="grow">Respuesta sugerida</h2>
            {result && !settings && <ReplyActions result={result} />}
            {prefs.openai && (
              <AssistanceInfo
                id="assistance-disclosure"
                label="Qué se envía a OpenAI"
                text={assistanceDisclosure}
              />
            )}
          </div>
          {prefs.openai && prefs.useProfile && <small>Perfil activo</small>}
          <section className="suggestion-options" aria-label="Opciones de sugerencias">
            <div className="option-group">
              <label className="option-toggle" title="Sugerencias automáticas">
                <input
                  type="checkbox"
                  aria-describedby="auto-suggestions-disclosure"
                  checked={auto.on}
                  disabled={!autoAllowed}
                  onChange={(event) => {
                    if (event.currentTarget.checked) enableAuto();
                    else turnOffAuto();
                  }}
                />
                <Sparkles aria-hidden="true" />
                <span className="sr-only">Sugerencias automáticas</span>
              </label>
              <AssistanceInfo
                id="auto-suggestions-disclosure"
                label="Qué envía Sugerencias automáticas"
                text={`Sugerencias automáticas: ${autoSuggestDisclosure}`}
              />
            </div>
            <div className="option-group">
              <label className="option-toggle" title="Memoria conversacional">
                <input
                  type="checkbox"
                  aria-describedby="memory-disclosure"
                  checked={memory}
                  disabled={!memoryAllowed}
                  onChange={(event) => toggleMemory(event.currentTarget.checked)}
                />
                <Brain aria-hidden="true" />
                <span className="sr-only">Memoria conversacional</span>
              </label>
              <AssistanceInfo
                id="memory-disclosure"
                label="Qué envía Memoria conversacional"
                text={`Memoria conversacional: ${memoryDisclosure}`}
              />
            </div>
            {memory && (
              <div className="option-group">
                <label className="option-toggle" title="Incluir mis intervenciones">
                  <input
                    type="checkbox"
                    aria-describedby="auto-mic-disclosure"
                    checked={includeMic}
                    disabled={!micListening}
                    onChange={(event) => toggleIncludeMic(event.currentTarget.checked)}
                  />
                  <Mic aria-hidden="true" />
                  <span className="sr-only">Incluir mis intervenciones</span>
                </label>
                <AssistanceInfo
                  id="auto-mic-disclosure"
                  label="Qué envía Incluir mis intervenciones"
                  text={`Incluir mis intervenciones: ${includeMicDisclosure}`}
                />
              </div>
            )}
            {memory && (
              <div className="memory-meta">
                <small
                  className="memory-count"
                  role="status"
                  title={`Hasta ${maxRecentTurns} turnos y ${maxRecentCharacters} caracteres.`}
                  aria-label={`Memoria conversacional: ${memoryCount} de ${maxRecentTurns} turnos`}
                >
                  {memoryCount}/{maxRecentTurns}
                </small>
                <button
                  type="button"
                  className="memory-reset"
                  title="Reiniciar memoria"
                  aria-label="Reiniciar memoria"
                  onClick={resetMemory}
                >
                  <RotateCcw aria-hidden="true" />
                </button>
              </div>
            )}
          </section>
          {auto.on && (
            <small className="auto-indicator" role="status">
              {auto.phase === "generating"
                ? "Generando sugerencia automática…"
                : auto.phase === "waiting"
                  ? "Pregunta detectada · preparando sugerencia…"
                  : auto.latencyMs !== null
                    ? `Sugerencia automática · ${auto.latencyMs} ms`
                    : "Escuchando preguntas del audio del sistema…"}
            </small>
          )}
          {result && !settings && (
            <>
              <p className="speech" lang="en">
                {result.english}
              </p>
              {result.kind === "reply" && <p className="meaning">{result.spanish}</p>}
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="counter row">
            <label className="row grow" htmlFor="reply-context">
              <Layers /> Pregunta actual
            </label>
            <button
              type="button"
              title="Borra la pregunta, la respuesta y el error. Conserva la memoria, el contexto de sesión, la idea y la conversación."
              disabled={
                !question &&
                !result &&
                pending !== "reply" &&
                !error &&
                !(auto.on && auto.phase !== "armed")
              }
              onClick={clearResponse}
            >
              Limpiar respuesta
            </button>
          </div>
          <textarea
            id="reply-context"
            rows={3}
            aria-label="Pregunta actual"
            placeholder="Escribe una pregunta o pulsa Responder en una intervención…"
            value={question}
            onChange={(event) => {
              turnOffAuto();
              invalidate("reply");
              const value = event.currentTarget.value;
              setQuestion(value);
              if (!value.trim()) setQuestionKey(undefined);
            }}
          />
          <div className="row prompt">
            {pending ? (
              <button type="button" className="outline" onClick={cancel}>
                Generando… Cancelar
              </button>
            ) : (
              <button
                type="button"
                className="primary"
                disabled={!prefs.openai || !question.trim() || overSessionContext}
                onClick={() => void send("reply", question)}
              >
                <Sparkles />
                Sugerir respuesta
              </button>
            )}
            {!prefs.openai && <p>Activa OpenAI en Configuración para recibir sugerencias.</p>}
          </div>
          <section className="session-context" aria-label="Contexto de sesión">
            <div className="row session-context-heading">
              <Target />
              <label className="grow row" htmlFor="session-context">
                Contexto de sesión
                {sessionActive && !overSessionContext && (
                  <span className="session-context-badge">Activo</span>
                )}
              </label>
              <button
                type="button"
                title="Borra solo el contexto de sesión"
                aria-label="Borrar contexto de sesión"
                disabled={!sessionContext}
                onClick={() => {
                  turnOffAuto();
                  setSessionContext("");
                  invalidate("reply");
                }}
              >
                <X />
              </button>
            </div>
            <textarea
              id="session-context"
              rows={2}
              aria-label="Contexto de sesión"
              aria-invalid={overSessionContext || undefined}
              aria-describedby={
                overSessionContext
                  ? "session-context-limit session-context-error"
                  : "session-context-limit"
              }
              placeholder="Objetivo o antecedentes temporales de esta reunión…"
              value={sessionContext}
              onChange={(event) => {
                turnOffAuto();
                invalidate("reply");
                setSessionContext(event.currentTarget.value);
              }}
            />
            <div className="row session-context-meta">
              {overSessionContext && (
                <small
                  id="session-context-error"
                  className="session-context-badge over"
                  role="alert"
                >
                  Supera los {maxSessionContext} caracteres
                </small>
              )}
              <small
                id="session-context-limit"
                className={overSessionContext ? "session-context-over" : undefined}
              >
                {sessionLength} / {maxSessionContext}
              </small>
            </div>
          </section>
        </section>
        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault();
            if (!pending) void send(mode, idea);
          }}
        >
          <fieldset className="row" aria-label="Cómo expresar tu idea">
            {(["idea", "draft"] as const).map((choice) => (
              <button
                key={choice}
                type="button"
                aria-pressed={mode === choice}
                onClick={() => {
                  if (choice === mode) return;
                  turnOffAuto();
                  invalidate("idea");
                  setMode(choice);
                }}
              >
                {choice === "idea" ? "Traducir" : "Redactar"}
              </button>
            ))}
          </fieldset>
          <div className="row">
            <input
              aria-label={mode === "idea" ? "Frase en español" : "Qué quieres comunicar"}
              placeholder={
                mode === "idea" ? "Escribe la frase en español…" : "Describe qué quieres decir…"
              }
              value={idea}
              onChange={(event) => {
                turnOffAuto();
                invalidate("idea");
                type(event.currentTarget.value);
              }}
            />
            <button
              className="primary"
              type="submit"
              title={
                mode === "idea" ? "Traducir al inglés con OpenAI" : "Redactar en inglés con OpenAI"
              }
              disabled={!!pending || !idea.trim() || !prefs.openai}
            >
              <Send />
            </button>
          </div>
        </form>
      </aside>
    </section>
  );
}
