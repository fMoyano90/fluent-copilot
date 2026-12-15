import { invoke } from "@tauri-apps/api/core";
import { expect, test, vi } from "vitest";
import {
  audioStatus,
  latestMeters,
  type Meter,
  microphoneInputs,
  type Meters,
  setCapture,
  systemOutputs,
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

function events(mic: unknown, system: unknown) {
  return [
    { source: "mic", meter: mic },
    { source: "system", meter: system },
  ];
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
    const readings: (Meters | null)[] = [];
    const stop = watchAudio((next) => readings.push(next));
    initial.resolve(events(meter, meter));
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenLastCalledWith("audio_status", { wait: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(invoke).toHaveBeenCalledTimes(2);
    stop();
    waiting.resolve(events({ ...meter, sequence: 5 }, meter));
    await vi.advanceTimersByTimeAsync(1000);
    expect(readings).toEqual([[meter, meter]]);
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
    let view: Meters | undefined;
    const stop = watchAudio((next) => {
      if (next) view = latestMeters(view, next);
    });
    initial.resolve(events({ ...meter, session: 2, sequence: 1 }, meter));
    await vi.advanceTimersByTimeAsync(0);
    changed.resolve(events({ ...meter, session: 1 }, meter));
    if (!view) throw new Error("Missing watcher reading");
    view = latestMeters(view, await pendingChange);
    expect(view[0].session).toBe(2);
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
  const current = latestMeters([stopped, meter], [meter, restarted]);
  expect(current).toEqual([stopped, restarted]);
  expect(latestMeters(current, [meter, stopped])).toBe(current);
});

test("waits for changes and rejects misrouted events", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(events(meter, meter).reverse());
  await expect(audioStatus(true)).rejects.toThrow("Invalid audio status");
  expect(invoke).toHaveBeenLastCalledWith("audio_status", { wait: true });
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
  const pair = [meter, { ...meter, phase: "idle", peak: 0 }];
  vi.mocked(invoke).mockResolvedValueOnce(events(pair[0], pair[1]));
  expect(await audioStatus()).toEqual(pair);
  await setCapture("mic", false);
  expect(invoke).toHaveBeenLastCalledWith("set_capture", { source: "mic", active: false });
});

test("rejects invalid meter and state data", async () => {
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
});
