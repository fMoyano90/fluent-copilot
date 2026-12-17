import { invoke } from "@tauri-apps/api/core";

export type Source = "mic" | "system";
export type Language = "es" | "en";

export const phases = {
  idle: "Stopped",
  starting: "Starting · Check for a macOS permission prompt",
  running: "Capture open",
  stalled: "Capture open · No frames for 2 seconds. Check access and device.",
  stopping: "Stopping · Waiting for device release",
  failed: "Capture failed",
};

export const transcriptionPhases = {
  off: "Transcription off (meter only)",
  connecting: "Remote transcription connecting · audio will be sent after connection",
  listening: "Remote transcription active · audio is being sent to Deepgram",
  reconnecting: "Remote transcription reconnecting · new audio is not sent during reconnect",
  failed: "Transcription failed",
};

export const translationPhases = {
  off: "Translation off",
  active: "Remote translation active · text is being sent to OpenAI",
  failed: "Translation failed",
};

export interface Meter {
  session: number;
  sequence: number;
  elapsed_ms: number;
  phase: keyof typeof phases;
  input: string | null;
  output: string | null;
  peak: number;
  signal_seen: boolean;
  rate: number;
  channels: number;
  frames: number;
  dropped: number;
  error: string | null;
}

export interface FinalSegment {
  connection?: number;
  speaker?: number;
  captured_at: number;
  id: number;
  text: string;
  start_ms: number;
  duration_ms: number;
}

export interface Transcript {
  language: Language;
  session: number;
  sequence: number;
  phase: keyof typeof transcriptionPhases;
  partial: string | null;
  finals: FinalSegment[];
  error: string | null;
  reconnects: number;
  dropped_frames: number;
  latency_ms: number | null;
  metrics?: {
    audio_ms: number;
    final_count: number;
    final_lag_ms_total: number;
  };
}

export interface TranslatedSegment {
  segment_id: number;
  text: string;
}

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  reports: number;
}

export interface Translation {
  preview: string | null;
  session: number;
  sequence: number;
  phase: keyof typeof translationPhases;
  segments: TranslatedSegment[];
  error: string | null;
  dropped_segments: number;
  latency_ms: number | null;
  metrics?: {
    final_requests: number;
    preview_requests: number;
    completed: number;
    latency_ms_total: number;
    final_usage?: TokenUsage;
    preview_usage?: TokenUsage;
  };
}

export interface SourceStatus {
  meter: Meter;
  transcription: Transcript;
  translation: Translation;
}

const deviceKey = /^[0-9a-f]{16}$/;

export const permissions = {
  authorized: "Microphone access allowed",
  undetermined: "macOS will ask for access when you start",
  denied: "Allow access in System Settings → Privacy & Security → Microphone, then refresh.",
  restricted: "Microphone access is restricted by system policy.",
  unknown: "Cannot verify microphone access. Refresh and try again.",
};

interface Device {
  id: string;
  name: string;
}

export interface SystemOutput extends Device {
  is_default: boolean;
  unavailable: string | null;
}

export interface Inputs {
  devices: Device[];
  permission: keyof typeof permissions;
}

function isDevice(value: unknown): value is Device {
  return (
    !!value &&
    typeof value === "object" &&
    "id" in value &&
    typeof value.id === "string" &&
    deviceKey.test(value.id) &&
    "name" in value &&
    typeof value.name === "string"
  );
}

export async function systemOutputs(): Promise<SystemOutput[]> {
  const data = await invoke<unknown>("system_outputs");
  if (
    !Array.isArray(data) ||
    !data.every(
      (d) =>
        isDevice(d) &&
        "is_default" in d &&
        typeof d.is_default === "boolean" &&
        "unavailable" in d &&
        (d.unavailable === null || typeof d.unavailable === "string"),
    )
  ) {
    throw new Error("Invalid system output list");
  }
  return data;
}

export async function microphoneInputs(): Promise<Inputs> {
  const data = await invoke<unknown>("microphone_inputs");
  if (
    !data ||
    typeof data !== "object" ||
    !("permission" in data) ||
    typeof data.permission !== "string" ||
    !Object.hasOwn(permissions, data.permission) ||
    !("devices" in data) ||
    !Array.isArray(data.devices) ||
    !data.devices.every(isDevice)
  ) {
    throw new Error("Invalid microphone list");
  }
  return data as Inputs;
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function isUsage(value: unknown): value is TokenUsage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const u = value as Record<string, unknown>;
  return isCount(u.input_tokens) && isCount(u.output_tokens) && isCount(u.reports);
}

