import { getCurrentWindow } from "@tauri-apps/api/window";
import type { FormEvent } from "react";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { AssistancePanel, useAssistance } from "./AssistancePanel";
import {
  type CredentialStatus,
  credentialErrorMessage,
  credentialStateReducer,
  credentialStatus,
  credentialStatusTexts,
  deleteDeepgramKey,
  deleteOpenaiKey,
  initialCredentialState,
  isCredentialPresenceKnown,
  openaiCredentialErrorMessage,
  openaiCredentialStatus,
  openaiCredentialStatusTexts,
  saveDeepgramKey,
  saveOpenaiKey,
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
  displayedTranslateConsent,
  finishSourceRequest,
  initialConsent,
  initialPending,
  isRemoteTranscription,
  isRemoteTranslation,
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
  translationForSegment,
  translationPhases,
  transcriptionPhases,
  watchAudio,
} from "./audio";
import "./audio.css";

const sources = [
  { id: "mic", name: "Microphone", kind: "input" },
  { id: "system", name: "System audio", kind: "output" },
] as const;

interface CredentialConfig {
  id: "deepgram" | "openai";
  legend: string;
  keyLabel: string;
  missingKeyError: string;
  help: string;
  deleteHint: string;
  readStatus: () => Promise<CredentialStatus>;
  save: (key: string) => Promise<CredentialStatus>;
  remove: () => Promise<CredentialStatus>;
  errorMessage: (error: unknown) => string;
  statusTexts: (status: CredentialStatus) => {
    source: string;
    environment: string;
    keychain: string;
  };
}

const deepgramCredential: CredentialConfig = {
  id: "deepgram",
  legend: "Deepgram credential",
  keyLabel: "Deepgram API key",
  missingKeyError: "Enter a Deepgram API key to save.",
  help: "Ephemeral entry: the key is sent only to the native process for this action, stored only in this app's macOS Keychain entry, and never displayed again. The field clears after Save, Replace or Delete.",
  deleteHint:
    "Deleting removes only this app's own Keychain entry. DEEPGRAM_API_KEY is never imported and remains an independent override if set. Credential status checks only whether this app's entry exists; it does not retrieve the saved key.",
  readStatus: credentialStatus,
  save: saveDeepgramKey,
  remove: deleteDeepgramKey,
  errorMessage: credentialErrorMessage,
  statusTexts: credentialStatusTexts,
};

const openaiCredential: CredentialConfig = {
  id: "openai",
  legend: "OpenAI credential",
  keyLabel: "OpenAI API key",
  missingKeyError: "Enter an OpenAI API key to save.",
  help: "Ephemeral entry: the key is sent only to the native process for this action, stored only in this app's macOS Keychain entry, and never displayed again. The field clears after Save, Replace or Delete.",
  deleteHint:
    "Deleting removes only this app's own Keychain entry. OPENAI_API_KEY is never imported and remains an independent override if set. Credential status checks only whether this app's entry exists; it does not retrieve the saved key.",
  readStatus: openaiCredentialStatus,
  save: saveOpenaiKey,
  remove: deleteOpenaiKey,
  errorMessage: openaiCredentialErrorMessage,
  statusTexts: openaiCredentialStatusTexts,
};

