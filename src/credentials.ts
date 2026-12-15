import { invoke } from "@tauri-apps/api/core";

export const credentialSourceLabels = {
  environment: "DEEPGRAM_API_KEY environment override",
  keychain: "macOS Keychain",
  unavailable: "macOS Keychain unavailable",
  none: "Not configured",
} as const;

export type CredentialSource = keyof typeof credentialSourceLabels;

export interface CredentialStatus {
  keychain_stored: boolean;
  keychain_error: string | null;
  env_override: boolean;
  env_override_valid: boolean;
  source: CredentialSource;
}

const genericCredentialError = "Could not update the Deepgram key. Try again.";

const knownCredentialErrors = new Set([
  "No Deepgram API key is available. Save one in the macOS Keychain or set DEEPGRAM_API_KEY.",
  "The Deepgram API key contains invalid characters.",
  "DEEPGRAM_API_KEY is set but empty or invalid. Set a valid key or unset DEEPGRAM_API_KEY to use the saved macOS Keychain key.",
  "macOS Keychain access was denied. Allow access or use DEEPGRAM_API_KEY in the environment.",
  "Could not read the saved Deepgram key from the macOS Keychain.",
  "macOS Keychain denied saving the Deepgram key.",
  "Could not save the Deepgram key in the macOS Keychain.",
  "macOS Keychain denied deleting the Deepgram key.",
  "Could not delete the Deepgram key from the macOS Keychain.",
  "Could not check the macOS Keychain credential status.",
]);

const knownKeychainStatusErrors = new Set([
  "macOS Keychain access was denied. Allow access or use DEEPGRAM_API_KEY in the environment.",
  "Could not check the macOS Keychain credential status.",
]);

function isCredentialStatus(value: unknown): value is CredentialStatus {
  if (!value || typeof value !== "object") return false;
  const status = value as Record<string, unknown>;
  return (
    typeof status.keychain_stored === "boolean" &&
    (status.keychain_error === null ||
      (typeof status.keychain_error === "string" &&
        knownKeychainStatusErrors.has(status.keychain_error))) &&
    typeof status.env_override === "boolean" &&
    typeof status.env_override_valid === "boolean" &&
    typeof status.source === "string" &&
    Object.hasOwn(credentialSourceLabels, status.source) &&
    (status.source !== "unavailable" || status.keychain_error !== null)
  );
}

async function readStatus(
  command: string,
  args?: Record<string, unknown>,
): Promise<CredentialStatus> {
  const data = args ? await invoke<unknown>(command, args) : await invoke<unknown>(command);
  if (!isCredentialStatus(data)) {
    throw new Error("Invalid credential status");
  }
  return data;
}

export function credentialStatus(): Promise<CredentialStatus> {
  return readStatus("credential_status");
}

export function saveDeepgramKey(key: string): Promise<CredentialStatus> {
  return readStatus("save_deepgram_key", { key });
}

export function deleteDeepgramKey(): Promise<CredentialStatus> {
  return readStatus("delete_deepgram_key");
}

export function credentialErrorMessage(error: unknown): string {
  return typeof error === "string" && knownCredentialErrors.has(error)
    ? error
    : genericCredentialError;
}

export function isCredentialPresenceKnown(
  status: CredentialStatus | undefined,
): status is CredentialStatus {
  return status !== undefined && status.keychain_error === null;
}

export interface CredentialUiState {
  status: CredentialStatus | undefined;
  error: string | undefined;
  busy: boolean;
}

export const initialCredentialState: CredentialUiState = {
  status: undefined,
  error: undefined,
  busy: true,
};

export type CredentialAction =
  | { type: "begin" }
  | { type: "success"; status: CredentialStatus }
  | { type: "failure"; error: string }
  | { type: "reject"; error: string };

export function credentialStateReducer(
  state: CredentialUiState,
  action: CredentialAction,
): CredentialUiState {
  switch (action.type) {
    case "begin":
      return { ...state, busy: true, error: undefined };
    case "success":
      return { status: action.status, error: undefined, busy: false };
    case "failure":
      return { status: undefined, error: action.error, busy: false };
    case "reject":
      return { ...state, error: action.error };
    default:
      return state;
  }
}

export function credentialStatusTexts(status: CredentialStatus) {
  const environment = status.env_override
    ? status.env_override_valid
      ? "DEEPGRAM_API_KEY is set in the environment and takes precedence over the Keychain; it is never imported automatically."
      : "DEEPGRAM_API_KEY is set in the environment but empty or invalid; fix or unset it to use the Keychain. It takes precedence and is never imported automatically."
    : "DEEPGRAM_API_KEY environment override: not set.";
  const keychain = status.keychain_error
    ? `macOS Keychain unavailable · ${status.keychain_error}`
    : status.keychain_stored
      ? "macOS Keychain: saved in this app's own entry."
      : "macOS Keychain: not saved.";
  return {
    source: `Effective credential source: ${credentialSourceLabels[status.source]}.`,
    environment,
    keychain,
  };
}
