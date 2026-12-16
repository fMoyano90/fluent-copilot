import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  AudioLines,
  Blend,
  CircleStop,
  MessageCircleMore,
  Pin,
  Settings as Gear,
} from "lucide-react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { LiveSession } from "./LiveSession";
import { CaptureIndicators } from "./SessionControls";
import { Settings } from "./Settings";
import { names, type Preferences, preferenceKey, readPreferences, sources } from "./session";
import { useAudio } from "./useAudio";
import { appVersion } from "./version";
import "./audio.css";

function App() {
  const [settings, setSettings] = useState(false);
  const [saving, setSaving] = useState(false);
  const [prefs, setPrefs] = useState(readPreferences);
  const [pinned, pin] = useState(false);
  const [notice, setNotice] = useState("");
  const [version, setVersion] = useState("");
  const audio = useAudio(prefs);
  const running = sources.filter((id) => audio.info(id).running);
  useEffect(() => {
    appVersion().then(setVersion, () => setVersion("Versión no disponible"));
    getCurrentWindow()
      .isAlwaysOnTop()
      .then(pin, () => pin(false));
  }, []);
  useEffect(() => {
    document.documentElement.style.setProperty("--opacity", String(prefs.opacity / 100));
  }, [prefs.opacity]);
  function save(next: Preferences) {
    setPrefs(next);
    try {
      localStorage.setItem(preferenceKey, JSON.stringify(next));
      return true;
    } catch {
      return false;
    }
  }
  async function togglePin() {
    try {
      await getCurrentWindow().setAlwaysOnTop(!pinned);
      pin(!pinned);
      setNotice("");
    } catch {
      setNotice("No se pudo fijar la ventana.");
    }
  }
  return (
    <>
      <header data-tauri-drag-region="">
        <div className="wordmark" title={version}>
          <AudioLines /> Fluent Copilot
        </div>
        {running.length > 0 && (
          <button
            type="button"
            className="stop"
            onClick={() => {
              for (const id of running) void audio.change(id, false);
            }}
            title={running.map((id) => names[id]).join(", ")}
          >
            <CircleStop /> Detener
          </button>
        )}
        <label className="opacity" title={`Opacidad del fondo: ${prefs.opacity}%`}>
          <Blend />
          <input
            aria-label="Opacidad del fondo"
            disabled={saving}
            type="range"
            min="8"
            max="100"
            value={prefs.opacity}
            onChange={(event) => save({ ...prefs, opacity: event.currentTarget.valueAsNumber })}
          />
        </label>
        <button type="button" title="Siempre encima" aria-pressed={pinned} onClick={togglePin}>
          <Pin />
        </button>
      </header>
      <nav aria-label="Secciones">
        <button
          type="button"
          aria-current={!settings ? "page" : undefined}
          disabled={saving}
          onClick={() => setSettings(false)}
        >
          <MessageCircleMore />
          Live Session
        </button>
        <button
          type="button"
          aria-current={settings ? "page" : undefined}
          onClick={() => setSettings(true)}
        >
          <Gear />
          Configuración
        </button>
        <CaptureIndicators audio={audio} />
      </nav>
      <main className={settings ? undefined : "meeting"}>
        {(notice || audio.unavailable) && (
          <p role="alert">
            {audio.unavailable
              ? "No se puede verificar la captura. Si sigue activa, cierra la app con ⌘Q."
              : notice}
          </p>
        )}
        <div hidden={settings}>
          <LiveSession
            audio={audio}
            prefs={prefs}
            save={save}
            settings={settings}
            configure={() => setSettings(true)}
          />
        </div>
        {settings && (
          <Settings
            audio={audio}
            prefs={prefs}
            saving={saving}
            setSaving={setSaving}
            save={(next) => save({ ...next, opacity: prefs.opacity })}
          />
        )}
      </main>
    </>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing app root");
createRoot(root).render(<App />);