function CredentialFieldset({ config }: { config: CredentialConfig }) {
  const { id, readStatus, save, remove, errorMessage, statusTexts, missingKeyError } = config;
  const [state, dispatch] = useReducer(credentialStateReducer, initialCredentialState);
  const credential = state.status;
  const credentialError = state.error;
  const credentialBusy = state.busy;
  const keyInput = useRef<HTMLInputElement>(null);
  const refreshCredential = useCallback(async () => {
    dispatch({ type: "begin" });
    try {
      dispatch({ type: "success", status: await readStatus() });
    } catch (error) {
      dispatch({ type: "failure", error: errorMessage(error) });
    }
  }, [readStatus, errorMessage]);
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
      dispatch({
        type: "reject",
        error: "Credential status is unavailable. Refresh credential status before saving.",
      });
      return;
    }
    if (!value.trim()) {
      dispatch({ type: "reject", error: missingKeyError });
      return;
    }
    dispatch({ type: "begin" });
    try {
      dispatch({ type: "success", status: await save(value) });
    } catch (error) {
      dispatch({ type: "failure", error: errorMessage(error) });
    }
  }
  async function deleteCredential() {
    if (keyInput.current) keyInput.current.value = "";
    if (!keychainKnown || !credential?.keychain_stored) {
      dispatch({
        type: "reject",
        error: "Keychain state is unavailable. Refresh credential status before deleting.",
      });
      return;
    }
    dispatch({ type: "begin" });
    try {
      dispatch({ type: "success", status: await remove() });
    } catch (error) {
      dispatch({ type: "failure", error: errorMessage(error) });
    }
  }
  const texts = credential ? statusTexts(credential) : undefined;
  const inputId = `${id}-key`;
  return (
    <fieldset>
      <legend>{config.legend}</legend>
      <p role="status">
        {texts
          ? texts.source
          : credentialError
            ? "Credential status unavailable."
            : "Checking macOS Keychain credential status…"}
      </p>
      {texts && (
        <>
          <p>{texts.environment}</p>
          <p>{texts.keychain}</p>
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
          <label htmlFor={inputId}>{config.keyLabel} </label>
          <input
            id={inputId}
            ref={keyInput}
            type="password"
            autoComplete="off"
            spellCheck={false}
            aria-describedby={`${inputId}-help`}
            disabled={credentialBusy || keychainUnknown}
          />
        </p>
        <p id={`${inputId}-help`}>{config.help}</p>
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
      <p>{config.deleteHint}</p>
    </fieldset>
  );
}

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
  const [translateConsent, setTranslateConsentState] = useState<ConsentState>(initialConsent);
  const assistance = useAssistance();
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
    setTranslateConsentState((previous) => clearConsent(previous, source));
  }, []);
  const shouldListen =
    unavailable ||
    !status ||
    status.some(
      ({ meter, transcription, translation }) =>
        (meter.phase !== "idle" && meter.phase !== "failed") ||
        (transcription.phase !== "off" && transcription.phase !== "failed") ||
        (translation.phase !== "off" && translation.phase !== "failed"),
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
    let intendedTranslate = false;
    if (operation === "start") {
      const consumed = consumeConsent(consent, source, true);
      intended = consumed.intended;
      setConsentState(consumed.next);
      const consumedTranslate = consumeConsent(translateConsent, source, intended);
      intendedTranslate = consumedTranslate.intended && intended;
      setTranslateConsentState(consumedTranslate.next);
    }
    setPending((previous) => setSourcePending(previous, source, operation));
    try {
      const outcome = await applyCaptureChange(
        source,
        operation === "start",
        devices[source].selected,
        intended,
        intendedTranslate,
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
    <section aria-label="Audio capture, transcription and manual assistance">
      <h2>Audio capture</h2>
      <p>
        Use headphones and authorized audio only. No audio is recorded or saved. A source stays
        local and meter-only unless you enable its Deepgram transcription opt-in before starting
        it; local meter-only capture never reads a key. Optional Spanish translation sends only
        finalized English transcript text to OpenAI after its own per-start opt-in.
      </p>
      {unavailable && (
        <p role="alert">
          Audio controls unavailable. Capture may still be active. Quit with Command-Q.
        </p>
      )}
      {controlError && <p role="alert">{controlError}</p>}
      <CredentialFieldset config={deepgramCredential} />
      <CredentialFieldset config={openaiCredential} />
      {sources.map(({ id, name, kind }, index) => {
        const current = status?.[index];
        const m = current?.meter;
        const t = current?.transcription;
        const tr = current?.translation;
        const { list, selected, device, active, refresh, setSelection, canStart } = devices[id];
        const buttonMode = captureControlMode(active, pending[id]);
        const percent = unavailable ? 0 : Math.round((m?.peak ?? 0) * 1000) / 10;
        const remoteActive = isRemoteTranscription(t);
        const translationActive = isRemoteTranslation(tr);
        const checkboxChecked = displayedConsent(active, consent, id, t);
        const translateChecked = displayedTranslateConsent(active, translateConsent, id, tr);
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
                    if (!checked) {
                      setTranslateConsentState((previous) => clearConsent(previous, id));
                    }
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
            <p>
              <label>
                <input
                  type="checkbox"
                  checked={translateChecked}
                  disabled={
                    active || pending[id] !== null || !device || !checkboxChecked
                  }
                  aria-describedby={`${id}-translate-help`}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    setTranslateConsentState((previous) => setConsent(previous, id, checked));
                  }}
                />
                Translate finalized {name.toLowerCase()} transcript to Spanish with OpenAI
              </label>
            </p>
            <p id={`${id}-translate-help`}>
              Off by default and requires English transcription above. When enabled, only finalized
              English transcript text for this source (never audio or partial text) is sent
              off-device to OpenAI at api.openai.com for Spanish translation. Your OpenAI account's
              processing and retention terms and charges apply. No conversation history or tools
              are sent, and storage is disabled (store:false). Requires an OpenAI key saved in the
              macOS Keychain or an OPENAI_API_KEY environment override. English transcription and
              meters continue independently if translation fails or its queue is full.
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
            <p role="status" className={remoteActive ? "remote-active" : undefined}>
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
            <p role="status" className={translationActive ? "remote-active" : undefined}>
              {unavailable
                ? "Translation status unknown"
                : tr
                  ? `Translation: ${translationPhases[tr.phase]}`
                  : "Translation: Checking…"}
              {!unavailable && tr?.error && ` · ${tr.error}`}
              {!unavailable &&
                tr &&
                tr.latency_ms !== null &&
                ` · Translation latency (last completed): ${tr.latency_ms} ms`}
              {!unavailable &&
                tr &&
                tr.dropped_segments > 0 &&
                ` · ${tr.dropped_segments} finalized segments dropped before translation`}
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
                    {t.finals.map((segment, index) => {
                      const spanish = translationForSegment(tr, segment.id);
                      return (
                        <li key={segment.id}>
                          <span>{segment.text}</span>{" "}
                          <button
                            type="button"
                            aria-label={`Use finalized ${name.toLowerCase()} segment ${index + 1} as response context`}
                            onClick={() => assistance.copySegmentToContext(segment.text)}
                          >
                            Use as context
                          </button>
                          {spanish && (
                            <span className="translation" lang="es">
                              {" "}
                              — <strong>Spanish:</strong> {spanish}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
            )}
          </fieldset>
        );
      })}
      <AssistancePanel state={assistance} />
      <button type="button" aria-pressed={pinned} onClick={togglePin}>
        Always on top: {pinned ? "on" : "off"}
      </button>
      {pinError && <p role="alert">Could not change window position.</p>}
    </section>
  );
}
