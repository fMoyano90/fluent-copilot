import { useCallback, useEffect, useRef, useState } from "react";
import {
  applyCaptureChange,
  beginSourceRequest,
  createRequestTracker,
  finishSourceRequest,
  initialPending,
  isRemoteTranscription,
  isRemoteTranslation,
  type Language,
  latestSources,
  type Meter,
  microphoneInputs,
  permissions,
  requestIsCurrent,
  resetSession,
  setSourcePending,
  type Source,
  type Sources,
  systemOutputs,
  watchAudio,
} from "./audio";
import type { Preferences } from "./session";

async function listDevices(source: Source) {
  if (source === "system") {
    const devices = await systemOutputs();
    return {
      devices,
      initial: devices.find((d) => d.is_default)?.id,
      error: "",
    };
  }
  const { devices, permission } = await microphoneInputs();
  return {
    devices: devices.map((d) => ({
      ...d,
      is_default: false,
      unavailable: null,
    })),
    initial: devices[0]?.id,
    error:
      permission === "authorized" || permission === "undetermined" ? "" : permissions[permission],
  };
}

function useDevices(source: Source, phase?: Meter["phase"]) {
  const [list, setList] = useState<Awaited<ReturnType<typeof listDevices>> | null>();
  const request = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++request.current;
    try {
      const next = await listDevices(source);
      if (id === request.current) setList(next);
    } catch {
      if (id === request.current) setList(null);
    }
  }, [source]);
  useEffect(() => {
    if (!phase || phase === "starting" || phase === "stopping") return;
    refresh();
    return () => {
      request.current++;
    };
  }, [refresh, phase]);
  return { list, refresh };
}

export function useAudio(prefs: Preferences) {
  const [status, setStatus] = useState<Sources>();
  const [unavailable, setUnavailable] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<Source, string>>>({});
  const [pending, setPending] = useState(initialPending);
  const [sessionKey, setSessionKey] = useState(0);
  const [resetting, setResetting] = useState(false);
  const requests = useRef(createRequestTracker());
  const devices = {
    mic: useDevices("mic", status?.[0].meter.phase),
    system: useDevices("system", status?.[1].meter.phase),
  };
  const listening =
    unavailable ||
    !status ||
    status.some(
      ({ meter, transcription, translation }) =>
        (meter.phase !== "idle" && meter.phase !== "failed") ||
        isRemoteTranscription(transcription) ||
        isRemoteTranslation(translation),
    );
  useEffect(() => {
    if (!listening) return;
    return watchAudio((next) => {
      if (next) setStatus((previous) => latestSources(previous, next));
      setUnavailable(!next);
    });
  }, [listening]);

  function info(source: Source) {
    const current = status?.[source === "mic" ? 0 : 1];
    const { list, refresh } = devices[source];
    const meter = current?.meter;
    const active = !!meter && meter.phase !== "idle" && meter.phase !== "failed";
    const selected =
      meter?.input && active
        ? meter.input
        : active && meter?.output
          ? meter.output
          : prefs[`${source}Device`] || list?.initial || "";
    const device = list?.devices.find((d) => d.id === selected);
    const running = active || pending[source] !== null;
    return {
      list,
      refresh,
      selected,
      current,
      running,
      device,
      stopping: pending[source] === "stop" || meter?.phase === "stopping",
      canStart:
        !!meter &&
        !unavailable &&
        !running &&
        prefs[source] &&
        !list?.error &&
        device?.unavailable === null,
      error:
        errors[source] ||
        meter?.error ||
        current?.transcription.error ||
        current?.translation.error,
    };
  }

  async function change(
    source: Source,
    start: boolean,
    transcribe = false,
    translate: boolean | "live" = false,
    language: Language = prefs.language,
  ) {
    const { canStart, selected, stopping } = info(source);
    if (start ? !canStart : stopping) return;
    const tracker = requests.current;
    const operation = start ? "start" : "stop";
    const token = beginSourceRequest(tracker, source, operation);
    if (token === null) return;
    setPending((previous) => setSourcePending(previous, source, operation));
    setErrors((previous) => ({ ...previous, [source]: undefined }));
    try {
      const outcome = await applyCaptureChange(
        source,
        start,
        selected,
        start && prefs.deepgram && transcribe,
        start && prefs.deepgram && transcribe && prefs.openai && translate,
        language,
      );
      if (!requestIsCurrent(tracker, source, token)) return;
      const next = outcome.sources;
      if (next) setStatus((previous) => latestSources(previous, next));
      setUnavailable(outcome.unavailable);
      setErrors((previous) => ({ ...previous, [source]: outcome.error }));
    } finally {
      if (finishSourceRequest(tracker, source, token)) {
        setPending((previous) => setSourcePending(previous, source, null));
      }
    }
  }
  async function reset() {
    setResetting(true);
    try {
      const fresh = await resetSession();
      setStatus((previous) => latestSources(previous, fresh));
      setUnavailable(false);
      setSessionKey((key) => key + 1);
    } finally {
      setResetting(false);
    }
  }
  return { status, unavailable, info, change, reset, resetting, sessionKey };
}
export type AudioControls = ReturnType<typeof useAudio>;
