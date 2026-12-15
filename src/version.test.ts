import { invoke } from "@tauri-apps/api/core";
import { expect, test, vi } from "vitest";
import { appVersion } from "./version";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

test("reads the version from the native command", async () => {
  vi.mocked(invoke).mockResolvedValueOnce("1.12.3");
  await expect(appVersion()).resolves.toBe("1.12.3");
  expect(invoke).toHaveBeenCalledWith("app_version");
});

test("rejects unexpected IPC payloads", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ version: "1.12.3" });
  await expect(appVersion()).rejects.toThrow("Invalid native version");
});

test("propagates invocation failures", async () => {
  vi.mocked(invoke).mockRejectedValueOnce(new Error("IPC unavailable"));
  await expect(appVersion()).rejects.toThrow("IPC unavailable");
});