const addCount = (a: number, b: number) =>
  b > Number.MAX_SAFE_INTEGER - a ? Number.MAX_SAFE_INTEGER : a + b;

export function addTokenUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    input_tokens: addCount(a.input_tokens, b.input_tokens),
    output_tokens: addCount(a.output_tokens, b.output_tokens),
    reports: addCount(a.reports, b.reports),
  };
}

export function aggregateTokenUsage(
  usages: readonly (TokenUsage | undefined)[],
): TokenUsage | undefined {
  const present = usages.filter((usage): usage is TokenUsage => usage !== undefined);
  if (present.length === 0) return undefined;
  return present.reduce(addTokenUsage, { input_tokens: 0, output_tokens: 0, reports: 0 });
}

function isMeter(value: unknown): value is Meter {
  if (!value || typeof value !== "object") return false;
  const m = value as Record<string, unknown>;
  return (
    typeof m.phase === "string" &&
    Object.hasOwn(phases, m.phase) &&
    (m.input === null || (typeof m.input === "string" && deviceKey.test(m.input))) &&
    (m.output === null || (typeof m.output === "string" && deviceKey.test(m.output))) &&
    typeof m.peak === "number" &&
    m.peak >= 0 &&
    m.peak <= 1 &&
    typeof m.signal_seen === "boolean" &&
    [m.session, m.sequence, m.elapsed_ms, m.rate, m.channels, m.frames, m.dropped].every(isCount) &&
    (m.error === null || typeof m.error === "string")
  );
}

function isSegment(value: unknown): value is FinalSegment {
  if (!value || typeof value !== "object") return false;
  const s = value as Record<string, unknown>;
  return (
    isCount(s.id) &&
    (s.connection === undefined || (isCount(s.connection) && s.connection <= 255)) &&
    (s.speaker === undefined || (isCount(s.speaker) && s.speaker <= 65535)) &&
    isCount(s.captured_at) && s.captured_at <= 8.64e15 &&
    typeof s.text === "string" &&
    isCount(s.start_ms) &&
    isCount(s.duration_ms)
  );
}

function isTranscriptMetrics(value: unknown): value is NonNullable<Transcript["metrics"]> {
  if (!value || typeof value !== "object") return false;
  const m = value as Record<string, unknown>;
  return isCount(m.audio_ms) && isCount(m.final_count) && isCount(m.final_lag_ms_total);
}

function isTranscript(value: unknown): value is Transcript {
  if (!value || typeof value !== "object") return false;
  const t = value as Record<string, unknown>;
  return (
    isCount(t.session) &&
    (t.language === "es" || t.language === "en") &&
    isCount(t.sequence) &&
    typeof t.phase === "string" &&
    Object.hasOwn(transcriptionPhases, t.phase) &&
    (t.partial === null || typeof t.partial === "string") &&
    Array.isArray(t.finals) &&
    t.finals.every(isSegment) &&
    (t.error === null || typeof t.error === "string") &&
    isCount(t.reconnects) &&
    isCount(t.dropped_frames) &&
    (t.latency_ms === null || isCount(t.latency_ms)) &&
    (t.metrics === undefined || isTranscriptMetrics(t.metrics))
  );
}

function isTranslatedSegment(value: unknown): value is TranslatedSegment {
  if (!value || typeof value !== "object") return false;
  const s = value as Record<string, unknown>;
  return isCount(s.segment_id) && typeof s.text === "string";
}

function isTranslationMetrics(value: unknown): value is NonNullable<Translation["metrics"]> {
  if (!value || typeof value !== "object") return false;
  const m = value as Record<string, unknown>;
  return (
    isCount(m.final_requests) &&
    isCount(m.preview_requests) &&
    isCount(m.completed) &&
    isCount(m.latency_ms_total) &&
    (m.final_usage === undefined || isUsage(m.final_usage)) &&
    (m.preview_usage === undefined || isUsage(m.preview_usage))
  );
}

function isTranslation(value: unknown): value is Translation {
  if (!value || typeof value !== "object") return false;
  const t = value as Record<string, unknown>;
  return (
    isCount(t.session) &&
    isCount(t.sequence) &&
    typeof t.phase === "string" &&
    Object.hasOwn(translationPhases, t.phase) &&
    (t.preview === null || (t.phase === "active" && typeof t.preview === "string" && t.preview.length > 0)) &&
    Array.isArray(t.segments) &&
    t.segments.every(isTranslatedSegment) &&
    (t.error === null || typeof t.error === "string") &&
    isCount(t.dropped_segments) &&
    (t.latency_ms === null || isCount(t.latency_ms)) &&
    (t.metrics === undefined || isTranslationMetrics(t.metrics))
  );
}

