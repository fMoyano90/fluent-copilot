import { invoke } from "@tauri-apps/api/core";
import {
  AudioLines,
  Check,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  Layers,
  Mic,
  Monitor,
  RefreshCw,
  Settings as Gear,
  Trash2,
  UserRound,
  Volume2,
} from "lucide-react";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  type CredentialStatus,
  credentialErrorMessage,
  credentialStateReducer,
  credentialStatus,
  deleteDeepgramKey,
  deleteOpenaiKey,
  initialCredentialState,
  isCredentialPresenceKnown,
  openaiCredentialErrorMessage,
  openaiCredentialStatus,
  saveDeepgramKey,
  saveOpenaiKey,
} from "./credentials";
import { defaults, names, type Preferences, sources } from "./session";
import type { AudioControls } from "./useAudio";
import { ProfileEditor } from "./ProfileEditor";
import { useSpeech } from "./useSpeech";

const services = {
  deepgram: {
    name: "Deepgram",
    description: "Transcripción de voz en tiempo real",
    read: credentialStatus,
    save: saveDeepgramKey,
    remove: deleteDeepgramKey,
    message: credentialErrorMessage,
    env: "DEEPGRAM_API_KEY",
  },
  openai: {
    name: "OpenAI",
    description: "Generación de respuestas y traducciones",
    read: openaiCredentialStatus,
    save: saveOpenaiKey,
    remove: deleteOpenaiKey,
    message: openaiCredentialErrorMessage,
    env: "OPENAI_API_KEY",
  },
};
type Provider = keyof typeof services;

function useCredential(id: Provider) {
  const config = services[id];
  const input = useRef<HTMLInputElement>(null);
  const [state, dispatch] = useReducer(credentialStateReducer, initialCredentialState);
  const [visible, show] = useState(false);
  const clear = useCallback(() => {
    if (input.current) input.current.value = "";
    show(false);
  }, []);
  const execute = useCallback(
    async (action: () => Promise<CredentialStatus>) => {
      clear();
      dispatch({ type: "begin" });
      try {
        dispatch({ type: "success", status: await action() });
        return true;
      } catch (error) {
        dispatch({ type: "failure", error: config.message(error) });
        return false;
      }
    },
    [config, clear],
  );
  useEffect(() => {
    void execute(config.read);
  }, [config, execute]);
  const known = isCredentialPresenceKnown(state.status);
  const stored = state.status?.keychain_stored;
  const ready = state.status?.env_override ? state.status.env_override_valid : known && stored;
  async function commit() {
    const value = input.current?.value ?? "";
    if (!value) return true;
    if (!known || state.busy) return false;
    if (stored && !window.confirm(`¿Reemplazar la clave de ${config.name} en el Llavero?`))
      return false;
    return execute(() => config.save(value));
  }
  return {
    id,
    config,
    input,
    visible,
    show,
    clear,
    execute,
    state,
    known,
    stored,
    ready,
    commit,
  };
}

function Switch({
  label,
  checked,
  disabled,
  change,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  change: () => void;
}) {
  return (
    <button
      type="button"
      className="switch"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={change}
    >
      <span />
    </button>
  );
}

