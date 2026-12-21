import { invoke } from "@tauri-apps/api/core";

function nextCoachRequestId(): number {
  const words = new Uint32Array(2);
  crypto.getRandomValues(words);
  const id = (words[0] & 0x1f_ffff) * 0x1_0000_0000 + words[1];
  return id === 0 ? 1 : id;
}

export const maxAttemptChars = 2000;
export const maxContextChars = 1000;
export const maxHistoryTurns = 20;
export const maxHistoryChars = 8000;

export type CoachScenario = "standup" | "interview" | "demo" | "negotiation";
export type AssistanceLevel = "full" | "keywords" | "on_demand" | "independent";
export type CoachRequestKind = "start" | "turn" | "hint" | "summary";

export interface CoachHistoryTurn {
  coach: string;
  attempt: string;
}

export interface TurnHint {
  keywords: string[];
  structureCue: string;
  fullEnglish: string;
  fullSpanish: string;
}

export interface TurnFeedback {
  workedWell: string;
  naturalEnglish: string;
  adjustment: string;
}

export type CoachResult =
  | {
      kind: "start";
      coachEnglish: string;
      coachSpanish: string;
      hint?: TurnHint;
    }
  | {
      kind: "turn";
      feedback: TurnFeedback;
      coachEnglish: string;
      coachSpanish: string;
      hint?: TurnHint;
    }
  | {
      kind: "hint";
      hint: TurnHint;
    }
  | {
      kind: "summary";
      strengths: string[];
      patterns: string[];
    };

export interface CoachScenarioOption {
  id: CoachScenario;
  label: string;
  role: string;
}

export const coachScenarios: readonly CoachScenarioOption[] = [
  { id: "standup", label: "Daily standup", role: "Tech Lead" },
  { id: "interview", label: "Entrevista técnica", role: "Staff Engineer" },
  { id: "demo", label: "Demo a cliente", role: "Product Stakeholder" },
  { id: "negotiation", label: "Negociación de alcance", role: "Engineering Manager" },
];

export interface AssistanceLevelOption {
  id: AssistanceLevel;
  label: string;
  description: string;
}

export const assistanceLevels: readonly AssistanceLevelOption[] = [
  {
    id: "full",
    label: "Sugerencia completa",
    description: "Muestra una respuesta sugerida en inglés y su significado antes de tu intento.",
  },
  {
    id: "keywords",
    label: "Palabras clave",
    description: "Muestra 3–5 palabras clave y una pista breve de estructura.",
  },
  {
    id: "on_demand",
    label: "Ayuda bajo demanda",
    description: "Empieza limpio; clic 1 revela palabras clave y clic 2 la sugerencia completa.",
  },
  {
    id: "independent",
    label: "Independiente",
    description: "Sin pistas ni botón de ayuda durante el turno.",
  },
];

