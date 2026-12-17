import { invoke } from "@tauri-apps/api/core";
import { expect, test, vi } from "vitest";
import { conversation, recentTurns } from "./session";
import {
  aggregateTokenUsage,
  applyCaptureChange,
  audioStatus,
  beginSourceRequest,
  captureControlMode,
  captureHealth,
  clearConsent,
  consumeConsent,
  controlErrorMessage,
  createRequestTracker,
  displayedConsent,
  displayedTranslateConsent,
  type FinalSegment,
  finishSourceRequest,
  initialConsent,
  initialPending,
  isRemoteTranscription,
  isRemoteTranslation,
  latestSources,
  type Meter,
  microphoneInputs,
  requestIsCurrent,
  setConsent,
  setSourcePending,
  type SourceStatus,
  type Sources,
  setCapture,
  systemOutputs,
  type Transcript,
  type Translation,
  translationForSegment,
  watchAudio,
} from "./audio";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const meter: Meter = {
  session: 1,
  sequence: 4,
  elapsed_ms: 400,
  input: null,
  output: null,
  phase: "running",
  rate: 48000,
  channels: 2,
  peak: 0.5,
  signal_seen: true,
  frames: 4800,
  dropped: 0,
  error: null,
};

const transcript: Transcript = {
  language: "en",
  session: 1,
  sequence: 1,
  phase: "off",
  partial: null,
  finals: [],
  error: null,
  reconnects: 0,
  dropped_frames: 0,
  latency_ms: null,
};

const translation: Translation = {
  preview: null,
  session: 1,
  sequence: 0,
  phase: "off",
  segments: [],
  error: null,
  dropped_segments: 0,
  latency_ms: null,
};

test("capture health separates partial service, missing signal and intentional local capture", () => {
  const local = { meter, transcription: transcript, translation };
  const live = {
    meter,
    transcription: { ...transcript, phase: "listening" as const },
    translation: { ...translation, phase: "active" as const },
  };
  expect(captureHealth(local)).toBe("local");
  expect(captureHealth(live)).toBe("ready");
  expect(captureHealth({ ...live, translation })).toBe("partial");
  expect(captureHealth({ ...live, transcription: { ...transcript, phase: "reconnecting" } })).toBe("partial");
  expect(captureHealth({ ...live, meter: { ...meter, phase: "stalled" } })).toBe("down");
  expect(captureHealth({ ...local, transcription: { ...transcript, phase: "failed" } })).toBe("down");
  expect(captureHealth({ ...local, transcription: { ...transcript, phase: "connecting" } })).toBe("pending");
});

function translationFor(session: number, overrides: Partial<Translation> = {}): Translation {
  return { ...translation, session, ...overrides };
}

function events(
  mic: unknown,
  system: unknown,
  micTranscript: unknown = transcript,
  systemTranscript: unknown = transcript,
  micTranslation: unknown = translation,
  systemTranslation: unknown = translation,
) {
  return [
    { source: "mic", meter: mic, transcription: micTranscript, translation: micTranslation },
    {
      source: "system",
      meter: system,
      transcription: systemTranscript,
      translation: systemTranslation,
    },
  ];
}

