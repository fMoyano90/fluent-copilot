import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  audioStatus,
  type Inputs,
  type Meter,
  microphoneInputs,
  permissions,
  phases,
  type Source,
  setCapture,
} from "./audio";
import "./audio.css";

const sources = [
  { id: "mic", name: "Microphone", detail: "" },
  {
    id: "system",
    name: "System audio",
    detail: "All apps on default output · System audio access",
  },
] as const;

export function AudioTest() {
  const [meters, setMeters] = useState<[Meter, Meter]>();
  const [unavailable, setUnavailable] = useState(false);
  const [pending, setPending] = useState<Source>();
  const [inputs, setInputs] = useState<Inputs | null>();
  const [selection, setSelection] = useState("");
  const request = useRef(0);
  const micPhase = meters?.[0].phase;
  const micActive = !!micPhase && micPhase !== "idle" && micPhase !== "failed";
  const input = (micActive && meters?.[0].input) || selection;
  const connected = inputs?.devices.some((device) => device.id === input);
  const canStart =
    connected && (inputs?.permission === "authorized" || inputs?.permission === "undetermined");
  const refreshInputs = useCallback(async () => {
    const current = ++request.current;
    try {
      const next = await microphoneInputs();
      if (current !== request.current) return;
      setInputs(next);
      setSelection((previous) => previous || next.devices[0]?.id || "");
    } catch {
      if (current === request.current) setInputs(null);
    }
  }, []);
  useEffect(() => {
    if (!micPhase || micPhase === "starting" || micPhase === "stopping") return;
    refreshInputs();
    return () => {
      request.current++;
    };
  }, [refreshInputs, micPhase]);
  const [pinned, setPinned] = useState(false);
  const [pinError, setPinError] = useState(false);
  const shouldPoll =
    !pending &&
    (unavailable || !meters || meters.some((m) => m.phase !== "idle" && m.phase !== "failed"));

  useEffect(() => {
    if (!shouldPoll) return;
    let cancelled = false;
    let timer: number;
    async function refresh() {
      try {
        const next = await audioStatus();
        if (cancelled) return;
        setMeters(next);
        setUnavailable(false);
      } catch {
        if (cancelled) return;
        setUnavailable(true);
      }
      timer = window.setTimeout(refresh, 150);
    }
    refresh();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [shouldPoll]);

  async function change(source: Source, active: boolean) {
    setPending(source);
    try {
      await setCapture(source, active, input);
      setMeters(await audioStatus());
      setUnavailable(false);
    } catch {
      setUnavailable(true);
    } finally {
      setPending(undefined);
    }
  }

  async function togglePin() {
    try {
      await getCurrentWindow().setAlwaysOnTop(!pinned);
      setPinned(!pinned);
      setPinError(false);
    } catch {
      setPinError(true);
    }
  }

  return (
    <section aria-label="Local audio capture">
      <h2>Local audio capture</h2>
      <p>Use headphones and authorized audio only. No audio is saved or sent.</p>
      {unavailable && (
        <p role="alert">
          Audio controls unavailable. Capture may still be active. Quit with Command-Q.
        </p>
      )}
      {sources.map(({ id, name, detail }, index) => {
        const m = meters?.[index];
        const active = !!m && m.phase !== "idle" && m.phase !== "failed";
        const percent = unavailable ? 0 : Math.round((m?.peak ?? 0) * 1000) / 10;
        return (
          <fieldset key={id}>
            <legend>{name}</legend>
            {id === "mic" ? (
              <>
                <label htmlFor="microphone">Input device </label>
                <select
                  id="microphone"
                  disabled={active || !!pending || !inputs?.devices.length}
                  value={input}
                  onChange={(event) => setSelection(event.target.value)}
                >
                  {!connected && (
                    <option value={input} disabled>
                      {inputs === undefined
                        ? "Checking devices…"
                        : input
                          ? "Selected device unavailable"
                          : "No input available"}
                    </option>
                  )}
                  {inputs?.devices.map((device) => (
                    <option key={device.id} value={device.id}>
                      {device.name}
                    </option>
                  ))}
                </select>
                <button type="button" disabled={active || !!pending} onClick={refreshInputs}>
                  Refresh inputs
                </button>
                <p role="status">
                  {inputs
                    ? permissions[inputs.permission]
                    : inputs === null
                      ? "Could not check inputs. Refresh to retry."
                      : "Checking access…"}
                </p>
              </>
            ) : (
              <div>{detail} · Experimental</div>
            )}
            <p role="status">
              {unavailable ? "Status unknown" : m ? phases[m.phase] : "Checking…"} {m?.error}
              {!unavailable &&
                m?.phase === "running" &&
                (m.signal_seen
                  ? " · Signal observed"
                  : id === "mic"
                    ? " · Waiting for sound"
                    : " · No signal yet. Permission unconfirmed.")}
            </p>
            <button
              type="button"
              disabled={
                !!pending ||
                (!active && (unavailable || !m || (id === "mic" && !canStart))) ||
                m?.phase === "stopping"
              }
              onClick={() => change(id, !active)}
            >
              {pending === id ? "Updating…" : `${active ? "Stop" : "Start"} ${name.toLowerCase()}`}
            </button>
            <meter aria-label={`${name} peak`} max={100} value={percent} /> {percent}%
            {m && m.rate > 0 && (
              <p>
                {m.rate} Hz · {m.channels} ch · f32 · {m.frames} frames · {m.dropped} dropped
              </p>
            )}
          </fieldset>
        );
      })}
      <button type="button" aria-pressed={pinned} onClick={togglePin}>
        Always on top: {pinned ? "on" : "off"}
      </button>
      {pinError && <p role="alert">Could not change window position.</p>}
    </section>
  );
}