const COACH_ERRORS = new Map<string, string>([
  [
    "OpenAI API key is missing. Save one in OpenAI credential settings or set OPENAI_API_KEY.",
    "Falta la clave de OpenAI. Guárdala en Configuración o define OPENAI_API_KEY.",
  ],
  [
    "OPENAI_API_KEY is set but invalid. Set a valid key or unset OPENAI_API_KEY.",
    "OPENAI_API_KEY está definida pero no es válida.",
  ],
  [
    "OpenAI rejected the API key. Check the saved key or OPENAI_API_KEY.",
    "OpenAI rechazó la clave. Revisa Configuración o OPENAI_API_KEY.",
  ],
  [
    "OpenAI reported insufficient credits. Check your OpenAI plan and billing.",
    "OpenAI reportó créditos insuficientes en tu cuenta.",
  ],
  [
    "OpenAI rate limit reached. Retry later.",
    "Se alcanzó el límite temporal de OpenAI. Intenta de nuevo en unos segundos.",
  ],
  [
    "OpenAI rejected the coach request configuration.",
    "OpenAI rechazó la configuración de la solicitud de Coach.",
  ],
  [
    "OpenAI redirected the request. Redirects are not allowed.",
    "OpenAI devolvió una redirección no permitida.",
  ],
  [
    "OpenAI coach service failed. Retry later.",
    "El servicio de OpenAI falló temporalmente. Intenta de nuevo.",
  ],
  [
    "Could not reach OpenAI for coaching. Check your connection and retry.",
    "No se pudo conectar con OpenAI. Revisa tu conexión e intenta de nuevo.",
  ],
  [
    "OpenAI coach request timed out. Retry later.",
    "La solicitud a OpenAI excedió el tiempo de espera. Intenta de nuevo.",
  ],
  ["OpenAI reported a coach error.", "OpenAI reportó un error al generar el turno."],
  [
    "OpenAI returned an unreadable coach response.",
    "OpenAI devolvió una respuesta ilegible. Intenta de nuevo.",
  ],
  [
    "OpenAI did not complete the coach response.",
    "OpenAI no completó la respuesta. Intenta de nuevo.",
  ],
  ["OpenAI returned an empty coach response.", "OpenAI devolvió una respuesta vacía."],
  [
    "OpenAI returned a coach response that exceeded the size limit.",
    "La respuesta de OpenAI superó el límite de tamaño.",
  ],
  ["The coach request is invalid.", "La solicitud de Coach no es válida."],
  [
    "Enter up to 2,000 characters for your attempt.",
    "Tu intento debe tener entre 1 y 2.000 caracteres.",
  ],
  [
    "Practice context must be at most 1,000 characters.",
    "El contexto de práctica puede tener hasta 1.000 caracteres.",
  ],
  [
    "Practice session history is invalid or exceeds limits.",
    "El historial de práctica supera el límite permitido.",
  ],
  [
    "No se pudo leer profile.md. Revisa Mi perfil en Configuración.",
    "No se pudo leer profile.md. Revisa Mi perfil en Configuración.",
  ],
  ["Coach request was cancelled.", "Solicitud cancelada."],
  [
    "Coach is unavailable while the window is closing.",
    "Coach no está disponible mientras se cierra la ventana.",
  ],
]);

export function coachErrorMessage(error: unknown): string {
  if (typeof error === "string") {
    const mapped = COACH_ERRORS.get(error);
    if (mapped) return mapped;
  }
  return "No se pudo completar la solicitud de Coach. Tu intento se conservó para reintentar.";
}

export function countCodePoints(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

export function validateAttempt(text: string): string | null {
  if (!text.trim()) return "Escribe o dicta tu intento antes de enviar.";
  if (countCodePoints(text) > maxAttemptChars) {
    return `Tu intento supera los ${maxAttemptChars} caracteres.`;
  }
  return null;
}

export function validatePracticeContext(text: string): string | null {
  if (countCodePoints(text) > maxContextChars) {
    return `El contexto de práctica supera los ${maxContextChars} caracteres.`;
  }
  return null;
}

export function boundedHistory(turns: readonly CoachHistoryTurn[]): CoachHistoryTurn[] {
  const kept: CoachHistoryTurn[] = [];
  let chars = 0;
  for (let i = turns.length - 1; i >= 0 && kept.length < maxHistoryTurns; i--) {
    const { coach, attempt } = turns[i];
    const turnChars = countCodePoints(coach) + countCodePoints(attempt);
    if (chars + turnChars > maxHistoryChars) break;
    chars += turnChars;
    kept.push({ coach, attempt });
  }
  return kept.reverse();
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString);
}

function parseHint(value: unknown): TurnHint | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as Record<string, unknown>;
  if (
    !isStringArray(candidate.keywords) ||
    !isNonEmptyString(candidate.structureCue) ||
    !isNonEmptyString(candidate.fullEnglish) ||
    !isNonEmptyString(candidate.fullSpanish)
  ) {
    return undefined;
  }
  return {
    keywords: candidate.keywords,
    structureCue: candidate.structureCue,
    fullEnglish: candidate.fullEnglish,
    fullSpanish: candidate.fullSpanish,
  };
}

