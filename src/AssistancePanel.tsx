import { useCallback, useEffect, useRef, useState } from "react";
import {
  type AssistanceAction,
  type AssistanceIdea,
  type AssistanceReply,
  type AssistanceTracker,
  actionUsesField,
  assistanceDisclosure,
  cancelAssistance,
  contextFromTranscriptSegment,
  createAssistanceTracker,
  requestAssistance,
  validateAssistanceInput,
} from "./assistance";

interface AssistanceError {
  action: AssistanceAction;
  message: string;
}

export function useAssistance() {
  const tracker = useRef<AssistanceTracker>(createAssistanceTracker());
  const contextInputRef = useRef<HTMLTextAreaElement>(null);
  const [context, setContextValue] = useState("");
  const [idea, setIdeaValue] = useState("");
  const [pending, setPending] = useState<AssistanceAction | null>(null);
  const [reply, setReply] = useState<AssistanceReply>();
  const [englishIdea, setEnglishIdea] = useState<AssistanceIdea>();
  const [error, setError] = useState<AssistanceError>();

  useEffect(
    () => () => {
      cancelAssistance(tracker.current);
    },
    [],
  );

  const updateContext = useCallback(
    (value: string) => {
      if (value === context) return;
      setContextValue(value);
      setReply(undefined);
      setError((current) =>
        current && actionUsesField(current.action, "context") ? undefined : current,
      );
      if (pending && actionUsesField(pending, "context")) {
        setPending(null);
        cancelAssistance(tracker.current);
      }
    },
    [context, pending],
  );

  const updateIdea = useCallback(
    (value: string) => {
      if (value === idea) return;
      setIdeaValue(value);
      setEnglishIdea(undefined);
      setError((current) =>
        current && actionUsesField(current.action, "idea") ? undefined : current,
      );
      if (pending && actionUsesField(pending, "idea")) {
        setPending(null);
        cancelAssistance(tracker.current);
      }
    },
    [idea, pending],
  );

  const copySegmentToContext = useCallback(
    (segmentText: string) => {
      updateContext(contextFromTranscriptSegment(segmentText));
      const input = contextInputRef.current;
      if (input) {
        input.focus();
        input.scrollIntoView({ block: "center" });
      }
    },
    [updateContext],
  );

  const clear = useCallback(() => {
    setContextValue("");
    setIdeaValue("");
    setReply(undefined);
    setEnglishIdea(undefined);
    setError(undefined);
    setPending(null);
    cancelAssistance(tracker.current);
  }, []);

  const cancel = useCallback(() => {
    setPending(null);
    setError(undefined);
    cancelAssistance(tracker.current);
  }, []);

  const start = useCallback(
    async (action: AssistanceAction) => {
      const text = action === "reply" ? context : idea;
      const invalid = validateAssistanceInput(action, text);
      if (invalid) {
        setError({ action, message: invalid });
        return;
      }
      setError(undefined);
      setPending(action);
      if (action === "reply") setReply(undefined);
      else setEnglishIdea(undefined);
      const outcome = await requestAssistance(tracker.current, action, text);
      if (!outcome.current) return;
      setPending((current) => (current === action ? null : current));
      if (outcome.error) {
        setError({ action, message: outcome.error });
        return;
      }
      if (outcome.result?.kind === "reply") setReply(outcome.result);
      if (outcome.result?.kind === "idea") setEnglishIdea(outcome.result);
    },
    [context, idea],
  );

  return {
    contextInputRef,
    context,
    updateContext,
    idea,
    updateIdea,
    pending,
    reply,
    englishIdea,
    error,
    clear,
    suggestReply: () => start("reply"),
    turnIdeaIntoEnglish: () => start("idea"),
    cancel,
    copySegmentToContext,
  };
}

export type AssistanceState = ReturnType<typeof useAssistance>;

export function AssistancePanel({ state }: { state: AssistanceState }) {
  const {
    contextInputRef,
    context,
    updateContext,
    idea,
    updateIdea,
    pending,
    reply,
    englishIdea,
    error,
    clear,
    suggestReply,
    turnIdeaIntoEnglish,
    cancel,
  } = state;
  return (
    <section aria-label="Manual assistance" className="assistance">
      <h2>Manual assistance</h2>
      <p id="assistance-disclosure">{assistanceDisclosure}</p>
      <p>
        <button type="button" onClick={clear}>
          Clear inputs and results
        </button>
      </p>
      {error && <p role="alert">{error.message}</p>}
      {pending && (
        <p role="status">
          {pending === "reply"
            ? "Requesting a short English reply and its Spanish meaning from OpenAI…"
            : "Requesting natural spoken-style English for your Spanish idea from OpenAI…"}{" "}
          <button type="button" onClick={cancel}>
            Cancel request
          </button>
        </p>
      )}
      <fieldset>
        <legend>Response suggestion</legend>
        <p>
          <label htmlFor="assistance-context">Context or question</label>
        </p>
        <textarea
          id="assistance-context"
          ref={contextInputRef}
          rows={3}
          value={context}
          aria-describedby="assistance-context-help assistance-disclosure"
          onChange={(event) => updateContext(event.currentTarget.value)}
        />
        <p id="assistance-context-help">
          Type a topic or question yourself, or press "Use as context" on one finalized transcript
          segment above. Nothing is sent until you press Suggest reply.
        </p>
        <button
          type="button"
          disabled={pending !== null}
          aria-describedby="assistance-disclosure"
          onClick={() => suggestReply()}
        >
          Suggest reply
        </button>
        {reply && (
          <div role="status" aria-live="polite" className="assistance-result">
            <p>
              <strong>English reply:</strong> {reply.english}
            </p>
            <p lang="es">
              <strong>Spanish meaning:</strong> {reply.spanish}
            </p>
          </div>
        )}
      </fieldset>
      <fieldset>
        <legend>Spanish idea to English</legend>
        <p>
          <label htmlFor="assistance-idea">Your idea in Spanish</label>
        </p>
        <textarea
          id="assistance-idea"
          rows={3}
          value={idea}
          aria-describedby="assistance-idea-help assistance-disclosure"
          onChange={(event) => updateIdea(event.currentTarget.value)}
        />
        <p id="assistance-idea-help">
          Type the idea in Spanish you want to express aloud in English. Nothing is sent until you
          press Turn into English. The app does not speak or send the result for you.
        </p>
        <button
          type="button"
          disabled={pending !== null}
          aria-describedby="assistance-disclosure"
          onClick={() => turnIdeaIntoEnglish()}
        >
          Turn into English
        </button>
        {englishIdea && (
          <div role="status" aria-live="polite" className="assistance-result">
            <p>
              <strong>Spoken-style English:</strong> {englishIdea.english}
            </p>
          </div>
        )}
      </fieldset>
    </section>
  );
}
