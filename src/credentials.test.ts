import { invoke } from "@tauri-apps/api/core";
import { expect, test, vi } from "vitest";
import {
  type CredentialStatus,
  credentialErrorMessage,
  credentialStateReducer,
  credentialStatus,
  credentialStatusTexts,
  deleteDeepgramKey,
  deleteOpenaiKey,
  initialCredentialState,
  isCredentialPresenceKnown,
  openaiCredentialErrorMessage,
  openaiCredentialStatus,
  openaiCredentialStatusTexts,
  saveDeepgramKey,
  saveOpenaiKey,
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
  expect(
    credentialErrorMessage(
      "DEEPGRAM_API_KEY is set but empty or invalid. Set a valid key or unset DEEPGRAM_API_KEY to use the saved macOS Keychain key.",
    ),
  ).toBe(
    "DEEPGRAM_API_KEY is set but empty or invalid. Set a valid key or unset DEEPGRAM_API_KEY to use the saved macOS Keychain key.",
  );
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

test("rejected refresh invalidates stale known credential status", () => {
  let state = credentialStateReducer(initialCredentialState, {
    type: "success",
    status: saved,
  });
  expect(isCredentialPresenceKnown(state.status)).toBe(true);
  state = credentialStateReducer(state, { type: "begin" });
  expect(state.busy).toBe(true);
  expect(isCredentialPresenceKnown(state.status)).toBe(true);
  state = credentialStateReducer(state, {
    type: "failure",
    error: "Could not check the macOS Keychain credential status.",
  });
  expect(state.busy).toBe(false);
  expect(state.status).toBeUndefined();
  expect(state.error).toBe("Could not check the macOS Keychain credential status.");
  expect(isCredentialPresenceKnown(state.status)).toBe(false);
});

test("uncertain credential write failures invalidate status while local rejection preserves it", () => {
  const known = credentialStateReducer(initialCredentialState, {
    type: "success",
    status: saved,
  });
  const rejected = credentialStateReducer(known, {
    type: "reject",
    error: "Enter a Deepgram API key to save.",
  });
  expect(rejected.status).toEqual(saved);
  expect(rejected.error).toBe("Enter a Deepgram API key to save.");
  const starting = credentialStateReducer(known, { type: "begin" });
  expect(starting.busy).toBe(true);
  expect(starting.error).toBeUndefined();
  const saveFailed = credentialStateReducer(starting, {
    type: "failure",
    error: "Could not save the Deepgram key in the macOS Keychain.",
  });
  expect(saveFailed.status).toBeUndefined();
  expect(saveFailed.busy).toBe(false);
  expect(isCredentialPresenceKnown(saveFailed.status)).toBe(false);
  const deleteFailed = credentialStateReducer(known, {
    type: "failure",
    error: "Could not delete the Deepgram key from the macOS Keychain.",
  });
  expect(deleteFailed.status).toBeUndefined();
  expect(deleteFailed.busy).toBe(false);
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
  expect(invalid.environment).toContain("unset");
  expect(invalid.environment).toContain("Keychain");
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

test("OpenAI credential uses its own commands, errors and env override labels", async () => {
  const openaiSaved: CredentialStatus = {
    keychain_stored: true,
    keychain_error: null,
    env_override: false,
    env_override_valid: false,
    source: "keychain",
  };
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValueOnce(openaiSaved);
  await expect(openaiCredentialStatus()).resolves.toEqual(openaiSaved);
  expect(invoke).toHaveBeenLastCalledWith("openai_credential_status");
  vi.mocked(invoke).mockResolvedValueOnce(openaiSaved);
  const synthetic = "synthetic-openai-test-key";
  const savedResult = await saveOpenaiKey(synthetic);
  expect(invoke).toHaveBeenLastCalledWith("save_openai_key", { key: synthetic });
  expect(JSON.stringify(savedResult)).not.toContain(synthetic);
  vi.mocked(invoke).mockResolvedValueOnce({
    ...openaiSaved,
    keychain_stored: false,
    source: "none",
  });
  await expect(deleteOpenaiKey()).resolves.toEqual({
    ...openaiSaved,
    keychain_stored: false,
    source: "none",
  });
  expect(invoke).toHaveBeenLastCalledWith("delete_openai_key");

  const openaiDenied =
    "macOS Keychain access was denied. Allow access or use OPENAI_API_KEY in the environment.";
  for (const invalid of [
    { ...openaiSaved, source: "saved" },
    { ...openaiSaved, keychain_error: keychainDenied },
    { ...openaiSaved, keychain_stored: false, source: "unavailable" },
    { ...openaiSaved, keychain_error: "raw synthetic-openai-test-key" },
  ]) {
    vi.mocked(invoke).mockResolvedValueOnce(invalid);
    await expect(openaiCredentialStatus()).rejects.toThrow("Invalid credential status");
  }
  vi.mocked(invoke).mockResolvedValueOnce({
    ...openaiSaved,
    keychain_stored: false,
    keychain_error: openaiDenied,
    source: "unavailable",
  });
  await expect(openaiCredentialStatus()).resolves.toEqual({
    ...openaiSaved,
    keychain_stored: false,
    keychain_error: openaiDenied,
    source: "unavailable",
  });

  const openaiMissing =
    "No OpenAI API key is available. Save one in the macOS Keychain or set OPENAI_API_KEY.";
  const openaiInvalidOverride =
    "OPENAI_API_KEY is set but empty or invalid. Set a valid key or unset OPENAI_API_KEY to use the saved macOS Keychain key.";
  expect(openaiCredentialErrorMessage(openaiMissing)).toBe(openaiMissing);
  expect(openaiCredentialErrorMessage(openaiInvalidOverride)).toBe(openaiInvalidOverride);
  expect(openaiCredentialErrorMessage(openaiDenied)).toBe(openaiDenied);
  for (const unknown of [
    keychainDenied,
    "No Deepgram API key is available. Save one in the macOS Keychain or set DEEPGRAM_API_KEY.",
    "raw synthetic-openai-test-key",
    new Error("synthetic-openai-test-key"),
    "",
  ]) {
    expect(openaiCredentialErrorMessage(unknown)).toBe(
      "Could not update the OpenAI key. Try again.",
    );
  }
  expect(credentialErrorMessage(openaiMissing)).toBe(
    "Could not update the Deepgram key. Try again.",
  );

  const environment = openaiCredentialStatusTexts({
    ...openaiSaved,
    env_override: true,
    env_override_valid: true,
    source: "environment",
  });
  expect(environment.source).toContain("OPENAI_API_KEY environment override");
  expect(environment.environment).toContain("OPENAI_API_KEY is set in the environment");
  expect(environment.environment).toContain("never imported");
  const invalid = openaiCredentialStatusTexts({
    ...openaiSaved,
    env_override: true,
    env_override_valid: false,
    source: "environment",
  });
  expect(invalid.environment).toContain("OPENAI_API_KEY is set in the environment");
  expect(invalid.environment).toContain("invalid");
  expect(invalid.environment).toContain("unset");
  expect(openaiCredentialStatusTexts(openaiSaved).environment).toBe(
    "OPENAI_API_KEY environment override: not set.",
  );
  expect(credentialStatusTexts(saved).environment).toBe(
    "DEEPGRAM_API_KEY environment override: not set.",
  );
});
