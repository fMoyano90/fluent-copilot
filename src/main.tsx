import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  AudioLines,
  Blend,
  CircleStop,
  GraduationCap,
  MessageCircleMore,
  Pin,
  Settings as Gear,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Coach } from "./CoachPanel";
import { LiveSession } from "./LiveSession";
import { CaptureIndicators } from "./SessionControls";
import { Settings } from "./Settings";
import { names, type Preferences, preferenceKey, readPreferences, sources } from "./session";
import { useAudio } from "./useAudio";
import { appVersion } from "./version";
import "./audio.css";

type View = "session" | "coach" | "settings";

function App() {
  const [view, setView] = useState<View>("session");
  const settings = view === "settings";
  const coach = view === "coach";
  const [saving, setSaving] = useState(false);
  const [prefs, setPrefs] = useState(readPreferences);
  const [pinned, pin] = useState(false);
  const [notice, setNotice] = useState("");
  const [version, setVersion] = useState("");
  const [coachMicSessions, setCoachMicSessions] = useState<number[]>([]);
  const audio = useAudio(prefs);
  const recordCoachMicSession = useCallback((sessionId: number) => {
    setCoachMicSessions((prev) => (prev.includes(sessionId) ? prev : [...prev, sessionId]));
  }, []);
  const running = sources.filter((id) => audio.info(id).running);
  useEffect(() => {
    appVersion().then(setVersion, () => setVersion("Versión no disponible"));
    try {
      getCurrentWindow()
        .isAlwaysOnTop()
        .then(pin, () => pin(false));
    } catch {
      pin(false);
    }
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
          aria-current={view === "session" ? "page" : undefined}
          disabled={saving}
          onClick={() => setView("session")}
        >
          <MessageCircleMore />
          Live Session
        </button>
        <button
          type="button"
          aria-current={coach ? "page" : undefined}
          disabled={saving}
          onClick={() => setView("coach")}
        >
          <GraduationCap />
          Coach
        </button>
        <button
          type="button"
          aria-current={settings ? "page" : undefined}
          onClick={() => setView("settings")}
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
        <div hidden={view !== "session"}>
          <LiveSession
            audio={audio}
            prefs={prefs}
            save={save}
            settings={view !== "session"}
            ignoredMicSessions={coachMicSessions}
            configure={() => setView("settings")}
          />
        </div>
        <div hidden={!coach} className="coach-host">
          <Coach
            audio={audio}
            prefs={prefs}
            active={coach}
            onCoachMicSession={recordCoachMicSession}
            configure={() => setView("settings")}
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