function ServiceCard({
  service,
  checked,
  onToggle,
  locked,
}: {
  service: ReturnType<typeof useCredential>;
  checked: boolean;
  onToggle: () => void;
  locked: boolean;
}) {
  const { id, config, input, visible, show, execute, state, known, stored, ready } = service;
  const status = state.status;
  const busy = state.busy || locked;
  return (
    <section className="setting-card">
      <div className="card-heading">
        <span className={`brand ${id}`} aria-hidden="true">
          {id === "deepgram" ? (
            <svg aria-hidden="true" viewBox="0 0 28 28">
              <path
                fill="currentColor"
                d="M4 3h10a11 11 0 1 1 0 22H4l5-6h5a5 5 0 1 0 0-10h-4v5H4Z"
              />
            </svg>
          ) : (
            <svg
              aria-hidden="true"
              viewBox="0 0 32 32"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinejoin="round"
            >
              {[0, 60, 120, 180, 240, 300].map((angle) => (
                <path
                  key={angle}
                  transform={`rotate(${angle} 16 16)`}
                  d="M11.8 18.4V9.7l7.3-4.2a6.9 6.9 0 0 1 9.4 9.4"
                />
              ))}
            </svg>
          )}
        </span>
        <div>
          <h3>{config.name}</h3>
          <p>{config.description}</p>
        </div>
        <Switch
          label={`Habilitar ${config.name}`}
          checked={checked}
          change={onToggle}
          disabled={locked}
        />
      </div>
      <label htmlFor={id}>API Key</label>
      <div className="field">
        <input
          id={id}
          ref={input}
          type={visible ? "text" : "password"}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          disabled={busy || !known}
          placeholder={stored ? "••••••••••••••••••••••••" : "Introduce tu clave"}
          aria-label={`API Key de ${config.name}`}
          onBlur={() => show(false)}
        />
        <button
          type="button"
          title="Ver solo la clave recién escrita"
          aria-pressed={visible}
          disabled={busy || !known}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => show(!visible)}
        >
          {visible ? <EyeOff /> : <Eye />}
        </button>
      </div>
      <div className="key-status">
        <span className={ready ? "positive" : ""} role="status">
          {ready && <CheckCircle2 size={16} />}
          {state.busy
            ? "Consultando…"
            : status?.env_override
              ? `${config.env} · ${ready ? "prioritaria" : "inválida"}`
              : !known
                ? "Llavero no disponible"
                : stored
                  ? "Guardada en el Llavero"
                  : "Sin configurar"}
        </span>
        <button
          type="button"
          title={`Actualizar estado de ${config.name}`}
          disabled={busy}
          onClick={() => execute(config.read)}
        >
          <RefreshCw />
        </button>
        {stored && (
          <button
            type="button"
            disabled={busy || !known}
            title={`Eliminar clave local de ${config.name}`}
            onClick={() => {
              if (
                window.confirm(
                  `¿Eliminar la clave de ${config.name} del Llavero? No se cambia la variable de entorno.`,
                )
              )
                void execute(config.remove);
            }}
          >
            <Trash2 />
          </button>
        )}
      </div>
      {(state.error || status?.keychain_error) && (
        <p role="alert">{state.error || status?.keychain_error}</p>
      )}
    </section>
  );
}

function VoiceSettings() {
  const { playing, listen, message, notify } = useSpeech(
    "Hello! This is how your suggestions will sound.",
  );
  return (
    <section className="setting-card">
      <div className="row">
        <Volume2 />
        <h2>Voz en inglés</h2>
      </div>
      <p>
        En Accesibilidad → Leer y hablar (o Contenido leído) → Voz del sistema, selecciona
        Administrar voces. Descarga una voz en inglés y vuelve a probar.
      </p>
      <div className="row voice-actions">
        <button type="button" className="outline" onClick={listen}>
          {playing ? "Detener" : "Probar voz"}
        </button>
        <button
          type="button"
          className="outline"
          onClick={async () => {
            try {
              await invoke("open_voice_settings");
            } catch {
              notify("Abre Ajustes del Sistema → Accesibilidad en tu Mac.");
            }
          }}
        >
          Abrir voces de macOS
        </button>
      </div>
      <p role="status">{message}</p>
    </section>
  );
}