function source(
  m: Meter,
  t: Transcript = transcript,
  tr: Translation = translation,
): SourceStatus {
  return { meter: m, transcription: t, translation: tr };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("long polling keeps one request in flight and ignores replies after cleanup", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(invoke).mockReset();
    const initial = deferred<unknown>();
    const waiting = deferred<unknown>();
    vi.mocked(invoke).mockReturnValueOnce(initial.promise).mockReturnValueOnce(waiting.promise);
    const readings: (Sources | null)[] = [];
    const stop = watchAudio((next) => readings.push(next));
    initial.resolve(events(meter, meter));
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenLastCalledWith("audio_status", { wait: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(invoke).toHaveBeenCalledTimes(2);
    stop();
    waiting.resolve(events({ ...meter, sequence: 5 }, meter));
    await vi.advanceTimersByTimeAsync(1000);
    expect(readings).toEqual([[source(meter), source(meter)]]);
    expect(invoke).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

test("a late change snapshot cannot overwrite a newer watcher reading", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(invoke).mockReset();
    const changed = deferred<unknown>();
    vi.mocked(invoke).mockReturnValueOnce(changed.promise);
    const pendingChange = audioStatus();
    const initial = deferred<unknown>();
    const waiting = deferred<unknown>();
    vi.mocked(invoke).mockReturnValueOnce(initial.promise).mockReturnValueOnce(waiting.promise);
    let view: Sources | undefined;
    const stop = watchAudio((next) => {
      if (next) view = latestSources(view, next);
    });
    const translationTwo = translationFor(2);
    initial.resolve(
      events(
        { ...meter, session: 2, sequence: 1 },
        { ...meter, session: 2 },
        { ...transcript, session: 2 },
        { ...transcript, session: 2 },
        translationTwo,
        translationTwo,
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    changed.resolve(events({ ...meter, session: 1 }, { ...meter, session: 1 }));
    if (!view) throw new Error("Missing watcher reading");
    view = latestSources(
      view,
      await pendingChange,
    );
    expect(view[0].meter.session).toBe(2);
    stop();
    waiting.resolve(events(meter, meter));
    await vi.advanceTimersByTimeAsync(1000);
  } finally {
    vi.useRealTimers();
  }
});

test("late updates cannot revive stopped sources or overwrite a newer session", () => {
  const stopped: Meter = { ...meter, sequence: 5, phase: "idle", peak: 0 };
  const restarted: Meter = { ...meter, session: 2, sequence: 0, phase: "starting" };
  const restartedTranscript = { ...transcript, session: 2, sequence: 0, phase: "connecting" as const };
  const current = latestSources(
    [source(stopped), source(meter)],
    [source(meter), source(restarted, restartedTranscript)],
  );
  expect(current).toEqual([source(stopped), source(restarted, restartedTranscript)]);
  expect(latestSources(current, [source(meter), source(meter)])).toBe(current);
});

test("transcript updates win inside the same meter sequence and stale transcripts lose", () => {
  const listening: Transcript = { ...transcript, sequence: 3, phase: "listening" };
  const partial: Transcript = { ...transcript, sequence: 4, partial: "hello" };
  const current = latestSources(
    [source(meter, listening), source(meter)],
    [source(meter, partial), source(meter)],
  );
  expect(current[0].transcription).toEqual(partial);
  expect(current[0].meter).toBe(meter);
  const stale = latestSources(current, [source(meter, listening), source(meter)]);
  expect(stale).toBe(current);
});

test("waits for changes and rejects misrouted or mismatched events", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(events(meter, meter).reverse());
  await expect(audioStatus(true)).rejects.toThrow("Invalid audio status");
  expect(invoke).toHaveBeenLastCalledWith("audio_status", { wait: true });
  vi.mocked(invoke).mockResolvedValueOnce(
    events(meter, meter, transcript, { ...transcript, session: 2 }),
  );
  await expect(audioStatus()).rejects.toThrow("Invalid audio status");
});

test("system capture explicitly targets an output and can stop after unplugging", async () => {
  const output = "abcdef0123456789";
  expect(() => setCapture("system", true)).toThrow("Select an output");
  await setCapture("system", true, output);
  expect(invoke).toHaveBeenLastCalledWith("set_capture", {
    source: "system",
    active: true,
    output,
  });
  await setCapture("system", false);
  expect(invoke).toHaveBeenLastCalledWith("set_capture", { source: "system", active: false });
  vi.mocked(invoke).mockResolvedValueOnce(events(meter, { ...meter, input: output }));
  await expect(audioStatus()).rejects.toThrow("Invalid audio status");
});

test("keeps unsupported outputs visible and rejects missing eligibility", async () => {
  const device = { id: "1234567890abcdef", name: "Headset", is_default: true };
  const unsupported = [{ ...device, unavailable: "Duplex" }];
  vi.mocked(invoke).mockResolvedValueOnce(unsupported).mockResolvedValueOnce([device]);
  expect(await systemOutputs()).toEqual(unsupported);
  await expect(systemOutputs()).rejects.toThrow("Invalid system output list");
});

test("mic start requires the selected input, while stop does not", async () => {
  const id = "0123456789abcdef";
  expect(() => setCapture("mic", true)).toThrow("Select a microphone");
  expect(() => setCapture("mic", true, "default")).toThrow("Select a microphone");
  await setCapture("mic", true, id);
  expect(invoke).toHaveBeenLastCalledWith("set_capture", {
    source: "mic",
    active: true,
    input: id,
  });
  await setCapture("mic", true, id, true);
  expect(invoke).toHaveBeenLastCalledWith("set_capture", {
    source: "mic",
    active: true,
    input: id,
    transcribe: true,
  });
  await setCapture("mic", false, id, true);
  expect(invoke).toHaveBeenLastCalledWith("set_capture", { source: "mic", active: false });
});

test("distinguishes missing devices from invalid permission or device data", async () => {
  const empty = { permission: "denied", devices: [] };
  vi.mocked(invoke).mockResolvedValueOnce(empty);
  expect(await microphoneInputs()).toEqual(empty);
  for (const invalid of [{ permission: "yes" }, { devices: [{ id: 1, name: "Mic" }] }]) {
    vi.mocked(invoke).mockResolvedValueOnce({ ...empty, ...invalid });
    await expect(microphoneInputs()).rejects.toThrow("Invalid microphone list");
  }
});

test("keeps source readings independent and stops only the requested source", async () => {
  const pair: [Meter, Meter] = [meter, { ...meter, phase: "idle", peak: 0 }];
  vi.mocked(invoke).mockResolvedValueOnce(events(pair[0], pair[1]));
  expect(await audioStatus()).toEqual([source(pair[0]), source(pair[1])]);
  await setCapture("mic", false);
  expect(invoke).toHaveBeenLastCalledWith("set_capture", { source: "mic", active: false });
});

test("validates transcript payloads and rejects invalid meter or state data", async () => {
  for (const invalid of [
    { peak: 2 },
    { dropped: -1 },
    { phase: "unknown" },
    { session: -1 },
    { sequence: 0.5 },
    { elapsed_ms: NaN },
  ]) {
    vi.mocked(invoke).mockResolvedValueOnce(events(meter, { ...meter, ...invalid }));
    await expect(audioStatus()).rejects.toThrow("Invalid audio status");
  }
  for (const invalid of [
    { phase: "unknown" },
    { partial: 5 },
    { error: 5 },
    { latency_ms: -1 },
    { sequence: -1 },
    { finals: [{ id: 1, text: 4, start_ms: 0, duration_ms: 0 }] },
  ]) {
    vi.mocked(invoke).mockResolvedValueOnce(
      events(meter, meter, { ...transcript, ...invalid }, transcript),
    );
    await expect(audioStatus()).rejects.toThrow("Invalid audio status");
  }
});

test("accepts optional metrics and rejects malformed metrics while keeping absent metrics compatible", async () => {
  const transcriptMetrics = { audio_ms: 1200, final_count: 3, final_lag_ms_total: 840 };
  const translationMetrics = {
    final_requests: 4,
    preview_requests: 2,
    completed: 3,
    latency_ms_total: 950,
  };
  const measuredTranscript = { ...transcript, metrics: transcriptMetrics };
  const measuredTranslation = translationFor(1, { metrics: translationMetrics });
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValueOnce(
    events(meter, meter, measuredTranscript, transcript, measuredTranslation, translation),
  );
  const [mic, system] = await audioStatus();
  expect(mic.transcription).toEqual(measuredTranscript);
  expect(mic.transcription.metrics).toEqual(transcriptMetrics);
  expect(mic.translation).toEqual(measuredTranslation);
  expect(mic.translation.metrics).toEqual(translationMetrics);
  expect(system.transcription).toEqual(transcript);
  expect(system.transcription.metrics).toBeUndefined();
  expect(system.translation).toEqual(translation);
  expect(system.translation.metrics).toBeUndefined();

  for (const metrics of [
    null,
    [],
    "invalid",
    {},
    { audio_ms: 1, final_count: 1 },
    { audio_ms: -1, final_count: 1, final_lag_ms_total: 0 },
    { audio_ms: 1, final_count: 1.5, final_lag_ms_total: 0 },
    { audio_ms: 1, final_count: 1, final_lag_ms_total: Number.NaN },
    { audio_ms: 1, final_count: 1, final_lag_ms_total: "0" },
  ]) {
    vi.mocked(invoke).mockResolvedValueOnce(
      events(meter, meter, { ...transcript, metrics }, transcript),
    );
    await expect(audioStatus()).rejects.toThrow("Invalid audio status");
  }
  for (const metrics of [
    null,
    [],
    "invalid",
    {},
    { final_requests: 1, preview_requests: 1, completed: 1 },
    { final_requests: -1, preview_requests: 1, completed: 1, latency_ms_total: 0 },
    { final_requests: 1, preview_requests: 1.5, completed: 1, latency_ms_total: 0 },
    { final_requests: 1, preview_requests: 1, completed: 1, latency_ms_total: Number.NaN },
    { final_requests: 1, preview_requests: 1, completed: "1", latency_ms_total: 0 },
  ]) {
    vi.mocked(invoke).mockResolvedValueOnce(
      events(meter, meter, transcript, transcript, { ...translation, metrics }, translation),
    );
    await expect(audioStatus()).rejects.toThrow("Invalid audio status");
  }
});

test("validates optional translation token usage fields and rejects malformed usage", async () => {
  const baseMetrics = {
    final_requests: 1,
    preview_requests: 2,
    completed: 1,
    latency_ms_total: 100,
  };
  const finalUsage = { input_tokens: 120, output_tokens: 30, reports: 1 };
  const previewUsage = { input_tokens: 0, output_tokens: 0, reports: 0 };
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValueOnce(
    events(meter, meter, transcript, transcript, {
      ...translation,
      metrics: { ...baseMetrics, final_usage: finalUsage, preview_usage: previewUsage },
    }),
  );
  const [mic, system] = await audioStatus();
  expect(mic.translation.metrics?.final_usage).toEqual(finalUsage);
  expect(mic.translation.metrics?.preview_usage).toEqual(previewUsage);
  expect(system.translation.metrics).toBeUndefined();

  const malformed = [
    null,
    [],
    "invalid",
    {},
    { input_tokens: 1, output_tokens: 1 },
    { input_tokens: -1, output_tokens: 0, reports: 1 },
    { input_tokens: 0, output_tokens: 1.5, reports: 1 },
    { input_tokens: 0, output_tokens: 0, reports: Number.NaN },
    { input_tokens: 0, output_tokens: 0, reports: Number.POSITIVE_INFINITY },
    { input_tokens: 0, output_tokens: 0, reports: Number.MAX_SAFE_INTEGER + 1 },
    { input_tokens: "0", output_tokens: 0, reports: 1 },
  ];
  for (const field of ["final_usage", "preview_usage"] as const) {
    for (const usage of malformed) {
      vi.mocked(invoke).mockResolvedValueOnce(
        events(meter, meter, transcript, transcript, {
          ...translation,
          metrics: { ...baseMetrics, [field]: usage },
        }),
      );
      await expect(audioStatus()).rejects.toThrow("Invalid audio status");
    }
  }
});

test("aggregates reported token usage across groups while preserving no-data and true-zero cases", () => {
  expect(aggregateTokenUsage([])).toBeUndefined();
  expect(aggregateTokenUsage([undefined, undefined])).toBeUndefined();
  expect(
    aggregateTokenUsage([
      { input_tokens: 120, output_tokens: 30, reports: 1 },
      undefined,
      { input_tokens: 80, output_tokens: 20, reports: 2 },
    ]),
  ).toEqual({ input_tokens: 200, output_tokens: 50, reports: 3 });
  expect(aggregateTokenUsage([{ input_tokens: 0, output_tokens: 0, reports: 0 }])).toEqual({
    input_tokens: 0,
    output_tokens: 0,
    reports: 0,
  });
  expect(aggregateTokenUsage([{ input_tokens: 0, output_tokens: 0, reports: 1 }])).toEqual({
    input_tokens: 0,
    output_tokens: 0,
    reports: 1,
  });
  expect(
    aggregateTokenUsage([
      {
        input_tokens: Number.MAX_SAFE_INTEGER,
        output_tokens: 1,
        reports: Number.MAX_SAFE_INTEGER,
      },
      { input_tokens: 1, output_tokens: 1, reports: 1 },
    ]),
  ).toEqual({
    input_tokens: Number.MAX_SAFE_INTEGER,
    output_tokens: 2,
    reports: Number.MAX_SAFE_INTEGER,
  });
});

test("same-sequence transcript audio metrics advance only when rounded visible seconds advance", () => {
  const metrics = { audio_ms: 1200, final_count: 2, final_lag_ms_total: 300 };
  const base: Transcript = {
    ...transcript,
    sequence: 4,
    phase: "listening",
    partial: "hello",
    latency_ms: 120,
    metrics,
  };
  const withAudio = (audio_ms: number): Transcript => ({
    ...base,
    metrics: { ...metrics, audio_ms },
  });
  const merge = (current: Transcript, next: Transcript) =>
    latestSources(
      [source(meter, current), source(meter)],
      [source(meter, next), source(meter)],
    )[0].transcription;
  const advanced = merge(base, {
    ...withAudio(1500),
    partial: "changed",
    latency_ms: 999,
    metrics: { audio_ms: 1500, final_count: 9, final_lag_ms_total: 999 },
  });
  expect(advanced).toEqual(withAudio(1500));
  expect(advanced).not.toBe(base);
  expect(merge(base, withAudio(1499))).toBe(base);
  expect(merge(base, withAudio(1200))).toBe(base);
  const later = withAudio(2400);
  expect(merge(later, withAudio(2000))).toBe(later);
  expect(merge(later, withAudio(1500))).toBe(later);
  expect(merge(later, withAudio(1499))).toBe(later);
  expect(merge(later, withAudio(2500)).metrics?.audio_ms).toBe(2500);
});

test("transcript audio metrics reject stale lower sequences after reset and accept a new session", () => {
  const current: Transcript = {
    ...transcript,
    sequence: 5,
    phase: "listening",
    metrics: { audio_ms: 500, final_count: 1, final_lag_ms_total: 100 },
  };
  const stale: Transcript = {
    ...current,
    sequence: 4,
    metrics: { audio_ms: 9000, final_count: 1, final_lag_ms_total: 100 },
  };
  const kept = latestSources(
    [source(meter, current), source(meter)],
    [source(meter, stale), source(meter)],
  );
  expect(kept[0].transcription).toBe(current);

  const restarted: Transcript = {
    ...transcript,
    session: 2,
    sequence: 0,
    phase: "listening",
    metrics: { audio_ms: 0, final_count: 0, final_lag_ms_total: 0 },
  };
  const restartedMeter: Meter = { ...meter, session: 2, sequence: 0 };
  const reset = latestSources(
    [source(meter, current), source(meter)],
    [
      source(restartedMeter, restarted, translationFor(2)),
      source(restartedMeter, { ...transcript, session: 2 }, translationFor(2)),
    ],
  );
  expect(reset[0].transcription).toBe(restarted);
  expect(reset[0].transcription.metrics?.audio_ms).toBe(0);
});

test("validates translation payloads and pairs Spanish by stable segment id", async () => {
  for (const invalid of [
    { phase: "unknown" },
    { segments: [{ segment_id: 1, text: 5 }] },
    { preview: "stale" },
    { phase: "active", preview: 42 },
    { segments: [{ segment_id: -1, text: "hola" }] },
    { error: 5 },
    { dropped_segments: -1 },
    { latency_ms: -1 },
    { session: 2 },
  ]) {
    vi.mocked(invoke).mockResolvedValueOnce(
      events(meter, meter, transcript, transcript, { ...translation, ...invalid }, translation),
    );
    await expect(audioStatus()).rejects.toThrow("Invalid audio status");
  }
  vi.mocked(invoke).mockResolvedValueOnce(
    events(meter, meter, transcript, transcript, null, translation),
  );
  await expect(audioStatus()).rejects.toThrow("Invalid audio status");
  const shuffled = translationFor(1, {
    phase: "active",
    segments: [
      { segment_id: 20, text: "Segundo" },
      { segment_id: 10, text: "Primero" },
    ],
    latency_ms: 321,
  });
  expect(translationForSegment(shuffled, 10)).toBe("Primero");
  expect(translationForSegment(shuffled, 20)).toBe("Segundo");
  expect(translationForSegment(shuffled, 30)).toBeUndefined();
  expect(translationForSegment(translation, 10)).toBeUndefined();
  vi.mocked(invoke).mockResolvedValueOnce(events(meter, meter, transcript, transcript, shuffled, translation));
  const [mic] = await audioStatus();
  expect(mic.translation).toEqual(shuffled);
});

test("live translation requires explicit opt-in and drafts stay out of history", async () => {
  vi.mocked(invoke).mockReset();
  expect(() => setCapture("mic", true, "0123456789abcdef", true, "live")).toThrow(
    "Live translation requires system audio",
  );
  expect(invoke).not.toHaveBeenCalled();
  await setCapture("system", true, "0123456789abcdef", true, "live");
  expect(invoke).toHaveBeenCalledWith("set_capture", {
    source: "system", active: true, output: "0123456789abcdef", transcribe: true, translate: "live",
  });
  const draft = translationFor(1, { phase: "active", preview: "Vamos a" });
  vi.mocked(invoke).mockResolvedValueOnce(events(meter, meter,
    transcript, { ...transcript, partial: "We will" }, translation, draft));
  const status = await audioStatus();
  expect(status[1].translation.preview).toBe("Vamos a");
  expect(conversation(status)).toEqual([]);
});

test("a previous session cannot translate a new turn with the same id", () => {
  const segment = { id: 1, text: "New", start_ms: 0, duration_ms: 200, captured_at: 1000 };
  const lines = conversation([
    { meter, transcription: { ...transcript, session: 2, finals: [segment] },
      translation: translationFor(1, { segments: [{ segment_id: 1, text: "Old" }] }) },
    { meter, transcription: transcript, translation },
  ]);
  expect(lines[0].translation).toBeUndefined();
});

test.each([1000, -1000, 1850])("speaker echo tolerates a word ending at %i ms skew", (skew) => {
  const system = {
    id: 1, start_ms: 0, duration_ms: 3500, captured_at: 3000,
    text: "When the scheduled job runs it sends a notification to the team.",
  };
  const mic = { ...system, captured_at: system.captured_at + skew, text: system.text.replace("runs", "run") };
  const lines = conversation([
    { meter, transcription: { ...transcript, finals: [mic] }, translation },
    { meter, transcription: { ...transcript, finals: [system] }, translation },
  ]);
  expect(lines.map((line) => line.source)).toEqual(["system"]);
});

test("similar long turns retain corrections, negation, added words and delayed repetitions", () => {
  const system = {
    id: 1, start_ms: 0, duration_ms: 3500, captured_at: 3000,
    text: "We can run the scheduled job on 100 servers today",
  };
  const mic = [
    { ...system, text: system.text.replace("100", "1000") },
    { ...system, id: 2, text: system.text.replace("can", "cannot") },
    { ...system, id: 3, text: `${system.text} actually` },
    { ...system, id: 4, captured_at: 5200 },
  ];
  const lines = conversation([
    { meter, transcription: { ...transcript, finals: mic }, translation },
    { meter, transcription: { ...transcript, finals: [system] }, translation },
  ]);
  expect(lines).toHaveLength(5);
});

test("speaker echo removes a simultaneous three-word match but keeps short replies", () => {
  const system = { id: 1, text: "Check the results.", start_ms: 0, duration_ms: 880, captured_at: 3000 };
  const mic = [
    { ...system, text: "check the results", captured_at: 3850 },
    { ...system, id: 2, text: "the results" },
    { ...system, id: 3, captured_at: 4150 },
    { ...system, id: 4, text: "Check the output" },
  ];
  const lines = conversation([
    { meter, transcription: { ...transcript, finals: mic }, translation },
    { meter, transcription: { ...transcript, finals: [system] }, translation },
  ]);
  expect(lines.map((line) => line.key).sort()).toEqual(["mic:1:2", "mic:1:3", "mic:1:4", "system:1:1"]);
});

test("speaker echo filtering keeps short replies, additional speech and later repetitions", () => {
  const segment = { id: 1, text: "Can you explain the design?", start_ms: 0, duration_ms: 800, captured_at: 3000 };
  const mic = [
    { ...segment, captured_at: 2900 },
    { ...segment, id: 2, text: "YOU explain the design.", captured_at: 3400 },
    { ...segment, id: 3, text: "The design", captured_at: 3500 },
    { ...segment, id: 4, text: "Can you explain the design? Yes", captured_at: 3600 },
    { ...segment, id: 5, captured_at: 6000 },
  ];
  const lines = conversation([
    { meter, transcription: { ...transcript, finals: mic }, translation },
    { meter, transcription: { ...transcript, finals: [segment] }, translation },
  ]);
  expect(lines.map((line) => line.key)).toEqual(["mic:1:5", "mic:1:4", "mic:1:3", "system:1:1"]);
});

test("speaker IDs are validated and a single mic echo cannot collapse separate remote voices", async () => {
  const first = { id: 1, speaker: 0, text: "Ready now?", start_ms: 0, duration_ms: 500, captured_at: 1000 };
  const second = { ...first, speaker: 1, id: 2, start_ms: 500, text: "Yes, let's start." };
  const system = { ...transcript, finals: [first, second] };
  vi.mocked(invoke).mockResolvedValueOnce(events(meter, meter,
    { ...transcript, finals: [{ ...first, text: `${first.text} ${second.text}` }] }, system));
  const lines = conversation(await audioStatus());
  expect(lines.map(line => [line.source, line.speaker, line.text])).toEqual([
    ["system", 1, second.text], ["system", 0, first.text],
  ]);
  vi.mocked(invoke).mockResolvedValueOnce(events(meter, meter, transcript,
    { ...system, finals: [{ ...first, speaker: -1 }] }));
  await expect(audioStatus()).rejects.toThrow();
});

const echoSentence = "We can run the scheduled job on 100 servers today.";
const splitFinals = (speaker?: number): FinalSegment[] => [
  {
    id: 1, connection: 4, ...(speaker === undefined ? {} : { speaker }),
    start_ms: 0, duration_ms: 1600, captured_at: 5000,
    text: "We can run the scheduled job",
  },
  {
    id: 2, connection: 4, ...(speaker === undefined ? {} : { speaker }),
    start_ms: 1600, duration_ms: 1800, captured_at: 5700,
    text: "on 100 servers today",
  },
];
const laterQuestion = (speaker?: number): FinalSegment => ({
  id: 3, connection: 4, ...(speaker === undefined ? {} : { speaker }),
  start_ms: 5000, duration_ms: 1000, captured_at: 8000,
  text: "Can you explain that again?",
});
const micEcho = (captured_at: number, text = echoSentence, id = 1): FinalSegment => ({
  id, start_ms: 0, duration_ms: 3400, captured_at, text,
});
function echoStatus(systemFinals: FinalSegment[], micFinals: FinalSegment[]): Sources {
  return [
    { meter, transcription: { ...transcript, finals: micFinals }, translation },
    { meter, transcription: { ...transcript, finals: systemFinals }, translation },
  ];
}
function expectSplitEchoSuppressed(
  speaker: number | undefined,
  micFinals: FinalSegment[],
  systemFinals = [...splitFinals(speaker), laterQuestion(speaker)],
) {
  const lines = conversation(echoStatus(systemFinals, micFinals));
  const turns = recentTurns(lines, "system:1:3", 0, 0);
  const originals = lines.filter((line) => ["system:1:1", "system:1:2"].includes(line.key));
  expect(lines[0]).toMatchObject({ source: "system", text: laterQuestion(speaker).text });
  expect(originals.map((line) => line.key).sort()).toEqual(["system:1:1", "system:1:2"]);
  expect(originals.map((line) => line.text).sort()).toEqual(
    splitFinals(speaker).map((final) => final.text).sort(),
  );
  expect(originals.every((line) => line.speaker === speaker)).toBe(true);
  expect(lines.some((line) => line.source === "mic")).toBe(false);
  expect(turns).toEqual(
    splitFinals(speaker).map((final) => ({
      source: "system",
      text: final.text,
      ...(speaker === undefined ? {} : { speaker }),
    })),
  );
}

test.each([
  ["with speaker", 0],
  ["without speaker", undefined],
] as const)("split contiguous playback hides the microphone echo %s before and after", (_label, speaker) => {
  for (const micTime of [5600, 5800]) {
    expectSplitEchoSuppressed(speaker, [micEcho(micTime)]);
  }
});

const longSplitFinals = (speaker?: number): FinalSegment[] => {
  const [first, second] = splitFinals(speaker);
  return [
    { ...first, captured_at: 4000 },
    { ...second, duration_ms: 3400, captured_at: 7600 },
  ];
};

test("long second final hides its microphone echo beyond the first window in feed and memory", () => {
  const lines = conversation(
    echoStatus([...longSplitFinals(0), laterQuestion(0)], [micEcho(7600)]),
  );
  expect({
    feed: lines.some((line) => line.source === "mic"),
    memory: recentTurns(lines, "system:1:3", 0, 0).some((turn) => turn.source === "mic"),
  }).toEqual({ feed: false, memory: false });
});

test("long second final keeps microphones beyond its window or first final older than its duration", () => {
  const system = longSplitFinals(0);
  const late = conversation(
    echoStatus(
      [{ ...system[0], captured_at: 7000 }, system[1], laterQuestion(0)],
      [micEcho(9601)],
    ),
  );
  const oldFirst = conversation(
    echoStatus(
      [{ ...system[0], captured_at: 2199 }, system[1], laterQuestion(0)],
      [micEcho(7600)],
    ),
  );
  expect(late.some((line) => line.source === "mic")).toBe(true);
  expect(oldFirst.some((line) => line.source === "mic")).toBe(true);
});

test("one system final hides its microphone echo before and after arrival in both views", () => {
  const single = { ...splitFinals(0)[0], duration_ms: 3400, captured_at: 5700, text: echoSentence };
  const results = [5600, 5800].map((micTime) => {
    const lines = conversation(echoStatus([single, laterQuestion()], [micEcho(micTime)]));
    return { lines, turns: recentTurns(lines, "system:1:3", 0, 0) };
  });
  expect(results.every(({ lines }) => lines.every((line) => line.source === "system"))).toBe(true);
  expect(
    results.every(
      ({ turns }) =>
        turns.length > 0 && turns.every((turn) => turn.source === "system"),
    ),
  ).toBe(true);
});

test("split playback preserves extra user speech, changed numbers and negations", () => {
  const variants = [
    micEcho(5800, `${echoSentence} Yes exactly`),
    micEcho(5800, echoSentence.replace("100", "1000"), 2),
    micEcho(5800, echoSentence.replace("can", "cannot"), 3),
  ];
  const lines = conversation(
    echoStatus([...splitFinals(0), laterQuestion(0)], variants),
  );
  const turns = recentTurns(lines, "system:1:3", 0, 0);
  const expected = variants.map((variant) => variant.text).sort();
  expect(lines.filter((line) => line.source === "mic").map((line) => line.text).sort()).toEqual(expected);
  expect(turns.filter((turn) => turn.source === "mic").map((turn) => turn.text).sort()).toEqual(expected);
});

test("split playback hides a copy within 150 ms provider tolerance but keeps temporal separation", () => {
  expectSplitEchoSuppressed(0, [micEcho(5800)], [
    splitFinals(0)[0],
    { ...splitFinals(0)[1], start_ms: 1750, duration_ms: 1650 },
    laterQuestion(0),
  ]);
  const gapped = [
    splitFinals(0)[0],
    { ...splitFinals(0)[1], start_ms: 1751, duration_ms: 1649 },
    laterQuestion(0),
  ];
  const late = conversation(echoStatus([...splitFinals(0), { ...laterQuestion(0), captured_at: 11000 }], [
    micEcho(7800),
  ]));
  expect(conversation(echoStatus(gapped, [micEcho(5800)])).some(
    (line) => line.source === "mic" && line.text === echoSentence,
  )).toBe(true);
  expect(late.some((line) => line.source === "mic" && line.text === echoSentence)).toBe(true);
});

test("contiguous system finals from different connections do not hide a microphone copy", () => {
  const reconnected = [splitFinals(0)[0], { ...splitFinals(0)[1], connection: 5 }];
  const lines = conversation(
    echoStatus([...reconnected, laterQuestion(0)], [micEcho(5800)]),
  );
  expect(lines.some((line) => line.source === "mic" && line.text === echoSentence)).toBe(true);
});

test("Spanish transcription is explicit and conversation pairs colliding ids by source", async () => {
  vi.mocked(invoke).mockReset();
  await setCapture("system", true, "0123456789abcdef", true, true, "es");
  expect(invoke).toHaveBeenCalledWith("set_capture", {
    source:"system",active:true,output:"0123456789abcdef",transcribe:"es",translate:true,
  });
  const segment = {id:1,text:"Hola",start_ms:0,duration_ms:200,captured_at:1000};
  vi.mocked(invoke).mockResolvedValueOnce(events(meter,meter,
    {...transcript,finals:[{...segment,text:"Hello"}]},
    {...transcript,language:"es",finals:[{...segment,captured_at:2000}]},
    translationFor(1,{segments:[{segment_id:1,text:"Hola"}]}),
    translationFor(1,{segments:[{segment_id:1,text:"Hello"}]})));
  expect(conversation(await audioStatus())).toMatchObject([
    {key:"system:1:1",language:"es",translation:"Hello"},
    {key:"mic:1:1",language:"en",translation:"Hola"},
  ]);
});

test("translation opt-in is one-shot per start, requires transcription and reflects active state", async () => {
  vi.mocked(invoke).mockReset();
  expect(() => setCapture("mic", true, "0123456789abcdef", false, true)).toThrow(
    "Enable transcription before translation",
  );
  await setCapture("mic", true, "0123456789abcdef", true, true);
  expect(invoke).toHaveBeenLastCalledWith("set_capture", {
    source: "mic",
    active: true,
    input: "0123456789abcdef",
    transcribe: true,
    translate: true,
  });
  await setCapture("mic", true, "0123456789abcdef", true, false);
  expect(invoke).toHaveBeenLastCalledWith("set_capture", {
    source: "mic",
    active: true,
    input: "0123456789abcdef",
    transcribe: true,
  });
  const sttOnly = setConsent(initialConsent, "mic", true);
  const translationOnly = setConsent(initialConsent, "system", true);
  expect(sttOnly).toEqual({ mic: true, system: false });
  expect(translationOnly).toEqual({ mic: false, system: true });
  const both = setConsent(setConsent(initialConsent, "mic", true), "system", true);
  const started = consumeConsent(both, "mic", true);
  expect(started).toEqual({ intended: true, next: { mic: false, system: true } });
  expect(consumeConsent(both, "mic", false)).toEqual({
    intended: false,
    next: { mic: false, system: true },
  });
  expect(clearConsent(started.next, "system")).toEqual(initialConsent);
  expect(setConsent(initialConsent, "mic", false)).toBe(initialConsent);
  expect(sttOnly).toEqual({ mic: true, system: false });
  expect(translationOnly).toEqual({ mic: false, system: true });
  expect(isRemoteTranslation(translationFor(1, { phase: "active" }))).toBe(true);
  expect(isRemoteTranslation(translationFor(1, { phase: "failed" }))).toBe(false);
  expect(
    displayedTranslateConsent(
      true,
      initialConsent,
      "mic",
      translationFor(1, { phase: "active" }),
    ),
  ).toBe(true);
  expect(
    displayedTranslateConsent(
      true,
      both,
      "mic",
      translationFor(1, { phase: "failed" }),
    ),
  ).toBe(false);
  expect(displayedTranslateConsent(false, both, "system", undefined)).toBe(true);
  expect(
    displayedTranslateConsent(
      false,
      initialConsent,
      "mic",
      translationFor(1, { phase: "active" }),
    ),
  ).toBe(false);

  const idle: Meter = { ...meter, phase: "idle", peak: 0 };
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValueOnce(undefined).mockResolvedValueOnce(events(idle, idle));
  expect(await applyCaptureChange("mic", true, "0123456789abcdef", true, true)).toEqual({
    sources: [source(idle), source(idle)],
    error: undefined,
    unavailable: false,
  });
  expect(invoke).toHaveBeenNthCalledWith(1, "set_capture", {
    source: "mic",
    active: true,
    input: "0123456789abcdef",
    transcribe: true,
    translate: true,
  });
});

test("translation updates merge independently by session and sequence", () => {
  const listening = translationFor(1, {
    sequence: 3,
    phase: "active",
    metrics: { final_requests: 1, preview_requests: 3, completed: 1, latency_ms_total: 400 },
  });
  const updated = translationFor(1, {
    sequence: 4,
    phase: "active",
    segments: [{ segment_id: 7, text: "Siete" }],
    latency_ms: 50,
    metrics: { final_requests: 2, preview_requests: 5, completed: 2, latency_ms_total: 900 },
  });
  const current = latestSources(
    [source(meter, transcript, listening), source(meter)],
    [source(meter, transcript, updated), source(meter)],
  );
  expect(current[0].translation).toEqual(updated);
  const stale = latestSources(current, [source(meter, transcript, listening), source(meter)]);
  expect(stale).toBe(current);
  const restarted = translationFor(2);
  const next = latestSources(
    current,
    [
      source({ ...meter, session: 2 }, { ...transcript, session: 2 }, restarted),
      source(meter),
    ],
  );
  expect(next[0].translation.session).toBe(2);
  expect(next[0].translation.phase).toBe("off");
});
test("one-shot consent prechecks both sources and starting one preserves the other", () => {
  const state = setConsent(setConsent(initialConsent, "mic", true), "system", true);
  expect(setConsent(state, "mic", true)).toBe(state);
  const started = consumeConsent(state, "mic", true);
  expect(started.intended).toBe(true);
  expect(started.next).toEqual({ mic: false, system: true });
  expect(displayedConsent(false, started.next, "mic", undefined)).toBe(false);
  expect(displayedConsent(false, started.next, "system", undefined)).toBe(true);
  const second = consumeConsent(started.next, "system", true);
  expect(second.intended).toBe(true);
  expect(second.next).toEqual({ mic: false, system: false });
});

test("immediate failed start clears only that source consent and returns controlError", async () => {
  const both = setConsent(setConsent(initialConsent, "mic", true), "system", true);
  const started = consumeConsent(both, "mic", true);
  const idle: Meter = { ...meter, phase: "idle", sequence: 5, peak: 0 };
  vi.mocked(invoke).mockReset();
  const missingKey =
    "No Deepgram API key is available. Save one in the macOS Keychain or set DEEPGRAM_API_KEY.";
  vi.mocked(invoke)
    .mockRejectedValueOnce(missingKey)
    .mockResolvedValueOnce(events(idle, idle));
  const outcome = await applyCaptureChange("mic", true, "0123456789abcdef", started.intended);
  expect(outcome).toEqual({
    sources: [source(idle), source(idle)],
    error: missingKey,
    unavailable: false,
  });
  expect(displayedConsent(false, started.next, "mic", undefined)).toBe(false);
  expect(displayedConsent(false, started.next, "system", undefined)).toBe(true);
  expect(invoke).toHaveBeenNthCalledWith(1, "set_capture", {
    source: "mic",
    active: true,
    input: "0123456789abcdef",
    transcribe: true,
  });
  expect(invoke).toHaveBeenNthCalledWith(2, "audio_status", { wait: false });
});

test("manual refresh or device change clears only the affected source consent", () => {
  const both = setConsent(setConsent(initialConsent, "mic", true), "system", true);
  expect(clearConsent(both, "system")).toEqual({ mic: true, system: false });
  expect(clearConsent(both, "mic")).toEqual({ mic: false, system: true });
  expect(clearConsent(initialConsent, "mic")).toBe(initialConsent);
});

test("per-source pending flags isolate concurrent source changes", () => {
  const micPending = setSourcePending(initialPending, "mic", "start");
  expect(micPending).toEqual({ mic: "start", system: null });
  expect(setSourcePending(micPending, "mic", "start")).toBe(micPending);
  const bothPending = setSourcePending(micPending, "system", "start");
  expect(bothPending).toEqual({ mic: "start", system: "start" });
  const systemDone = setSourcePending(bothPending, "system", null);
  expect(systemDone).toEqual({ mic: "start", system: null });
  expect(setSourcePending(systemDone, "mic", null)).toEqual(initialPending);
});

test("pending start allows an immediate same-source stop and rejects double requests", () => {
  const tracker = createRequestTracker();
  const start = beginSourceRequest(tracker, "mic", "start");
  if (start === null) throw new Error("start should be accepted");
  expect(beginSourceRequest(tracker, "mic", "start")).toBeNull();
  const stop = beginSourceRequest(tracker, "mic", "stop");
  if (stop === null) throw new Error("stop should be accepted while start is pending");
  expect(stop).not.toBe(start);
  expect(beginSourceRequest(tracker, "mic", "stop")).toBeNull();
  expect(requestIsCurrent(tracker, "mic", start)).toBe(false);
  expect(finishSourceRequest(tracker, "mic", start)).toBe(false);
  expect(tracker.pending.mic).toBe("stop");
  expect(requestIsCurrent(tracker, "mic", stop)).toBe(true);
  expect(finishSourceRequest(tracker, "mic", stop)).toBe(true);
  expect(tracker.pending.mic).toBeNull();
});

test("stale completions after stop or newer start are ignored and sources stay independent", () => {
  const tracker = createRequestTracker();
  const first = beginSourceRequest(tracker, "mic", "start");
  if (first === null) throw new Error("start should be accepted");
  const stop = beginSourceRequest(tracker, "mic", "stop");
  if (stop === null) throw new Error("stop should be accepted");
  expect(finishSourceRequest(tracker, "mic", first)).toBe(false);
  expect(tracker.pending.mic).toBe("stop");
  expect(finishSourceRequest(tracker, "mic", stop)).toBe(true);
  const newer = beginSourceRequest(tracker, "mic", "start");
  if (newer === null) throw new Error("newer start should be accepted");
  expect(finishSourceRequest(tracker, "mic", first)).toBe(false);
  expect(tracker.pending.mic).toBe("start");
  const system = beginSourceRequest(tracker, "system", "start");
  if (system === null) throw new Error("system start should be accepted");
  expect(system).not.toBe(newer);
  expect(tracker.pending).toEqual({ mic: "start", system: "start" });
  expect(finishSourceRequest(tracker, "mic", newer)).toBe(true);
  expect(tracker.pending).toEqual({ mic: null, system: "start" });
});

test("control mode exposes Stop while a start is pending on the same source", () => {
  expect(captureControlMode(false, null)).toBe("start");
  expect(captureControlMode(true, null)).toBe("stop");
  expect(captureControlMode(false, "start")).toBe("stop");
  expect(captureControlMode(true, "start")).toBe("stop");
  expect(captureControlMode(false, "stop")).toBe("busy");
  expect(captureControlMode(true, "stop")).toBe("busy");
});

test("active checkbox reflects native remote phases after reload and ignores stale intent", () => {
  const reloaded = initialConsent;
  for (const phase of ["connecting", "listening", "reconnecting"] as const) {
    const t = { ...transcript, phase };
    expect(isRemoteTranscription(t)).toBe(true);
    expect(displayedConsent(true, reloaded, "mic", t)).toBe(true);
  }
  for (const phase of ["off", "failed"] as const) {
    const t = { ...transcript, phase };
    expect(isRemoteTranscription(t)).toBe(false);
    expect(displayedConsent(true, setConsent(initialConsent, "mic", true), "mic", t)).toBe(false);
  }
  expect(
    displayedConsent(false, setConsent(initialConsent, "mic", true), "mic", {
      ...transcript,
      phase: "listening",
    }),
  ).toBe(true);
});

test("capture change errors use safe controlError text and report unavailable status", async () => {
  expect(controlErrorMessage("macOS Keychain access was denied.")).toBe(
    "macOS Keychain access was denied.",
  );
  expect(controlErrorMessage(new Error("raw"))).toBe("Could not update audio capture controls.");
  expect(controlErrorMessage("")).toBe("Could not update audio capture controls.");
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke)
    .mockRejectedValueOnce(new Error("ipc failure"))
    .mockRejectedValueOnce(new Error("status failure"));
  expect(await applyCaptureChange("mic", false, undefined, false)).toEqual({
    error: "Could not update audio capture controls.",
    unavailable: true,
  });
  const idle: Meter = { ...meter, phase: "idle", peak: 0 };
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValueOnce(undefined).mockResolvedValueOnce(events(idle, idle));
  expect(await applyCaptureChange("system", true, "abcdef0123456789", false)).toEqual({
    sources: [source(idle), source(idle)],
    error: undefined,
    unavailable: false,
  });
  expect(invoke).toHaveBeenNthCalledWith(1, "set_capture", {
    source: "system",
    active: true,
    output: "abcdef0123456789",
  });
});
