import { getCurrentWindow } from "@tauri-apps/api/window";
import type { FormEvent } from "react";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  credentialErrorMessage,
  credentialStateReducer,
  credentialStatus,
  credentialStatusTexts,
  deleteDeepgramKey,
  initialCredentialState,
  isCredentialPresenceKnown,
  saveDeepgramKey,
} from "./credentials";
import {
  applyCaptureChange,
  beginSourceRequest,
  captureControlMode,
  clearConsent,
  type ConsentState,
  consumeConsent,
  controlErrorMessage,
  createRequestTracker,
  displayedConsent,
  finishSourceRequest,
  initialConsent,
  initialPending,
  isRemoteTranscription,
  latestSources,
  type Meter,
  microphoneInputs,
  permissions,
  phases,
  requestIsCurrent,
  type Source,
  type Sources,
  setConsent,
  setSourcePending,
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
  const [consent, setConsentState] = useState<ConsentState>(initialConsent);
  const [unavailable, setUnavailable] = useState(false);
  const [controlError, setControlError] = useState<string>();
  const [pending, setPending] = useState(initialPending);
  const requestTracker = useRef(createRequestTracker());
  const devices = {
    mic: useDevices("mic", status?.[0].meter),
    system: useDevices("system", status?.[1].meter),
  };
  const [pinned, setPinned] = useState(false);
  const [pinError, setPinError] = useState(false);
  const clearIntent = useCallback((source: Source) => {
    setConsentState((previous) => clearConsent(previous, source));
  }, []);
  const [credentialState, dispatchCredential] = useReducer(
    credentialStateReducer,
    initialCredentialState,
  );
  const credential = credentialState.status;
  const credentialError = credentialState.error;
  const credentialBusy = credentialState.busy;
  const keyInput = useRef<HTMLInputElement>(null);
  const refreshCredential = useCallback(async () => {
    dispatchCredential({ type: "begin" });
    try {
      dispatchCredential({ type: "success", status: await credentialStatus() });
    } catch (error) {
      dispatchCredential({ type: "failure", error: credentialErrorMessage(error) });
    }
  }, []);
  useEffect(() => {
    refreshCredential();
    return () => {
      if (keyInput.current) keyInput.current.value = "";
    };
  }, [refreshCredential]);
  const keychainKnown = isCredentialPresenceKnown(credential);
  const keychainUnknown = !credentialBusy && !keychainKnown;
  async function saveCredential(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = keyInput.current;
    const value = input?.value ?? "";
    if (input) input.value = "";
    if (!keychainKnown) {
      dispatchCredential({
        type: "reject",
        error: "Credential status is unavailable. Refresh credential status before saving.",
      });
      return;
    }
    if (!value.trim()) {
      dispatchCredential({ type: "reject", error: "Enter a Deepgram API key to save." });
      return;
    }
    dispatchCredential({ type: "begin" });
    try {
      dispatchCredential({ type: "success", status: await saveDeepgramKey(value) });
    } catch (error) {
      dispatchCredential({ type: "failure", error: credentialErrorMessage(error) });
    }
  }
  async function deleteCredential() {
    if (keyInput.current) keyInput.current.value = "";
    if (!keychainKnown || !credential?.keychain_stored) {
      dispatchCredential({
        type: "reject",
        error: "Keychain state is unavailable. Refresh credential status before deleting.",
      });
      return;
    }
    dispatchCredential({ type: "begin" });
    try {
      dispatchCredential({ type: "success", status: await deleteDeepgramKey() });
    } catch (error) {
      dispatchCredential({ type: "failure", error: credentialErrorMessage(error) });
    }
  }
  const credentialTexts = credential ? credentialStatusTexts(credential) : undefined;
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

  async function runRequest(source: Source, operation: "start" | "stop") {
    const tracker = requestTracker.current;
    const active = devices[source].active;
    if (operation === "start" && active) return;
    if (operation === "stop" && !active && tracker.pending[source] !== "start") return;
    const token = beginSourceRequest(tracker, source, operation);
    if (token === null) return;
    let intended = false;
    if (operation === "start") {
      const consumed = consumeConsent(consent, source, true);
      intended = consumed.intended;
      setConsentState(consumed.next);
    }
    setPending((previous) => setSourcePending(previous, source, operation));
    try {
      const outcome = await applyCaptureChange(
        source,
        operation === "start",
        devices[source].selected,
        intended,
      );
      if (!requestIsCurrent(tracker, source, token)) return;
      if (outcome.sources) {
        const sources = outcome.sources;
        setStatus((previous) => latestSources(previous, sources));
      }
      setUnavailable(outcome.unavailable);
      setControlError(outcome.error);
    } catch (error) {
      if (!requestIsCurrent(tracker, source, token)) return;
      setUnavailable(true);
      setControlError(controlErrorMessage(error));
    } finally {
      if (requestIsCurrent(tracker, source, token)) {
        finishSourceRequest(tracker, source, token);
        setPending((previous) => setSourcePending(previous, source, null));
      }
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
        it; local meter-only capture never reads a key.
      </p>
      {unavailable && (
        <p role="alert">
          Audio controls unavailable. Capture may still be active. Quit with Command-Q.
        </p>
      )}
      {controlError && <p role="alert">{controlError}</p>}
      <fieldset>
        <legend>Deepgram credential</legend>
        <p role="status">
          {credentialTexts
            ? credentialTexts.source
            : credentialError
              ? "Credential status unavailable."
              : "Checking macOS Keychain credential status…"}
        </p>
        {credentialTexts && (
          <>
            <p>{credentialTexts.environment}</p>
            <p>{credentialTexts.keychain}</p>
          </>
        )}
        {credentialError && <p role="alert">{credentialError}</p>}
        {keychainUnknown && (
          <p>
            macOS Keychain credential presence is unknown. Saving and deleting are disabled so an
            existing entry cannot be overwritten silently; resolve Keychain access and refresh
            credential status first.
          </p>
        )}
        <form onSubmit={saveCredential}>
          <p>
            <label htmlFor="deepgram-key">Deepgram API key </label>
            <input
              id="deepgram-key"
              ref={keyInput}
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-describedby="deepgram-key-help"
              disabled={credentialBusy || keychainUnknown}
            />
          </p>
          <p id="deepgram-key-help">
            Ephemeral entry: the key is sent only to the native process for this action, stored only
            in this app's macOS Keychain entry, and never displayed again. The field clears after
            Save, Replace or Delete.
          </p>
          <button type="submit" disabled={credentialBusy || keychainUnknown}>
            {keychainUnknown
              ? "Keychain state unknown"
              : credential?.keychain_stored
                ? "Replace key in Keychain"
                : "Save key to Keychain"}
          </button>
        </form>
        <p>
          <button type="button" disabled={credentialBusy} onClick={refreshCredential}>
            Refresh credential status
          </button>{" "}
          <button
            type="button"
            disabled={credentialBusy || keychainUnknown || !credential?.keychain_stored}
            onClick={deleteCredential}
          >
            Delete key from Keychain
          </button>
        </p>
        <p>
          Deleting removes only this app's own Keychain entry. DEEPGRAM_API_KEY is never imported
          and remains an independent override if set. Credential status checks only whether this
          app's entry exists; it does not retrieve the saved key.
        </p>
      </fieldset>
      {sources.map(({ id, name, kind }, index) => {
        const current = status?.[index];
        const m = current?.meter;
        const t = current?.transcription;
        const { list, selected, device, active, refresh, setSelection, canStart } = devices[id];
        const buttonMode = captureControlMode(active, pending[id]);
        const percent = unavailable ? 0 : Math.round((m?.peak ?? 0) * 1000) / 10;
        const remoteActive = isRemoteTranscription(t);
        const checkboxChecked = displayedConsent(active, consent, id, t);
        return (
          <fieldset key={id}>
            <legend>{name}</legend>
            <label htmlFor={id}>{id === "mic" ? "Input" : "Output"} device </label>
            <select
              id={id}
              disabled={active || pending[id] !== null || !list?.devices.length}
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
              disabled={active || pending[id] !== null}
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
                  disabled={active || pending[id] !== null || !device}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    setConsentState((previous) => setConsent(previous, id, checked));
                  }}
                />
                Transcribe {name.toLowerCase()} with Deepgram (English)
              </label>
            </p>
            <p>
              Off by default. When enabled, starting this source streams its audio off-device to
              Deepgram at api.deepgram.com for live English transcription; model-improvement
              opt-out is requested. Your Deepgram account's processing and retention terms apply.
              No audio or transcript is recorded or saved by this app. Requires a Deepgram key
              saved in the macOS Keychain or a DEEPGRAM_API_KEY environment override.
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
                buttonMode === "busy" ||
                (buttonMode === "start" &&
                  (unavailable || !m || !canStart || m?.phase === "stopping")) ||
                (buttonMode === "stop" && active && m?.phase === "stopping")
              }
              onClick={() => runRequest(id, buttonMode === "stop" ? "stop" : "start")}
            >
              {buttonMode === "busy"
                ? "Updating…"
                : `${buttonMode === "stop" ? "Stop" : "Start"} ${name.toLowerCase()}`}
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
