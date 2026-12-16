import {
  Bookmark,
  Check,
  ChevronDown,
  Copy,
  Layers,
  MessageSquareText,
  ArrowUp,
  PanelRight,
  Plus,
  Send,
  Sparkles,
  Square,
  Trash2,
  Volume2,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  type AssistanceAction,
  type AssistanceResult,
  assistanceDisclosure,
  cancelAssistance,
  contextFromSegments,
  createAssistanceTracker,
  maxAssistanceInput,
  requestAssistance,
} from "./assistance";
import { isRemoteTranscription } from "./audio";
import { conversation, type Line, sources, target } from "./session";
import { CaptureIndicators, SessionControls, type SessionProps } from "./SessionControls";

const clock = new Intl.DateTimeFormat("es-CL", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function Reply({ result }: { result: AssistanceResult }) {
  const [message, notify] = useState("");
  const [playing, play] = useState(false);
  useEffect(() => () => window.speechSynthesis?.cancel(), []);
  function listen() {
    const synth = window.speechSynthesis;
    if (playing) {
      synth.cancel();
      play(false);
      return;
    }
    const voice = synth?.getVoices().find((v) => v.localService && /^en[-_]/i.test(v.lang));
    if (!voice) {
      notify("No hay una voz inglesa local disponible en macOS.");
      return;
    }
    const speech = new SpeechSynthesisUtterance(result.english);
    speech.voice = voice;
    speech.lang = voice.lang;
    speech.onend = () => play(false);
    speech.onerror = () => {
      play(false);
      notify("Se interrumpió la reproducción.");
    };
    notify("");
    play(true);
    synth.speak(speech);
  }
  return (
    <>
      <p className="speech" lang="en">
        {result.english}
      </p>
      {result.kind === "reply" && <p className="meaning">{result.spanish}</p>}
      <div className="row actions">
        <small role="status">{message}</small>
        <button
          type="button"
          className="outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(result.english);
              notify("Copiado");
            } catch {
              notify("No se pudo copiar. Selecciona el texto y pulsa ⌘C.");
            }
          }}
        >
          <Copy /> Copiar
        </button>
        <button
          type="button"
          className="outline"
          title="Escuchar en inglés con una voz local"
          onClick={listen}
        >
          {playing ? <Square /> : <Volume2 />}
          {playing ? "Detener" : "Escuchar"}
        </button>
      </div>
    </>
  );
}

