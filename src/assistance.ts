import { invoke } from "@tauri-apps/api/core";
import { addTokenUsage, type TokenUsage } from "./audio";
import type { RecentConversation } from "./session";

export type AssistanceAction = "reply" | "idea" | "draft";
export type AssistanceField = "context" | "idea";

// FC-041 optional auto suggestions: only a new, finalized system segment whose
// trimmed text ends in "?" is a candidate question.
export const autoSuggestDebounceMs = 350;

export function finalizedQuestion(
  segment: { text: string } | undefined,
): string | undefined {
  if (!segment) return undefined;
  const question = segment.text.trim();
  return question.endsWith("?") ? question : undefined;
}

export function actionUsesField(action: AssistanceAction, field: AssistanceField): boolean {
  return action === "reply" ? field === "context" : field === "idea";
}

export interface AssistanceReply {
  kind: "reply";
  english: string;
  spanish: string;
}

export interface AssistanceIdea {
  kind: "idea";
  english: string;
}

export type AssistanceResult = AssistanceReply | AssistanceIdea;

export type AssistanceUsage = Pick<TokenUsage, "input_tokens" | "output_tokens">;

export const maxAssistanceInput = 4096;
export const maxAssistanceOutput = 4096;
// Session context is a separate, temporary, memory-only budget for reply requests.
export const maxSessionContext = 2048;

export const assistanceErrors = {
  invalidInput: "The assistance request text is empty or too long.",
  cancelled: "Assistance request was cancelled.",
  closing: "Assistance is unavailable while the window is closing.",
  invalidResponse: "OpenAI returned an unreadable assistance response.",
  generic: "Could not request assistance from OpenAI. Try again.",
} as const;

export const assistanceDisclosure =
  "Pulsar «Responder» o «Sugerir respuesta» envía la pregunta actual a OpenAI y genera una sugerencia. Si activas «Memoria conversacional», también envía las intervenciones previas consentidas. Las sugerencias incluyen tu perfil si lo activaste y el contexto de sesión si lo escribiste. Al traducir o redactar solo se envía tu idea. Aplican cargos y condiciones de retención.";

export const replyModeDisclosure =
  "Responder: convierte la pregunta actual en una respuesta breve y natural en inglés con su significado en español. Envía a OpenAI la pregunta actual, tu perfil si está activo y el contexto de sesión si lo escribiste; si activas «Memoria conversacional», también envía las intervenciones previas consentidas. Aplican cargos y condiciones de retención.";

export const draftModeDisclosure =
  "Redactar: convierte tus notas en un mensaje en inglés natural para comunicar tu idea. Solo se envía a OpenAI el texto que escribes en este campo; no envía la conversación, el perfil, la memoria ni el contexto de sesión. Aplican cargos y condiciones de retención.";

export const translateModeDisclosure =
  "Traducir: traduce al inglés natural la frase en español que escribes, preservando tu intención. Solo se envía a OpenAI el texto que escribes en este campo; no envía la conversación, el perfil, la memoria ni el contexto de sesión. Aplican cargos y condiciones de retención.";

export const autoSuggestDisclosure =
  "Envía a OpenAI cada pregunta nueva del audio del sistema que termine en «?» (solo texto finalizado), tu perfil si está activo y el contexto de sesión si lo escribiste. No envía historial salvo que actives «Memoria conversacional». Aplican cargos y condiciones de retención de OpenAI.";

export const memoryDisclosure =
  "Envía a OpenAI hasta 20 turnos anteriores y un máximo de 6000 caracteres como contexto de las respuestas manuales y automáticas. Solo incluye transcripciones finalizadas nuevas recibidas desde que activas la memoria: no recupera intervenciones anteriores ni incluye borradores, traducciones o respuestas. Se conserva solo en memoria temporal de esta sesión y se descarta al detener, reiniciar o reconectar el audio del sistema, al desactivar OpenAI o al iniciar una nueva sesión. Si marcas «Incluir mis intervenciones», también incluye tus transcripciones finalizadas del micrófono. Aplican cargos y condiciones de retención de OpenAI.";

