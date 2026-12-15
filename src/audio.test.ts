import { invoke } from "@tauri-apps/api/core";
import { expect, test, vi } from "vitest";
import { audioStatus, microphoneInputs, setCapture } from "./audio";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const meter = {
  input: null,
  phase: "running",
  rate: 48000,
  channels: 2,
  peak: 0.5,
  signal_seen: true,
  frames: 4800,
  dropped: 0,
  error: null,
};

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
  vi.mocked(invoke).mockResolvedValueOnce(pair);
  expect(await audioStatus()).toEqual(pair);
  await setCapture("mic", false);
  expect(invoke).toHaveBeenLastCalledWith("set_capture", { source: "mic", active: false });
});

test("rejects invalid meter and state data", async () => {
  for (const invalid of [{ peak: 2 }, { dropped: -1 }, { phase: "unknown" }]) {
    vi.mocked(invoke).mockResolvedValueOnce([meter, { ...meter, ...invalid }]);
    await expect(audioStatus()).rejects.toThrow("Invalid audio status");
  }
});