interface AudioEvent {
  source: Source;
  meter: Meter;
  transcription: Transcript;
  translation: Translation;
}

function isEvent(value: unknown, source: Source): value is AudioEvent {
  return (
    !!value &&
    typeof value === "object" &&
    "source" in value &&
    value.source === source &&
    "meter" in value &&
    isMeter(value.meter) &&
    "transcription" in value &&
    isTranscript(value.transcription) &&
    value.transcription.session === value.meter.session &&
    "translation" in value &&
    isTranslation(value.translation) &&
    value.translation.session === value.meter.session &&
    (source === "mic" ? value.meter.output : value.meter.input) === null
  );
}

export type Sources = [SourceStatus, SourceStatus];

export function captureHealth({ meter, transcription, translation }: SourceStatus) {
  if (meter.phase === "failed" || meter.phase === "stalled") return "down";
  if (meter.phase !== "running") return "pending";
  if (transcription.phase === "off" && translation.phase === "off") return "local";
  const listening = transcription.phase === "listening";
  const translating = translation.phase === "active";
  if (listening && translating) return "ready";
  if (listening || translating) return "partial";
  return transcription.phase === "connecting" || transcription.phase === "reconnecting"
    ? "pending"
    : "down";
}

export async function audioStatus(wait = false): Promise<Sources> {
  return parseSources(await invoke<unknown>("audio_status", { wait }));
}

export async function resetSession(): Promise<Sources> {
  return parseSources(await invoke<unknown>("reset_session"));
}

function parseSources(result: unknown): Sources {
  if (
    !Array.isArray(result) ||
    result.length !== 2 ||
    !isEvent(result[0], "mic") ||
    !isEvent(result[1], "system")
  ) {
    throw new Error("Invalid audio status");
  }
  const read = (event: AudioEvent): SourceStatus => ({
    meter: event.meter,
    transcription: event.transcription,
    translation: event.translation,
  });
  return [read(result[0]), read(result[1])];
}

export function watchAudio(onReading: (sources: Sources | null) => void): () => void {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function refresh(wait: boolean) {
    try {
      const next = await audioStatus(wait);
      if (cancelled) return;
      onReading(next);
      timer = setTimeout(() => refresh(true), 0);
    } catch {
      if (cancelled) return;
      onReading(null);
      timer = setTimeout(() => refresh(false), 500);
    }
  }
  refresh(false);
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}

function latestTranscription(current: Transcript, next: Transcript): Transcript {
  if (next.sequence > current.sequence) return next;
  if (
    next.sequence < current.sequence ||
    next.session !== current.session ||
    !current.metrics ||
    !next.metrics ||
    Math.round(next.metrics.audio_ms / 1000) <= Math.round(current.metrics.audio_ms / 1000)
  ) {
    return current;
  }
  return {
    ...current,
    metrics: { ...current.metrics, audio_ms: next.metrics.audio_ms },
  };
}

export function latestSources(previous: Sources | undefined, incoming: Sources): Sources {
  if (!previous) return incoming;
  function latest(current: SourceStatus, next: SourceStatus) {
    if (next.meter.session > current.meter.session) return next;
    if (next.meter.session < current.meter.session) return current;
    const meter = next.meter.sequence > current.meter.sequence ? next.meter : current.meter;
    const transcription = latestTranscription(current.transcription, next.transcription);
    const translation =
      next.translation.sequence > current.translation.sequence
        ? next.translation
        : current.translation;
    return meter === current.meter &&
      transcription === current.transcription &&
      translation === current.translation
      ? current
      : { meter, transcription, translation };
  }
  const mic = latest(previous[0], incoming[0]);
  const system = latest(previous[1], incoming[1]);
  return mic === previous[0] && system === previous[1] ? previous : [mic, system];
}

