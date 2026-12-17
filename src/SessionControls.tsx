import {
  AudioLines,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  CircleStop,
  CircleX,
  Mic,
  Monitor,
  Settings,
  X,
} from "lucide-react";
import { useRef, useState } from "react";
import type { AssistanceTiming, AssistanceTimings } from "./assistance";
import {
  aggregateTokenUsage,
  captureHealth,
  type Language,
  type Source,
  type SourceStatus,
  type TokenUsage,
} from "./audio";
import { languageNames, names, type Preferences, sources, target } from "./session";
import type { AudioControls } from "./useAudio";

export interface SessionProps {
  audio: AudioControls;
  prefs: Preferences;
  save: (prefs: Preferences) => boolean;
  configure: () => void;
}

function CaptureSource({
  id,
  audio,
  prefs,
}: Pick<SessionProps, "audio" | "prefs"> & { id: Source }) {
  const { current, running, canStart, stopping, device, list, error } = audio.info(id);
  const [transcribe, stt] = useState(false);
  const [translate, translateText] = useState<boolean | "live">(false);
  const t = current?.transcription;
  const tr = current?.translation;
  const m = current?.meter;
  return (
    <section className="source">
      <div className="row">
        {id === "mic" ? <Mic /> : <Monitor />}
        <div className="grow">
          <strong>{names[id]}</strong>
          <p>{device?.name ?? "Sin dispositivo"}</p>
        </div>
        <button
          type="button"
          className={running ? "stop" : "primary"}
          disabled={stopping || (!running && !canStart)}
          onClick={() => {
            void audio.change(id, !running, transcribe, translate);
            stt(false);
            translateText(false);
          }}
        >
          {running && <CircleStop />}
          {stopping ? "Deteniendo…" : running ? "Detener" : "Iniciar"}
        </button>
      </div>
      {running ? (
        <>
          <meter aria-label={`Nivel de ${names[id]}`} value={m?.peak ?? 0} max={1} />
          <p>{audio.unavailable ? "Estado no disponible" : current && captureDetails(current)}</p>
        </>
      ) : (
        <>
          {prefs.deepgram && (
            <label>
              <input
                type="checkbox"
                checked={transcribe}
                onChange={(e) => {
                  stt(e.currentTarget.checked);
                  if (!e.currentTarget.checked) translateText(false);
                }}
              />{" "}
              {id === "system"
                ? "Transcribir y distinguir voces con Deepgram"
                : "Transcribir audio con Deepgram"}
            </label>
          )}
          {prefs.openai && prefs.deepgram && (
            <>
              {id === "system" && (
                <label>
                  <input
                    type="checkbox"
                    disabled={!transcribe}
                    checked={translate === "live"}
                    onChange={(e) => translateText(e.currentTarget.checked ? "live" : false)}
                  />{" "}
                  Traducción en vivo con OpenAI · texto parcial y final
                </label>
              )}
              <label>
                <input
                  type="checkbox"
                  disabled={!transcribe}
                  checked={translate === true}
                  onChange={(e) => translateText(e.currentTarget.checked)}
                />{" "}
                Traducir solo texto final con OpenAI
              </label>
            </>
          )}
        </>
      )}
      {!running && !canStart && (
        <p>{list?.error || device?.unavailable || "Revisa los dispositivos en Configuración."}</p>
      )}
      {error && <p role="alert">{error}</p>}
      {m && m.session > 0 && (
        <small>
          {m.rate} Hz · {m.frames} frames · {m.dropped} descartados
          {t &&
            ` · STT parcial: ${t.latency_ms ?? "–"} ms · ${t.dropped_frames} descartados · ${t.reconnects} reconexiones`}
          {tr && ` · Traducción: ${tr.latency_ms ?? "–"} ms · ${tr.dropped_segments} descartados`}
        </small>
      )}
    </section>
  );
}

const noSample = "–";

