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
  phase: keyof typeof phases;
  input: string | null;
  peak: number;
  signal_seen: boolean;
  rate: number;
  channels: number;
  frames: number;
  dropped: number;
  error: string | null;
}

const inputKey = /^[0-9a-f]{16}$/;

export const permissions = {
  authorized: "Microphone access allowed",
  undetermined: "macOS will ask for access when you start",
  denied: "Allow access in System Settings → Privacy & Security → Microphone, then refresh.",
  restricted: "Microphone access is restricted by system policy.",
  unknown: "Cannot verify microphone access. Refresh and try again.",
};

export interface Inputs {
  devices: { id: string; name: string }[];
  permission: keyof typeof permissions;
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
    !data.devices.every(
      (d) => d && typeof d.id === "string" && inputKey.test(d.id) && typeof d.name === "string",
    )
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
    (m.input === null || (typeof m.input === "string" && inputKey.test(m.input))) &&
    typeof m.peak === "number" &&
    m.peak >= 0 &&
    m.peak <= 1 &&
    typeof m.signal_seen === "boolean" &&
    [m.rate, m.channels, m.frames, m.dropped].every(
      (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0,
    ) &&
    (m.error === null || typeof m.error === "string")
  );
}

export async function audioStatus(): Promise<[Meter, Meter]> {
  const result = await invoke<unknown>("audio_status");
  if (!Array.isArray(result) || result.length !== 2 || !result.every(isMeter)) {
    throw new Error("Invalid audio status");
  }
  return [result[0], result[1]];
}

export function setCapture(source: Source, active: boolean, input?: string) {
  if (source === "mic" && active) {
    if (!input || !inputKey.test(input)) throw new Error("Select a microphone");
    return invoke<void>("set_capture", { source, active, input });
  }
  return invoke<void>("set_capture", { source, active });
}
