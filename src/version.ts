import { invoke } from "@tauri-apps/api/core";

export async function appVersion(): Promise<string> {
  const version = await invoke<unknown>("app_version");
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error("Invalid native version");
  }
  return version;
}