function formatDuration(value: number | undefined) {
  if (value === undefined) return noSample;
  const totalSeconds = Math.round(value / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes} min ${seconds} s` : `${seconds} s`;
}

function formatAverage(total: number | undefined, count: number | undefined) {
  return total !== undefined && count !== undefined && count > 0
    ? `${Math.round(total / count)} ms`
    : noSample;
}

function formatCount(value: number | undefined) {
  return value === undefined ? noSample : `${value}`;
}

function formatTiming(timing: AssistanceTiming) {
  return `intentos: ${timing.attempts} · promedio: ${formatAverage(timing.latencyMsTotal, timing.successes)} · éxitos: ${timing.successes}`;
}

function formatUsage(usage: TokenUsage | undefined) {
  const tokens = usage !== undefined && usage.reports > 0;
  return `entrada ${tokens ? usage.input_tokens : noSample} · salida ${tokens ? usage.output_tokens : noSample} · reportes ${usage?.reports ?? noSample}`;
}

function SessionPerformance({
  audio,
  assistance,
}: {
  audio: AudioControls;
  assistance: AssistanceTimings;
}) {
  const manualUsage = assistance.manualReply.usage;
  const autoUsage = assistance.autoReply.usage;
  const ideaUsage = assistance.ideaDraft.usage;
  const perSource = sources.map((id) => {
    const current = audio.status?.[id === "mic" ? 0 : 1];
    return {
      id,
      transcription: current?.transcription.metrics,
      translation: current?.translation.metrics,
    };
  });
  const totalUsage = aggregateTokenUsage([
    manualUsage,
    autoUsage,
    ideaUsage,
    ...perSource.flatMap(({ translation }) => [
      translation?.final_usage,
      translation?.preview_usage,
    ]),
  ]);
  return (
    <details className="session-performance">
      <summary>Rendimiento de la sesión</summary>
      <p>
        Actividad local de esta sesión, no facturación. Promedios de solicitudes exitosas; la
        respuesta automática excluye la espera. Los tokens solo cuentan respuestas con uso
        reportado por OpenAI; las cancelaciones pueden costar.
      </p>
      <h3>Tokens OpenAI</h3>
      <ul>
        <li>Total reportado: {formatUsage(totalUsage)}</li>
      </ul>
      <h3>Asistencia</h3>
      <ul>
        <li>
          Respuesta manual: {formatTiming(assistance.manualReply)} · tokens:{" "}
          {formatUsage(manualUsage)}
        </li>
        <li>
          Respuesta automática: {formatTiming(assistance.autoReply)} · tokens:{" "}
          {formatUsage(autoUsage)}
        </li>
        <li>
          Traducir/Redactar: {formatTiming(assistance.ideaDraft)} · tokens:{" "}
          {formatUsage(ideaUsage)}
        </li>
      </ul>
      <h3>Captura</h3>
      {perSource.map(({ id, transcription, translation }) => {
        const finalization = `Deepgram · finalización estimada (audio enviado): ${formatAverage(transcription?.final_lag_ms_total, transcription?.final_count)} · muestras: ${formatCount(transcription?.final_count)}`;
        const translationAverage = `Traducción final · promedio: ${formatAverage(translation?.latency_ms_total, translation?.completed)} · completadas: ${formatCount(translation?.completed)}`;
        const translationAttempts = `Intentos de traducción: finales ${formatCount(translation?.final_requests)} · borradores ${formatCount(translation?.preview_requests)}`;
        return (
          <section key={id} className="performance-source">
            <h4>{names[id]}</h4>
            <ul>
              <li>Deepgram · audio enviado: {formatDuration(transcription?.audio_ms)}</li>
              <li>{finalization}</li>
              <li>{translationAverage}</li>
              <li>{translationAttempts}</li>
              <li>OpenAI · finales: {formatUsage(translation?.final_usage)}</li>
              <li>OpenAI · borradores: {formatUsage(translation?.preview_usage)}</li>
            </ul>
          </section>
        );
      })}
    </details>
  );
}

const sttPhase = {
  off: "Desactivado",
  listening: "Escuchando",
  reconnecting: "Reconectando",
  connecting: "Conectando",
  failed: "Error",
};

function captureDetails({ meter, transcription, translation }: SourceStatus) {
  const signal = {
    idle: "Detenido",
    starting: "Iniciando",
    running: "Captura activa",
    stalled: "Sin señal",
    stopping: "Deteniendo",
    failed: "Error de captura",
  };
  const ai = { active: "Activo", off: "Desactivado", failed: "Error" };
  return `${signal[meter.phase]} · Deepgram: ${sttPhase[transcription.phase]} · OpenAI: ${ai[translation.phase]}`;
}

const indicators = {
  ready: [CheckCircle2, "Ambos servicios activos"],
  partial: [CircleAlert, "Un servicio activo"],
  down: [CircleX, "Sin servicio o sin señal"],
  pending: [AudioLines, "En transición"],
  local: [AudioLines, "Solo nivel local"],
} as const;

export function SessionControls({
  audio,
  prefs,
  save,
  configure,
  assistance,
}: SessionProps & { assistance: AssistanceTimings }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const running = sources.filter((id) => audio.info(id).running);
  const live = running.length > 0;
  const language =
    audio.status?.find((s) => s.transcription.phase === "listening")?.transcription.language ??
    prefs.language;
  return (
    <>
      <button
        type="button"
        className={`session-state ${live ? "positive" : ""}`}
        onClick={() => {
          setOpen(true);
          dialog.current?.showModal();
        }}
        title="Configurar captura de esta sesión"
      >
        <span className="dot" />
        {live ? "En reunión" : "Iniciar sesión"}
        <ChevronDown size={16} />
      </button>
      <span className="divider" />
      <label className="direction">
        {languageNames[language]} → {languageNames[target[language]]}
        <select
          aria-label="Idioma de la conversación"
          disabled={live}
          value={language}
          onChange={(e) => save({ ...prefs, language: e.currentTarget.value as Language })}
        >
          <option value="en">Inglés → Español</option>
          <option value="es">Español → Inglés</option>
        </select>
      </label>
      <dialog ref={dialog} aria-label="Captura de audio" onClose={() => setOpen(false)}>
        <div className="row">
          <AudioLines />
          <h2 className="grow">Captura de audio</h2>
          <button type="button" title="Cerrar" onClick={() => dialog.current?.close()}>
            <X />
          </button>
        </div>
        <p>
          Usa audio autorizado. Al transcribir ambas fuentes, el audio del sistema sirve de
          referencia local para reducir el eco del micrófono. El sistema incluye todas las apps de
          la salida. Sin marcar opciones solo verás el nivel local.
        </p>
        <p>
          Al iniciar, el audio marcado va a api.deepgram.com (se solicita excluirlo del
          entrenamiento). Al traducir, solo se envía texto a api.openai.com (gpt-5.4-nano, store:
          false). El modo en vivo también envía borradores y puede costar más. Aplican cargos y
          condiciones de retención. La app no guarda grabaciones ni transcripciones.
        </p>
        {open &&
          sources
            .filter((id) => prefs[id] || audio.info(id).running || audio.info(id).error)
            .map((id) => (
              <CaptureSource
                key={`${id}:${audio.info(id).selected}`}
                id={id}
                audio={audio}
                prefs={prefs}
              />
            ))}
        {open && <SessionPerformance audio={audio} assistance={assistance} />}
        {!live && (
          <button
            type="button"
            onClick={() => {
              dialog.current?.close();
              configure();
            }}
          >
            <Settings /> Configuración
          </button>
        )}
        <button type="button" className="primary" onClick={() => dialog.current?.close()}>
          Volver a Live Session
        </button>
      </dialog>
    </>
  );
}

export function CaptureIndicators({ audio }: { audio: AudioControls }) {
  const visible = sources.filter((id) => audio.info(id).running || audio.info(id).error);
  if (!visible.length) return null;
  return (
    <div className="signals">
      {visible.map((id) => {
        const { current, running, error } = audio.info(id);
        const health =
          audio.unavailable || (!running && error)
            ? "down"
            : current
              ? captureHealth(current)
              : "pending";
        const [Icon, label] = indicators[health];
        const detail = audio.unavailable
          ? "Estado no disponible"
          : current
            ? captureDetails(current)
            : label;
        const description = `${names[id]} · ${detail}${error ? ` · ${error}` : ""}`;
        return (
          <span
            key={id}
            className="signal"
            data-health={health}
            title={description}
            role="status"
            aria-label={description}
          >
            {id === "mic" ? <Mic /> : <Monitor />}
            <Icon aria-label={label} />
            <span>{id === "mic" ? names.mic : "Sistema"}</span>
            {running && (
              <meter
                max={1}
                value={current?.meter.peak ?? 0}
                aria-label={`Nivel de ${names[id]}`}
              />
            )}
          </span>
        );
      })}
    </div>
  );
}
