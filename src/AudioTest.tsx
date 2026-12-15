import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  audioStatus,
  latestSources,
  type Meter,
  microphoneInputs,
  permissions,
  phases,
  type Source,
  type Sources,
  setCapture,
  systemOutputs,
  transcriptionPhases,
  watchAudio,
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
  const [status, setStatus] = useState<Sources>();
  const [transcribeIntent, setTranscribeIntent] = useState<Record<Source, boolean>>({
    mic: false,
    system: false,
  });
  const [unavailable, setUnavailable] = useState(false);
  const [controlError, setControlError] = useState<string>();
  const [pending, setPending] = useState<Source>();
  const devices = {
    mic: useDevices("mic", status?.[0].meter),
    system: useDevices("system", status?.[1].meter),
  };
  const [pinned, setPinned] = useState(false);
  const [pinError, setPinError] = useState(false);
  const clearIntent = useCallback((source: Source) => {
    setTranscribeIntent((previous) =>
      previous[source] ? { ...previous, [source]: false } : previous,
    );
  }, []);
  const shouldListen =
    unavailable ||
    !status ||
    status.some(
      ({ meter, transcription }) =>
        (meter.phase !== "idle" && meter.phase !== "failed") ||
        (transcription.phase !== "off" && transcription.phase !== "failed"),
    );

  useEffect(() => {
    if (!shouldListen) return;
    return watchAudio((next) => {
      if (next) {
        setStatus((previous) => latestSources(previous, next));
        setUnavailable(false);
      } else {
        setUnavailable(true);
      }
    });
  }, [shouldListen]);

  async function change(source: Source, active: boolean) {
    const intended = active ? transcribeIntent[source] : false;
    clearIntent(source);
    setPending(source);
    try {
      await setCapture(source, active, devices[source].selected, intended);
      const next = await audioStatus();
      setStatus((previous) => latestSources(previous, next));
      setUnavailable(false);
      setControlError(undefined);
    } catch (error) {
      setControlError(
        typeof error === "string" ? error : "Could not update audio capture controls.",
      );
      try {
        const next = await audioStatus();
        setStatus((previous) => latestSources(previous, next));
        setUnavailable(false);
      } catch {
        setUnavailable(true);
      }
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
    <section aria-label="Audio capture and transcription">
      <h2>Audio capture</h2>
      <p>
        Use headphones and authorized audio only. No audio is recorded or saved. A source stays
        local and meter-only unless you enable its Deepgram transcription opt-in before starting
        it.
      </p>
      {unavailable && (
        <p role="alert">
          Audio controls unavailable. Capture may still be active. Quit with Command-Q.
        </p>
      )}
      {controlError && <p role="alert">{controlError}</p>}
      {sources.map(({ id, name, kind }, index) => {
        const current = status?.[index];
        const m = current?.meter;
        const t = current?.transcription;
        const { list, selected, device, active, refresh, setSelection, canStart } = devices[id];
        const percent = unavailable ? 0 : Math.round((m?.peak ?? 0) * 1000) / 10;
        const remoteActive =
          !!t && (t.phase === "connecting" || t.phase === "listening" || t.phase === "reconnecting");
        const checkboxChecked = active ? remoteActive : transcribeIntent[id];
        return (
          <fieldset key={id}>
            <legend>{name}</legend>
            <label htmlFor={id}>{id === "mic" ? "Input" : "Output"} device </label>
            <select
              id={id}
              disabled={active || !!pending || !list?.devices.length}
              value={selected}
              onChange={(event) => {
                setSelection(event.target.value);
                clearIntent(id);
              }}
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
            <button
              type="button"
              disabled={active || !!pending}
              onClick={() => {
                clearIntent(id);
                refresh();
              }}
            >
              Refresh {kind}s
            </button>
            <p role="status">
              {list
                ? (device?.unavailable ?? list.hint)
                : list === null
                  ? `Could not check ${kind}s. Refresh to retry.`
                  : "Checking devices…"}
            </p>
            <p>
              <label>
                <input
                  type="checkbox"
                  checked={checkboxChecked}
                  disabled={active || !!pending || !device}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    setTranscribeIntent((previous) => ({
                      ...previous,
                      [id]: checked,
                    }));
                  }}
                />
                Transcribe {name.toLowerCase()} with Deepgram (English)
              </label>
            </p>
            <p>
              Off by default. When enabled, starting this source streams its audio off-device to
              Deepgram at api.deepgram.com for live English transcription; model-improvement
              opt-out is requested. Your Deepgram account's processing and retention terms apply.
              No audio or transcript is recorded or saved by this app. Requires DEEPGRAM_API_KEY
              in the environment.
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
            <p
              role="status"
              className={remoteActive ? "remote-active" : undefined}
            >
              {unavailable
                ? "Transcription status unknown"
                : t
                  ? `Transcription: ${transcriptionPhases[t.phase]}`
                  : "Transcription: Checking…"}
              {!unavailable && t?.phase === "reconnecting" && ` · Attempt ${t.reconnects}`}
              {!unavailable && t?.error && ` · ${t.error}`}
              {!unavailable &&
                t &&
                t.latency_ms !== null &&
                ` · Transcript lag (interim): ${t.latency_ms} ms`}
              {!unavailable &&
                t &&
                t.dropped_frames > 0 &&
                ` · ${t.dropped_frames} frames dropped before transcription`}
            </p>
            {t && (t.partial || t.finals.length > 0) && (
              <div className="transcript">
                {t.partial && (
                  <p>
                    <strong>Partial:</strong> {t.partial}
                  </p>
                )}
                {t.finals.length > 0 && (
                  <ol aria-label={`${name} finalized transcript`}>
                    {t.finals.map((segment) => (
                      <li key={segment.id}>{segment.text}</li>
                    ))}
                  </ol>
                )}
              </div>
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