export function LiveSession({ settings, ...props }: SessionProps & { settings: boolean }) {
  const { audio, prefs } = props;
  const lines = conversation(audio.status);
  const [current, ...history] = lines;
  const [marks, mark] = useState<string[]>([]);
  const [markedOnly, filter] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(() => !matchMedia("(max-width: 820px)").matches);
  const [reading, setReading] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ item: Element; top: number } | null>(null);

  useEffect(() => {
    const narrow = matchMedia("(max-width: 820px)");
    const resize = () => setHistoryOpen(!narrow.matches);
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
    if (!pane?.clientHeight) return;
    if (pane.scrollTop <= 1) {
      anchor.current = null;
      setReading(false);
      return;
    }
    const edge = pane.getBoundingClientRect().top;
    for (let item = pane.firstElementChild; item; item = item.nextElementSibling) {
      const rect = item.getBoundingClientRect();
      if (rect.bottom > edge) {
        anchor.current = { item, top: rect.top - edge };
        setReading(true);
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
  const [selected, select] = useState<Line[]>([]);
  const [manual, edit] = useState("");
  const context = contextFromSegments(manual, selected);
  const [expanded, expand] = useState(false);
  const [idea, type] = useState("");
  const [pending, wait] = useState<AssistanceAction>();
  const [result, show] = useState<AssistanceResult>();
  const [error, fail] = useState("");
  const tracker = useRef(createAssistanceTracker()).current;
  useEffect(
    () => () => {
      void cancelAssistance(tracker);
    },
    [tracker],
  );
  useEffect(() => {
    if (!prefs.openai) {
      void cancelAssistance(tracker);
      wait(undefined);
    }
  }, [prefs.openai, tracker]);
  function cancel() {
    void cancelAssistance(tracker);
    wait(undefined);
    fail("");
  }
  function invalidate(action: AssistanceAction) {
    if (pending === action) cancel();
    if (result?.kind === action) show(undefined);
    fail("");
  }
  async function send(action: AssistanceAction, text: string) {
    if (!prefs.openai) return;
    if (tracker.active) void cancelAssistance(tracker);
    wait(action);
    fail("");
    show(undefined);
    const outcome = await requestAssistance(tracker, action, text, undefined, prefs.useProfile);
    if (!outcome.current) return;
    wait(undefined);
    fail(outcome.error ?? "");
    show(outcome.result);
  }
  function renderLine(line: Line, latest = false) {
    const included = selected.some((item) => item.key === line.key);
    const marked = marks.includes(line.key);
    return (
      <article key={line.key} className={latest ? "current panel" : "past"}>
        <div className="row">
          <strong>{line.source === "mic" ? "Tú" : "Audio del sistema"}</strong>
          <time>{clock.format(line.time)}</time>
          <button
            type="button"
            className="context-action"
            title={
              included
                ? "Quitar del contexto"
                : prefs.openai
                  ? "Añadir al contexto y pedir sugerencia a OpenAI"
                  : "Añadir al contexto"
            }
            aria-pressed={included}
            onClick={() => {
              const next = included
                ? selected.filter((item) => item.key !== line.key)
                : [...selected, line];
              const nextContext = contextFromSegments(manual, next);
              if (!included && [...nextContext].length > maxAssistanceInput) {
                fail("El contexto supera los 4096 caracteres. Quita alguna intervención.");
                return;
              }
              select(next);
              if (matchMedia("(max-width: 820px)").matches) setHistoryOpen(false);
              if (included || !prefs.openai) invalidate("reply");
              else void send("reply", nextContext);
              expand(true);
            }}
          >
            {included ? <Check /> : <Plus />}
            {latest && (included ? "En contexto" : "Añadir al contexto")}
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
  const visible = markedOnly ? lines.filter((line) => marks.includes(line.key)) : history;
  const transcribing = audio.status?.some(({ transcription }) =>
    isRemoteTranscription(transcription),
  );
  return (
    <section className={historyOpen ? "live split" : "live"}>
      <div className="toolbar row">
        <h1>Live Session</h1>
        <SessionControls {...props} />
        <button
          type="button"
          className="counter"
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          <Layers /> Contexto: {selected.length + Number(!!manual.trim())} <ChevronDown />
        </button>
        <button
          type="button"
          aria-expanded={historyOpen}
          aria-controls="history"
          title={historyOpen ? "Ocultar conversación" : "Mostrar conversación"}
          onClick={() => setHistoryOpen(!historyOpen)}
        >
          <PanelRight /> Historial
        </button>
      </div>
      <div className="session-feed">
        <CaptureIndicators audio={audio} />
        {transcribing && (
          <section className="partial" aria-label="Borradores en vivo">
            {audio.status?.map(({ transcription: t, translation }, index) => {
              if (!isRemoteTranscription(t)) return null;
              const preview = t.partial && translation.preview;
              const text = preview || t.partial || "…";
              return (
                <div key={sources[index]} className="draft-line">
                  <small>{index === 0 ? "Tú" : "Sistema"} · Borrador</small>
                  <p lang={preview ? target[t.language] : t.language} title={text}>
                    <span>{text}</span>
                  </p>
                </div>
              );
            })}
          </section>
        )}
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
        <section className="suggestion panel">
          <div className="row">
            <Sparkles />
            <h2 className="grow">Respuesta sugerida</h2>
            {prefs.openai && prefs.useProfile && <small>Perfil activo</small>}
            <button
              type="button"
              title="Limpiar contexto, idea y respuesta"
              onClick={() => {
                cancel();
                select([]);
                edit("");
                type("");
                show(undefined);
              }}
            >
              <Trash2 />
            </button>
          </div>
          {expanded && (
            <textarea
              aria-label="Contexto o pregunta"
              placeholder="Escribe una pregunta o selecciona intervenciones…"
              value={context}
              onChange={(event) => {
                invalidate("reply");
                select([]);
                edit(event.currentTarget.value);
              }}
            />
          )}
          {result && !settings && <Reply result={result} />}
          {error && <p role="alert">{error}</p>}
          <div className="row prompt">
            <p>
              {prefs.openai
                ? assistanceDisclosure
                : "Activa OpenAI en Configuración para recibir sugerencias."}
            </p>
            {pending ? (
              <button type="button" className="outline" onClick={cancel}>
                Generando… Cancelar
              </button>
            ) : (
              <button
                type="button"
                className="primary"
                disabled={!prefs.openai}
                onClick={() => {
                  if (!context.trim()) {
                    expand(true);
                    return;
                  }
                  void send("reply", context);
                }}
              >
                <Sparkles />
                {context.trim() ? "Sugerir respuesta" : "Añadir contexto"}
              </button>
            )}
          </div>
        </section>
      </div>
      <form
        className="composer row"
        onSubmit={(event) => {
          event.preventDefault();
          if (!pending) void send("idea", idea);
        }}
      >
        <input
          aria-label="Idea en español"
          placeholder="Escribe brevemente lo que quieres decir…"
          value={idea}
          onChange={(event) => {
            invalidate("idea");
            type(event.currentTarget.value);
          }}
        />
        <button
          className="primary"
          type="submit"
          title="Traducir idea al inglés con OpenAI"
          disabled={!!pending || !idea.trim() || !prefs.openai}
        >
          <Send />
        </button>
      </form>
      <aside
        className="history panel"
        id="history"
        hidden={!historyOpen}
        aria-label="Historial de conversación"
      >
        <div className="row">
          <MessageSquareText /> <h2 className="grow">Conversación</h2>
          <button
            type="button"
            className="filter"
            title="Solo marcadas"
            aria-pressed={markedOnly}
            onClick={() => {
              followLive();
              filter(!markedOnly);
            }}
          >
            <Bookmark fill={markedOnly ? "currentColor" : "none"} />
          </button>
        </div>
        {reading && (
          <button type="button" className="outline" onClick={followLive}>
            <ArrowUp /> Volver a lo último
          </button>
        )}
        <div className="history-list" ref={list} onScroll={rememberPosition}>
          {visible.length ? (
            visible.map((line) => renderLine(line))
          ) : (
            <p>
              {markedOnly
                ? "Sin intervenciones marcadas."
                : "Aquí verás las intervenciones anteriores."}
            </p>
          )}
        </div>
      </aside>
    </section>
  );
}
