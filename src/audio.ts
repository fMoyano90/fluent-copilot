import { invoke } from "@tauri-apps/api/core";

export type Source = "mic" | "system";

export const phases = {
  idle: "Stopped",
  starting: "Starting · Check for a macOS permission prompt",
  running: "Capture open",
  stalled: "Capture open · No frames for 2 seconds. Check access and device.",
  stopping: "Stopping · Waiting for device release",
  failed: "Capture failed",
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
    [m.session, m.sequence, m.elapsed_ms, m.rate, m.channels, m.frames, m.dropped].every(
      (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0,
    ) &&
    (m.error === null || typeof m.error === "string")
  );
}

interface AudioEvent {
  source: Source;
  meter: Meter;
}

function isEvent(value: unknown, source: Source): value is AudioEvent {
  return (
    !!value &&
    typeof value === "object" &&
    "source" in value &&
    value.source === source &&
    "meter" in value &&
    isMeter(value.meter) &&
    (source === "mic" ? value.meter.output : value.meter.input) === null
  );
}

export type Meters = [Meter, Meter];

export async function audioStatus(wait = false): Promise<Meters> {
  const result = await invoke<unknown>("audio_status", { wait });
  if (
    !Array.isArray(result) ||
    result.length !== 2 ||
    !isEvent(result[0], "mic") ||
    !isEvent(result[1], "system")
  ) {
    throw new Error("Invalid audio status");
  }
  return [result[0].meter, result[1].meter];
}

export function watchAudio(onReading: (meters: Meters | null) => void): () => void {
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

export function latestMeters(previous: Meters | undefined, incoming: Meters): Meters {
  if (!previous) return incoming;
  function latest(current: Meter, next: Meter) {
    return next.session > current.session ||
      (next.session === current.session && next.sequence > current.sequence)
      ? next
      : current;
  }
  const mic = latest(previous[0], incoming[0]);
  const system = latest(previous[1], incoming[1]);
  return mic === previous[0] && system === previous[1] ? previous : [mic, system];
}

export function setCapture(source: Source, active: boolean, selected?: string) {
  if (!active) return invoke<void>("set_capture", { source, active });
  if (!selected || !deviceKey.test(selected)) {
    throw new Error(source === "mic" ? "Select a microphone" : "Select an output");
  }
  return invoke<void>("set_capture", {
    source,
    active,
    [source === "mic" ? "input" : "output"]: selected,
  });
}