function parseFeedback(value: unknown): TurnFeedback | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (
    !isNonEmptyString(candidate.workedWell) ||
    !isNonEmptyString(candidate.naturalEnglish) ||
    typeof candidate.adjustment !== "string"
  ) {
    return null;
  }
  return {
    workedWell: candidate.workedWell,
    naturalEnglish: candidate.naturalEnglish,
    adjustment: candidate.adjustment,
  };
}

export function parseCoachResult(value: unknown, expected: CoachRequestKind): CoachResult | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.kind !== expected) return null;
  if (expected === "start") {
    if (!isNonEmptyString(candidate.coachEnglish) || !isNonEmptyString(candidate.coachSpanish)) {
      return null;
    }
    const hint = candidate.hint === undefined ? undefined : parseHint(candidate.hint);
    if (candidate.hint !== undefined && !hint) return null;
    return {
      kind: "start",
      coachEnglish: candidate.coachEnglish,
      coachSpanish: candidate.coachSpanish,
      hint,
    };
  }
  if (expected === "turn") {
    const feedback = parseFeedback(candidate.feedback);
    if (
      !feedback ||
      !isNonEmptyString(candidate.coachEnglish) ||
      !isNonEmptyString(candidate.coachSpanish)
    ) {
      return null;
    }
    const hint = candidate.hint === undefined ? undefined : parseHint(candidate.hint);
    if (candidate.hint !== undefined && !hint) return null;
    return {
      kind: "turn",
      feedback,
      coachEnglish: candidate.coachEnglish,
      coachSpanish: candidate.coachSpanish,
      hint,
    };
  }
  if (expected === "hint") {
    const hint = parseHint(candidate.hint);
    if (!hint) return null;
    return { kind: "hint", hint };
  }
  if (!isStringArray(candidate.strengths) || !isStringArray(candidate.patterns)) {
    return null;
  }
  return {
    kind: "summary",
    strengths: candidate.strengths,
    patterns: candidate.patterns,
  };
}

export interface CoachTracker {
  generation: number;
  active: { generation: number; requestId: number } | null;
}

export function createCoachTracker(): CoachTracker {
  return { generation: 0, active: null };
}

export interface CoachRequestParams {
  kind: CoachRequestKind;
  scenario: CoachScenario;
  level: AssistanceLevel;
  scenarioContext?: string;
  includeProfile?: boolean;
  history: readonly CoachHistoryTurn[];
  attempt?: string;
  currentCoachTurn?: string;
  hintRequest?: string;
}

export async function runCoachRequest(
  tracker: CoachTracker,
  params: CoachRequestParams,
): Promise<CoachResult | null> {
  if (tracker.active) {
    const previousId = tracker.active.requestId;
    tracker.active = null;
    void invoke("cancel_coach", { requestId: previousId }).catch(() => {});
  }
  const generation = ++tracker.generation;
  const requestId = nextCoachRequestId();
  tracker.active = { generation, requestId };
  const payload: Record<string, unknown> = {
    requestId,
    kind: params.kind,
    scenario: params.scenario,
    level: params.level,
    history: boundedHistory(params.history),
  };
  if (params.scenarioContext?.trim()) payload.scenarioContext = params.scenarioContext;
  if (params.includeProfile) payload.includeProfile = true;
  if (params.attempt !== undefined) payload.attempt = params.attempt;
  if (params.currentCoachTurn !== undefined) payload.currentCoachTurn = params.currentCoachTurn;
  if (params.hintRequest?.trim()) payload.hintRequest = params.hintRequest;

  try {
    const raw = await invoke("request_coach", payload);
    if (tracker.generation !== generation) return null;
    const parsed = parseCoachResult(raw, params.kind);
    if (!parsed) throw new Error("Invalid coach payload");
    return parsed;
  } catch (error) {
    if (tracker.generation !== generation) return null;
    throw new Error(coachErrorMessage(error));
  } finally {
    if (tracker.active?.generation === generation) {
      tracker.active = null;
    }
  }
}

export function cancelCoachRequest(tracker: CoachTracker) {
  tracker.generation++;
  const active = tracker.active;
  tracker.active = null;
  if (active) {
    void invoke("cancel_coach", { requestId: active.requestId }).catch(() => {});
  }
}
