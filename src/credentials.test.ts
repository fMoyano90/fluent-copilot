import { invoke } from "@tauri-apps/api/core";
import { expect, test, vi } from "vitest";
import {
  type CredentialStatus,
  credentialErrorMessage,
  credentialStatus,
  credentialStatusTexts,
  deleteDeepgramKey,
  isCredentialPresenceKnown,
  saveDeepgramKey,
} from "./credentials";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const keychainDenied =
  "macOS Keychain access was denied. Allow access or use DEEPGRAM_API_KEY in the environment.";

const saved: CredentialStatus = {
  keychain_stored: true,
  keychain_error: null,
  env_override: false,
  env_override_valid: false,
  source: "keychain",
};

test("reads credential status and rejects invalid payloads without a key field", async () => {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValueOnce(saved);
  await expect(credentialStatus()).resolves.toEqual(saved);
  expect(invoke).toHaveBeenLastCalledWith("credential_status");
  for (const invalid of [
    null,
    {},
    { ...saved, source: "saved" },
    { ...saved, keychain_stored: "yes" },
    { ...saved, keychain_error: 5 },
    { ...saved, keychain_error: "raw secret synthetic-test-key" },
    { ...saved, keychain_error: "macOS Keychain access was denied." },
    { ...saved, env_override: 1 },
    { ...saved, env_override_valid: null },
    { ...saved, keychain_stored: false, source: "unavailable" },
  ]) {
    vi.mocked(invoke).mockResolvedValueOnce(invalid);
    await expect(credentialStatus()).rejects.toThrow("Invalid credential status");
  }
});

test("save sends the synthetic key only to the save command and returns no key", async () => {
  const synthetic = "synthetic-test-key";
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValueOnce(saved);
  const result = await saveDeepgramKey(synthetic);
  expect(invoke).toHaveBeenLastCalledWith("save_deepgram_key", { key: synthetic });
  expect(result).toEqual(saved);
  expect(JSON.stringify(result)).not.toContain(synthetic);
});

test("delete invokes the delete command and only allowlisted static errors pass through", async () => {
  const removed: CredentialStatus = {
    ...saved,
    keychain_stored: false,
    source: "none",
  };
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValueOnce(removed);
  await expect(deleteDeepgramKey()).resolves.toEqual(removed);
  expect(invoke).toHaveBeenLastCalledWith("delete_deepgram_key");
  vi.mocked(invoke).mockRejectedValueOnce("macOS Keychain denied deleting the Deepgram key.");
  await expect(deleteDeepgramKey()).rejects.toBe(
    "macOS Keychain denied deleting the Deepgram key.",
  );
  expect(credentialErrorMessage(keychainDenied)).toBe(keychainDenied);
  expect(
    credentialErrorMessage("macOS Keychain denied saving the Deepgram key."),
  ).toBe("macOS Keychain denied saving the Deepgram key.");
  for (const unknown of [
    "macOS Keychain access was denied.",
    "raw synthetic-test-key",
    new Error("synthetic-test-key"),
    "",
  ]) {
    expect(credentialErrorMessage(unknown)).toBe("Could not update the Deepgram key. Try again.");
  }
});

test("unknown keychain presence is distinct from a known saved or missing entry", () => {
  expect(isCredentialPresenceKnown(undefined)).toBe(false);
  expect(isCredentialPresenceKnown(saved)).toBe(true);
  expect(isCredentialPresenceKnown({ ...saved, keychain_stored: false, source: "none" })).toBe(
    true,
  );
  expect(
    isCredentialPresenceKnown({
      ...saved,
      keychain_stored: false,
      keychain_error: keychainDenied,
      source: "unavailable",
    }),
  ).toBe(false);
});

test("status text labels source and keychain state without a key", () => {
  expect(credentialStatusTexts(saved).source).toBe(
    "Effective credential source: macOS Keychain.",
  );
  const environment = credentialStatusTexts({
    ...saved,
    env_override: true,
    env_override_valid: true,
    source: "environment",
  });
  expect(environment.source).toContain("DEEPGRAM_API_KEY environment override");
  expect(environment.environment).toContain("takes precedence");
  expect(environment.environment).toContain("never imported");
  const invalid = credentialStatusTexts({
    ...saved,
    env_override: true,
    env_override_valid: false,
    source: "environment",
  });
  expect(invalid.environment).toContain("invalid");
  expect(credentialStatusTexts(saved).keychain).toContain("saved");
  const denied = credentialStatusTexts({
    ...saved,
    keychain_stored: false,
    keychain_error: keychainDenied,
    source: "unavailable",
  });
  expect(denied.keychain).toContain("access was denied");
  expect(denied.source).toContain("unavailable");
});