export function Settings({
  prefs,
  save,
  audio,
  saving,
  setSaving,
}: {
  saving: boolean;
  setSaving: (saving: boolean) => void;
  prefs: Preferences;
  save: (next: Preferences) => boolean;
  audio: AudioControls;
}) {
  const [draft, edit] = useState(prefs);
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileStatus, setProfileStatus] = useState("");
  const [message, notify] = useState("");
  const deepgram = useCredential("deepgram");
  const openai = useCredential("openai");
  const locked = saving || sources.some((id) => audio.info(id).running);
  const ready =
    (!draft.deepgram || deepgram.ready) &&
    (!draft.openai || openai.ready) &&
    sources.every((id) => {
      if (!draft[id]) return true;
      const { list } = audio.info(id);
      const selected = draft[`${id}Device`] || list?.initial;
      return (
        !list?.error &&
        list?.devices.some((device) => device.id === selected && !device.unavailable)
      );
    });
  async function submit() {
    setSaving(true);
    try {
      if (!(await deepgram.commit()) || !(await openai.commit())) {
        notify("Revisa las claves antes de continuar.");
        return;
      }
      notify(save(draft) ? "Cambios guardados" : "No se guardaron las preferencias en este Mac.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <form
      className="settings"
      onChange={() => notify("")}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="section-heading intro">
        <Gear />
        <div className="grow">
          <h1>Configuración</h1>
          <p>Configura los servicios de IA y el audio para tu experiencia en vivo</p>
          {profileStatus && <p role="status">{profileStatus}</p>}
        </div>
        <button
          type="button"
          className="outline"
          disabled={saving}
          onClick={() => setProfileOpen(true)}
        >
          <UserRound /> Mi perfil
        </button>
      </div>
      {profileOpen && (
        <ProfileEditor
          enabled={prefs.useProfile}
          close={() => setProfileOpen(false)}
          saved={(useProfile, message) => {
            edit({ ...draft, useProfile });
            setProfileStatus(
              save({ ...prefs, useProfile })
                ? message
                : "No se guardó la preferencia de uso del perfil.",
            );
          }}
        />
      )}
      <div className="section-heading">
        <Layers />
        <div>
          <h2>Servicios de IA</h2>
          <p>Conecta las APIs que utiliza Fluent Copilot</p>
        </div>
      </div>
      <div className="pair">
        {[deepgram, openai].map((service) => (
          <ServiceCard
            key={service.id}
            service={service}
            checked={draft[service.id]}
            locked={locked}
            onToggle={() => {
              notify("");
              edit({ ...draft, [service.id]: !draft[service.id] });
            }}
          />
        ))}
      </div>
      <div className="section-heading divided">
        <Mic />
        <div>
          <h2>Captura de audio</h2>
          <p>Selecciona las fuentes que podrás iniciar desde Live Session</p>
        </div>
      </div>
      <div className="pair">
        {sources.map((id) => {
          const { list, refresh, current } = audio.info(id);
          const field = `${id}Device` as const;
          const selected = draft[field] || list?.initial || "";
          const device = list?.devices.find((d) => d.id === selected);
          return (
            <section key={id} className="setting-card">
              <div className="card-heading">
                <span className="brand">{id === "mic" ? <Mic /> : <Monitor />}</span>
                <div>
                  <h3>{names[id]}</h3>
                  <p>
                    {id === "mic"
                      ? "Captura tu voz para transcripción y práctica"
                      : "Captura todas las apps de la salida seleccionada"}
                  </p>
                </div>
                <Switch
                  label={`Habilitar ${names[id]}`}
                  disabled={locked}
                  checked={draft[id]}
                  change={() => {
                    notify("");
                    edit({ ...draft, [id]: !draft[id] });
                  }}
                />
              </div>
              <label htmlFor={id}>
                {id === "mic" ? "Dispositivo" : "Fuente"}
                <button
                  disabled={locked}
                  type="button"
                  title="Actualizar dispositivos"
                  onClick={refresh}
                >
                  <RefreshCw size={15} />
                </button>
              </label>
              <div className="field">
                <select
                  id={id}
                  value={selected}
                  disabled={locked || !list?.devices.length}
                  onChange={(event) => edit({ ...draft, [field]: event.currentTarget.value })}
                >
                  {!device && (
                    <option value={selected} disabled>
                      {list === undefined
                        ? "Buscando…"
                        : selected
                          ? "Dispositivo no disponible"
                          : "Selecciona un dispositivo"}
                    </option>
                  )}
                  {list?.devices.map((d) => (
                    <option key={d.id} value={d.id} disabled={!!d.unavailable}>
                      {d.name}
                      {d.is_default ? " (Predeterminado)" : ""}
                      {d.unavailable ? " · No compatible" : ""}
                    </option>
                  ))}
                </select>
                <ChevronDown />
              </div>
              {(list === null || list?.error || device?.unavailable) && (
                <p role="alert">
                  {list?.error ||
                    device?.unavailable ||
                    "No se pudieron consultar los dispositivos."}
                </p>
              )}
              {current?.meter.rate ? (
                <small>
                  <AudioLines size={14} /> {current.meter.rate} Hz · {current.meter.channels}{" "}
                  canales · {current.meter.dropped} descartados
                </small>
              ) : null}
            </section>
          );
        })}
      </div>
      <VoiceSettings />
      <footer className="settings-footer">
        <div className="summary">
          {ready && <Check />}
          <div role="status">
            <strong>
              {message ||
                (saving
                  ? "Guardando…"
                  : locked
                    ? "Sesión en curso"
                    : ready
                      ? "Configuración lista"
                      : "Configuración pendiente")}
            </strong>
            <p>
              {locked
                ? "Detén la captura para cambiar los servicios."
                : "Las claves se guardan en el Llavero de macOS."}
            </p>
          </div>
        </div>
        <button
          type="button"
          className="outline"
          disabled={locked}
          onClick={() => {
            deepgram.clear();
            openai.clear();
            edit({
              ...defaults,
              opacity: prefs.opacity,
              language: prefs.language,
              useProfile: prefs.useProfile,
            });
            notify("Servicios y dispositivos restablecidos · claves conservadas");
          }}
        >
          Restablecer
        </button>
        <button
          className="primary"
          type="submit"
          disabled={locked || deepgram.state.busy || openai.state.busy}
        >
          <Check /> {saving ? "Guardando…" : "Guardar cambios"}
        </button>
      </footer>
    </form>
  );
}