export function setCapture(
  source: Source,
  active: boolean,
  selected?: string,
  transcribe = false,
  translate: boolean | "live" = false,
  language: Language = "en",
) {
  if (!active) return invoke<void>("set_capture", { source, active });
  if (!selected || !deviceKey.test(selected)) {
    throw new Error(source === "mic" ? "Select a microphone" : "Select an output");
  }
  if (translate && !transcribe) {
    throw new Error("Enable transcription before translation");
  }
  if (source === "mic" && translate === "live") {
    throw new Error("Live translation requires system audio");
  }
  return invoke<void>("set_capture", {
    source,
    active,
    [source === "mic" ? "input" : "output"]: selected,
    ...(transcribe ? { transcribe: language === "es" ? "es" : true } : {}),
    ...(transcribe && translate ? { translate } : {}),
  });
}
export interface ConsentState {
  mic: boolean;
  system: boolean;
}

export const initialConsent: ConsentState = { mic: false, system: false };

export function setConsent(state: ConsentState, source: Source, checked: boolean): ConsentState {
  return state[source] === checked ? state : { ...state, [source]: checked };
}

export function clearConsent(state: ConsentState, source: Source): ConsentState {
  return setConsent(state, source, false);
}

export function consumeConsent(
  state: ConsentState,
  source: Source,
  active: boolean,
): { intended: boolean; next: ConsentState } {
  return { intended: active && state[source], next: clearConsent(state, source) };
}

export function isRemoteTranscription(transcript: Transcript | undefined): boolean {
  return (
    !!transcript &&
    (transcript.phase === "connecting" ||
      transcript.phase === "listening" ||
      transcript.phase === "reconnecting")
  );
}

export function displayedConsent(
  active: boolean,
  state: ConsentState,
  source: Source,
  transcript: Transcript | undefined,
): boolean {
  return active ? isRemoteTranscription(transcript) : state[source];
}

export function isRemoteTranslation(translation: Translation | undefined): boolean {
  return translation?.phase === "active";
}

export function displayedTranslateConsent(
  active: boolean,
  state: ConsentState,
  source: Source,
  translation: Translation | undefined,
): boolean {
  return active ? isRemoteTranslation(translation) : state[source];
}

export function translationForSegment(
  translation: Translation | undefined,
  segmentId: number,
): string | undefined {
  return translation?.segments.find((segment) => segment.segment_id === segmentId)?.text;
}

export type CaptureOperation = "start" | "stop";
export type PendingOperation = CaptureOperation | null;
export type PendingState = Record<Source, PendingOperation>;

export const initialPending: PendingState = { mic: null, system: null };

export function setSourcePending(
  state: PendingState,
  source: Source,
  pending: PendingOperation,
): PendingState {
  return state[source] === pending ? state : { ...state, [source]: pending };
}

export interface RequestTracker {
  pending: PendingState;
  generation: Record<Source, number>;
}

export function createRequestTracker(): RequestTracker {
  return { pending: { ...initialPending }, generation: { mic: 0, system: 0 } };
}

export function beginSourceRequest(
  tracker: RequestTracker,
  source: Source,
  operation: CaptureOperation,
): number | null {
  if (operation === "start") {
    if (tracker.pending[source] !== null) return null;
  } else if (tracker.pending[source] === "stop") {
    return null;
  }
  const generation = tracker.generation[source] + 1;
  tracker.generation[source] = generation;
  tracker.pending[source] = operation;
  return generation;
}

export function requestIsCurrent(
  tracker: RequestTracker,
  source: Source,
  generation: number,
): boolean {
  return tracker.generation[source] === generation;
}

export function finishSourceRequest(
  tracker: RequestTracker,
  source: Source,
  generation: number,
): boolean {
  if (!requestIsCurrent(tracker, source, generation)) return false;
  tracker.pending[source] = null;
  return true;
}

export function captureControlMode(
  active: boolean,
  pending: PendingOperation,
): "start" | "stop" | "busy" {
  if (pending === "stop") return "busy";
  if (active || pending === "start") return "stop";
  return "start";
}

export function controlErrorMessage(error: unknown): string {
  return typeof error === "string" && error.length > 0
    ? error
    : "Could not update audio capture controls.";
}

export interface ChangeOutcome {
  sources?: Sources;
  error?: string;
  unavailable: boolean;
}

export async function applyCaptureChange(
  source: Source,
  active: boolean,
  selected: string | undefined,
  intended: boolean,
  intendedTranslate: boolean | "live" = false,
  language: Language = "en",
): Promise<ChangeOutcome> {
  try {
    await setCapture(source, active, selected, intended, intendedTranslate, language);
    return { sources: await audioStatus(), unavailable: false };
  } catch (error) {
    const message = controlErrorMessage(error);
    try {
      return { sources: await audioStatus(), error: message, unavailable: false };
    } catch {
      return { error: message, unavailable: true };
    }
  }
}