export const includeMicDisclosure =
  "Incluye en las respuestas manuales y automáticas solo las transcripciones finalizadas de tu micrófono recibidas desde que marcas esta opción, dentro de la memoria conversacional; no hay envío continuo. Al desmarcarla, detener, reiniciar o reconectar el micrófono se descarta el consentimiento. Aplican cargos y condiciones de retención de OpenAI.";

const knownAssistanceErrors = new Set([
  "No se pudo leer profile.md. Revisa Mi perfil en Configuración.",
  "No OpenAI API key is available. Save one in the macOS Keychain or set OPENAI_API_KEY.",
  "The OpenAI API key contains invalid characters.",
  "OPENAI_API_KEY is set but empty or invalid. Set a valid key or unset OPENAI_API_KEY to use the saved macOS Keychain key.",
  "macOS Keychain access was denied. Allow access or use OPENAI_API_KEY in the environment.",
  "Could not read the saved OpenAI key from the macOS Keychain.",
  "OpenAI rejected the API key. Check the saved key or OPENAI_API_KEY.",
  "OpenAI reported insufficient credits. Check your OpenAI plan and billing.",
  "OpenAI rate limit reached. Retry later.",
  "OpenAI rejected the assistance request configuration.",
  "OpenAI redirected the request. Redirects are not allowed.",
  "OpenAI assistance service failed. Retry later.",
  "Could not reach OpenAI for assistance. Check your connection and retry.",
  "OpenAI assistance timed out. Retry later.",
  "OpenAI reported an assistance error.",
  assistanceErrors.invalidResponse,
  "OpenAI did not complete the assistance response.",
  "OpenAI returned an empty assistance response.",
  "OpenAI returned an assistance response that exceeded the size limit.",
  "OpenAI refused to generate this assistance response.",
  assistanceErrors.invalidInput,
  assistanceErrors.cancelled,
  assistanceErrors.closing,
]);

export function validateAssistanceInput(
  action: AssistanceAction,
  text: string,
): string | undefined {
  const trimmed = text.trim();
  if (!trimmed) {
    return action === "reply"
      ? "Enter a context or question first."
      : "Type your idea in Spanish first.";
  }
  if ([...text].length > maxAssistanceInput) {
    return `Keep the ${action === "reply" ? "context or question" : "Spanish idea"} under ${maxAssistanceInput} characters.`;
  }
  return undefined;
}

export function validateSessionContext(text: string): string | undefined {
  if ([...text].length > maxSessionContext) {
    return `Keep the session context under ${maxSessionContext} characters.`;
  }
  return undefined;
}

function hasExactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  const actual = Object.keys(value).sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

function isBoundedText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    [...value.trim()].length <= maxAssistanceOutput
  );
}

function parseAssistanceUsage(value: unknown): AssistanceUsage {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(assistanceErrors.invalidResponse);
  }
  const object = value as Record<string, unknown>;
  if (
    !hasExactKeys(object, ["input_tokens", "output_tokens"]) ||
    typeof object.input_tokens !== "number" ||
    !Number.isSafeInteger(object.input_tokens) ||
    object.input_tokens < 0 ||
    typeof object.output_tokens !== "number" ||
    !Number.isSafeInteger(object.output_tokens) ||
    object.output_tokens < 0
  ) {
    throw new Error(assistanceErrors.invalidResponse);
  }
  return {
    input_tokens: object.input_tokens,
    output_tokens: object.output_tokens,
  };
}

function parseOptionalUsage(
  object: Record<string, unknown>,
  baseKeys: string[],
): AssistanceUsage | undefined {
  const hasUsage = Object.hasOwn(object, "usage");
  if (!hasExactKeys(object, hasUsage ? [...baseKeys, "usage"] : baseKeys)) {
    throw new Error(assistanceErrors.invalidResponse);
  }
  return hasUsage ? parseAssistanceUsage(object.usage) : undefined;
}

