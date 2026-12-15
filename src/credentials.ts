import { invoke } from "@tauri-apps/api/core";

export const credentialSourceLabels = {
  environment: "DEEPGRAM_API_KEY environment override",
  keychain: "macOS Keychain",
  unavailable: "macOS Keychain unavailable",
  none: "Not configured",
} as const;

export const openaiCredentialSourceLabels = {
  environment: "OPENAI_API_KEY environment override",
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

interface CredentialConfig {
  statusCommand: string;
  saveCommand: string;
  deleteCommand: string;
  labels: Record<CredentialSource, string>;
  envVar: string;
  genericError: string;
  knownErrors: Set<string>;
  knownStatusErrors: Set<string>;
}

const deepgramConfig: CredentialConfig = {
  statusCommand: "credential_status",
  saveCommand: "save_deepgram_key",
  deleteCommand: "delete_deepgram_key",
  labels: credentialSourceLabels,
  envVar: "DEEPGRAM_API_KEY",
  genericError: "Could not update the Deepgram key. Try again.",
  knownErrors: new Set([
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
  ]),
  knownStatusErrors: new Set([
    "macOS Keychain access was denied. Allow access or use DEEPGRAM_API_KEY in the environment.",
    "Could not check the macOS Keychain credential status.",
  ]),
};

const openaiConfig: CredentialConfig = {
  statusCommand: "openai_credential_status",
  saveCommand: "save_openai_key",
  deleteCommand: "delete_openai_key",
  labels: openaiCredentialSourceLabels,
  envVar: "OPENAI_API_KEY",
  genericError: "Could not update the OpenAI key. Try again.",
  knownErrors: new Set([
    "No OpenAI API key is available. Save one in the macOS Keychain or set OPENAI_API_KEY.",
    "The OpenAI API key contains invalid characters.",
    "OPENAI_API_KEY is set but empty or invalid. Set a valid key or unset OPENAI_API_KEY to use the saved macOS Keychain key.",
    "macOS Keychain access was denied. Allow access or use OPENAI_API_KEY in the environment.",
    "Could not read the saved OpenAI key from the macOS Keychain.",
    "macOS Keychain denied saving the OpenAI key.",
    "Could not save the OpenAI key in the macOS Keychain.",
    "macOS Keychain denied deleting the OpenAI key.",
    "Could not delete the OpenAI key from the macOS Keychain.",
    "Could not check the macOS Keychain OpenAI credential status.",
  ]),
  knownStatusErrors: new Set([
    "macOS Keychain access was denied. Allow access or use OPENAI_API_KEY in the environment.",
    "Could not check the macOS Keychain OpenAI credential status.",
  ]),
};

function isCredentialStatus(value: unknown, config: CredentialConfig): value is CredentialStatus {
  if (!value || typeof value !== "object") return false;
  const status = value as Record<string, unknown>;
  return (
    typeof status.keychain_stored === "boolean" &&
    (status.keychain_error === null ||
      (typeof status.keychain_error === "string" &&
        config.knownStatusErrors.has(status.keychain_error))) &&
    typeof status.env_override === "boolean" &&
    typeof status.env_override_valid === "boolean" &&
    typeof status.source === "string" &&
    Object.hasOwn(config.labels, status.source) &&
    (status.source !== "unavailable" || status.keychain_error !== null)
  );
}

async function callStatus(
  command: string,
  config: CredentialConfig,
  args?: Record<string, unknown>,
): Promise<CredentialStatus> {
  const data = args ? await invoke<unknown>(command, args) : await invoke<unknown>(command);
  if (!isCredentialStatus(data, config)) {
    throw new Error("Invalid credential status");
  }
  return data;
}

export function credentialStatus(): Promise<CredentialStatus> {
  return callStatus(deepgramConfig.statusCommand, deepgramConfig);
}

export function saveDeepgramKey(key: string): Promise<CredentialStatus> {
  return callStatus(deepgramConfig.saveCommand, deepgramConfig, { key });
}

export function deleteDeepgramKey(): Promise<CredentialStatus> {
  return callStatus(deepgramConfig.deleteCommand, deepgramConfig);
}

export function openaiCredentialStatus(): Promise<CredentialStatus> {
  return callStatus(openaiConfig.statusCommand, openaiConfig);
}

export function saveOpenaiKey(key: string): Promise<CredentialStatus> {
  return callStatus(openaiConfig.saveCommand, openaiConfig, { key });
}

export function deleteOpenaiKey(): Promise<CredentialStatus> {
  return callStatus(openaiConfig.deleteCommand, openaiConfig);
}

export function credentialErrorMessage(error: unknown): string {
  return typeof error === "string" && deepgramConfig.knownErrors.has(error)
    ? error
    : deepgramConfig.genericError;
}

export function openaiCredentialErrorMessage(error: unknown): string {
  return typeof error === "string" && openaiConfig.knownErrors.has(error)
    ? error
    : openaiConfig.genericError;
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

function statusTexts(status: CredentialStatus, config: CredentialConfig) {
  const environment = status.env_override
    ? status.env_override_valid
      ? `${config.envVar} is set in the environment and takes precedence over the Keychain; it is never imported automatically.`
      : `${config.envVar} is set in the environment but empty or invalid; fix or unset it to use the Keychain. It takes precedence and is never imported automatically.`
    : `${config.envVar} environment override: not set.`;
  const keychain = status.keychain_error
    ? `macOS Keychain unavailable · ${status.keychain_error}`
    : status.keychain_stored
      ? "macOS Keychain: saved in this app's own entry."
      : "macOS Keychain: not saved.";
  return {
    source: `Effective credential source: ${config.labels[status.source]}.`,
    environment,
    keychain,
  };
}

export function credentialStatusTexts(status: CredentialStatus) {
  return statusTexts(status, deepgramConfig);
}

export function openaiCredentialStatusTexts(status: CredentialStatus) {
  return statusTexts(status, openaiConfig);
}
