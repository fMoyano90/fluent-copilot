import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  audioStatus,
  latestMeters,
  type Meter,
  type Meters,
  microphoneInputs,
  permissions,
  phases,
  type Source,
  setCapture,
  systemOutputs,
} from "./audio";
import "./audio.css";

const sources = [
  { id: "mic", name: "Microphone", kind: "input" },
  { id: "system", name: "System audio", kind: "output" },
] as const;

async function listDevices(source: Source) {
  if (source === "system") {
    const devices = await systemOutputs();
    return {
      devices,
      initial: devices.find((d) => d.is_default)?.id,
      allowed: true,
      hint: "Captures all apps playing on this output. macOS may ask for system audio access when you start.",
    };
  }
  const { devices, permission } = await microphoneInputs();
  return {
    devices: devices.map((d) => ({ ...d, is_default: false, unavailable: null })),
    initial: devices[0]?.id,
    allowed: permission === "authorized" || permission === "undetermined",
    hint: permissions[permission],
  };
}

function useDevices(source: Source, meter?: Meter) {
  const [list, setList] = useState<Awaited<ReturnType<typeof listDevices>> | null>();
  const [selection, setSelection] = useState("");
  const request = useRef(0);
  const phase = meter?.phase;
  const active = !!phase && phase !== "idle" && phase !== "failed";
  const selected = (active && (meter?.input ?? meter?.output)) || selection;
  const device = list?.devices.find((d) => d.id === selected);
  const refresh = useCallback(async () => {
    const current = ++request.current;
    try {
      const next = await listDevices(source);
      if (current !== request.current) return;
      setList(next);
      setSelection((previous) => previous || next.initial || "");
    } catch {
      if (current === request.current) setList(null);
    }
  }, [source]);
  useEffect(() => {
    if (!phase || phase === "starting" || phase === "stopping") return;
    refresh();
    return () => {
      request.current++;
    };
  }, [refresh, phase]);
  return {
    list,
    selected,
    device,
    active,
    refresh,
    setSelection,
    canStart: device?.unavailable === null && list?.allowed,
  };
}

export function AudioTest() {
  const [meters, setMeters] = useState<Meters>();
  const [unavailable, setUnavailable] = useState(false);
  const [pending, setPending] = useState<Source>();
  const devices = {
    mic: useDevices("mic", meters?.[0]),
    system: useDevices("system", meters?.[1]),
  };
  const [pinned, setPinned] = useState(false);
  const [pinError, setPinError] = useState(false);
  const shouldListen =
    unavailable || !meters || meters.some((m) => m.phase !== "idle" && m.phase !== "failed");

  useEffect(() => {
    if (!shouldListen) return;
    let cancelled = false;
    let timer: number;
    async function refresh(wait: boolean) {
      try {
        const next = await audioStatus(wait);
        if (cancelled) return;
        setMeters((previous) => latestMeters(previous, next));
        setUnavailable(false);
        timer = window.setTimeout(() => refresh(true), 0);
      } catch {
        if (cancelled) return;
        setUnavailable(true);
        timer = window.setTimeout(() => refresh(false), 500);
      }
    }
    refresh(false);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [shouldListen]);

  async function change(source: Source, active: boolean) {
    setPending(source);
    try {
      await setCapture(source, active, devices[source].selected);
      const next = await audioStatus();
      setMeters((previous) => latestMeters(previous, next));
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
      {sources.map(({ id, name, kind }, index) => {
        const m = meters?.[index];
        const { list, selected, device, active, refresh, setSelection, canStart } = devices[id];
        const percent = unavailable ? 0 : Math.round((m?.peak ?? 0) * 1000) / 10;
        return (
          <fieldset key={id}>
            <legend>{name}</legend>
            <label htmlFor={id}>{id === "mic" ? "Input" : "Output"} device </label>
            <select
              id={id}
              disabled={active || !!pending || !list?.devices.length}
              value={selected}
              onChange={(event) => setSelection(event.target.value)}
            >
              {!device && (
                <option value={selected} disabled>
                  {list === undefined
                    ? "Checking devices…"
                    : selected
                      ? "Selected device unavailable"
                      : list?.devices.length
                        ? `Choose an ${kind}`
                        : `No ${kind} available`}
                </option>
              )}
              {list?.devices.map((d) => (
                <option key={d.id} value={d.id} disabled={d.unavailable !== null}>
                  {d.name}
                  {d.is_default && !active ? " (default)" : ""}
                  {d.unavailable ? " — unsupported" : ""}
                </option>
              ))}
            </select>
            <button type="button" disabled={active || !!pending} onClick={refresh}>
              Refresh {kind}s
            </button>
            <p role="status">
              {list
                ? (device?.unavailable ?? list.hint)
                : list === null
                  ? `Could not check ${kind}s. Refresh to retry.`
                  : "Checking devices…"}
            </p>
            <p role="status">
              {unavailable ? "Status unknown" : m ? phases[m.phase] : "Checking…"} {m?.error}
              {!unavailable &&
                m?.phase === "running" &&
                (m.signal_seen
                  ? m.peak > 0
                    ? " · Signal observed"
                    : " · Signal observed earlier"
                  : id === "mic"
                    ? " · Waiting for sound"
                    : " · No signal yet. Check playback and Screen & System Audio Recording access.")}
            </p>
            <button
              type="button"
              disabled={
                !!pending ||
                (!active && (unavailable || !m || !canStart)) ||
                m?.phase === "stopping"
              }
              onClick={() => change(id, !active)}
            >
              {pending === id ? "Updating…" : `${active ? "Stop" : "Start"} ${name.toLowerCase()}`}
            </button>
            <meter aria-label={`${name} peak`} max={100} value={percent} /> {percent}%
            {m && m.rate > 0 && (
              <p>
                {m.rate} Hz · {m.channels} ch · f32 · {(m.elapsed_ms / 1000).toFixed(1)} s ·{" "}
                {m.frames} frames · {m.dropped} dropped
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