function parseReplyResponse(
  value: unknown,
): { result: AssistanceReply; usage?: AssistanceUsage } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(assistanceErrors.invalidResponse);
  }
  const object = value as Record<string, unknown>;
  const english = object.english;
  const spanish = object.spanish;
  if (
    object.kind !== "reply" ||
    !isBoundedText(english) ||
    !isBoundedText(spanish)
  ) {
    throw new Error(assistanceErrors.invalidResponse);
  }
  const usage = parseOptionalUsage(object, ["english", "kind", "spanish"]);
  return {
    result: { kind: "reply", english: english.trim(), spanish: spanish.trim() },
    ...(usage ? { usage } : {}),
  };
}

function parseIdeaResponse(
  value: unknown,
): { result: AssistanceIdea; usage?: AssistanceUsage } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(assistanceErrors.invalidResponse);
  }
  const object = value as Record<string, unknown>;
  const english = object.english;
  if (object.kind !== "idea" || !isBoundedText(english)) {
    throw new Error(assistanceErrors.invalidResponse);
  }
  const usage = parseOptionalUsage(object, ["english", "kind"]);
  return {
    result: { kind: "idea", english: english.trim() },
    ...(usage ? { usage } : {}),
  };
}

export function parseAssistanceReply(value: unknown): AssistanceReply {
  return parseReplyResponse(value).result;
}

export function parseAssistanceIdea(value: unknown): AssistanceIdea {
  return parseIdeaResponse(value).result;
}

export type RequestIdEntropy = (words: Uint32Array) => void;

function cryptoRequestIdEntropy(words: Uint32Array): void {
  crypto.getRandomValues(words);
}

export function generateRequestId(entropy: RequestIdEntropy = cryptoRequestIdEntropy): number {
  const words = new Uint32Array(2);
  entropy(words);
  const high = words[0] & 0x1fffff;
  const low = words[1];
  const value = high * 0x100000000 + low;
  return value > 0 ? value : 1;
}

export interface AssistanceActiveRequest {
  generation: number;
  requestId: number;
  action: AssistanceAction;
}

export interface AssistanceTracker {
  generation: number;
  active: AssistanceActiveRequest | null;
}

export interface AssistanceRequestToken {
  generation: number;
  requestId: number;
}

export function createAssistanceTracker(): AssistanceTracker {
  return { generation: 0, active: null };
}

export function beginAssistanceRequest(
  tracker: AssistanceTracker,
  action: AssistanceAction,
  entropy: RequestIdEntropy = cryptoRequestIdEntropy,
): AssistanceRequestToken {
  const generation = tracker.generation + 1;
  const requestId = generateRequestId(entropy);
  tracker.generation = generation;
  tracker.active = { generation, requestId, action };
  return { generation, requestId };
}

export function assistanceRequestIsCurrent(
  tracker: AssistanceTracker,
  generation: number,
): boolean {
  return tracker.generation === generation && tracker.active?.generation === generation;
}

export function finishAssistanceRequest(
  tracker: AssistanceTracker,
  generation: number,
): boolean {
  if (!assistanceRequestIsCurrent(tracker, generation)) return false;
  tracker.active = null;
  return true;
}

export function cancelAssistanceRequest(tracker: AssistanceTracker): boolean {
  const hadActive = tracker.active !== null;
  tracker.generation += 1;
  tracker.active = null;
  return hadActive;
}

export interface AssistanceOutcome {
  current: boolean;
  result?: AssistanceResult;
  error?: string;
}

export interface AssistanceTiming {
  attempts: number;
  successes: number;
  latencyMsTotal: number;
  usage: TokenUsage;
}

export interface AssistanceTimings {
  manualReply: AssistanceTiming;
  autoReply: AssistanceTiming;
  ideaDraft: AssistanceTiming;
}

