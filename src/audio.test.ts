import { invoke } from "@tauri-apps/api/core";
import { expect, test, vi } from "vitest";
import {
  audioStatus,
  latestSources,
  type Meter,
  microphoneInputs,
  type SourceStatus,
  type Sources,
  setCapture,
  systemOutputs,
  type Transcript,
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

function events(
  mic: unknown,
  system: unknown,
  micTranscript: unknown = transcript,
  systemTranscript: unknown = transcript,
) {
  return [
    { source: "mic", meter: mic, transcription: micTranscript },
    { source: "system", meter: system, transcription: systemTranscript },
  ];
}

function source(m: Meter, t: Transcript = transcript): SourceStatus {
  return { meter: m, transcription: t };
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
    initial.resolve(
      events(
        { ...meter, session: 2, sequence: 1 },
        { ...meter, session: 2 },
        { ...transcript, session: 2 },
        { ...transcript, session: 2 },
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
