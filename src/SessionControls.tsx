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
import { captureHealth, type Language, type Source, type SourceStatus } from "./audio";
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
            ` · STT: ${t.latency_ms ?? "–"} ms · ${t.dropped_frames} descartados · ${t.reconnects} reconexiones`}
          {tr && ` · Traducción: ${tr.latency_ms ?? "–"} ms · ${tr.dropped_segments} descartados`}
        </small>
      )}
    </section>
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

export function SessionControls({ audio, prefs, save, configure }: SessionProps) {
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
          entrenamiento). Al traducir, solo se envía texto a api.openai.com (gpt-5.4-mini, store:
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