function emptyAssistanceTiming(): AssistanceTiming {
  return {
    attempts: 0,
    successes: 0,
    latencyMsTotal: 0,
    usage: { input_tokens: 0, output_tokens: 0, reports: 0 },
  };
}

export const emptyAssistanceTimings: AssistanceTimings = {
  manualReply: emptyAssistanceTiming(),
  autoReply: emptyAssistanceTiming(),
  ideaDraft: emptyAssistanceTiming(),
};

export type AssistanceTimingKey = keyof AssistanceTimings;

export function recordAssistanceAttempt(
  timings: AssistanceTimings,
  key: AssistanceTimingKey,
): AssistanceTimings {
  const current = timings[key];
  return { ...timings, [key]: { ...current, attempts: current.attempts + 1 } };
}

export function recordAssistanceSuccess(
  timings: AssistanceTimings,
  key: AssistanceTimingKey,
  elapsedMs: number,
  usage?: AssistanceUsage,
): AssistanceTimings {
  const current = timings[key];
  return {
    ...timings,
    [key]: {
      ...current,
      successes: current.successes + 1,
      latencyMsTotal: current.latencyMsTotal + elapsedMs,
      usage: usage
        ? addTokenUsage(current.usage, {
            input_tokens: usage.input_tokens,
            output_tokens: usage.output_tokens,
            reports: 1,
          })
        : current.usage,
    },
  };
}

export interface AssistanceObserver {
  onRequest(): void;
  onSuccess(elapsedMs: number, usage?: AssistanceUsage): void;
}

export async function requestAssistance(
  tracker: AssistanceTracker,
  action: AssistanceAction,
  text: string,
  entropy: RequestIdEntropy = cryptoRequestIdEntropy,
  includeProfile = false,
  sessionContext = "",
  recentConversation?: RecentConversation,
  observer?: AssistanceObserver,
): Promise<AssistanceOutcome> {
  const invalid = validateAssistanceInput(action, text);
  if (invalid) return { current: true, error: invalid };
  const invalidSession = action === "reply" ? validateSessionContext(sessionContext) : undefined;
  if (invalidSession) return { current: true, error: invalidSession };
  const startedAt = performance.now();
  const { generation, requestId } = beginAssistanceRequest(tracker, action, entropy);
  observer?.onRequest();
  try {
    const data = await invoke<unknown>("request_assistance", {
      requestId,
      action,
      text,
      ...(action === "reply" && includeProfile ? { includeProfile: true } : {}),
      ...(action === "reply" && sessionContext.trim() ? { sessionContext } : {}),
      ...(action === "reply" && recentConversation?.turns.length ? { recentConversation } : {}),
    });
    if (!assistanceRequestIsCurrent(tracker, generation)) return { current: false };
    const parsed = action === "reply" ? parseReplyResponse(data) : parseIdeaResponse(data);
    finishAssistanceRequest(tracker, generation);
    observer?.onSuccess(Math.max(0, performance.now() - startedAt), parsed.usage);
    return { current: true, result: parsed.result };
  } catch (error) {
    if (!assistanceRequestIsCurrent(tracker, generation)) return { current: false };
    finishAssistanceRequest(tracker, generation);
    return { current: true, error: assistanceErrorMessage(error) };
  }
}

export async function cancelAssistance(tracker: AssistanceTracker): Promise<void> {
  const active = tracker.active;
  if (!cancelAssistanceRequest(tracker) || !active) return;
  try {
    await invoke("cancel_assistance", { requestId: active.requestId });
  } catch {
    // The local generation is already stale, so any late result is ignored.
  }
}

export function assistanceErrorMessage(error: unknown): string {
  if (typeof error === "string" && knownAssistanceErrors.has(error)) return error;
  if (error instanceof Error && error.message === assistanceErrors.invalidResponse) {
    return error.message;
  }
  return assistanceErrors.generic;
}
