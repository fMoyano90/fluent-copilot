# ADR 0008 — Translate before speech finalization

Status: implemented, pending live validation.

Extend ADR 0005 only for explicit `translate: "live"` starts. Boolean `true` still means finals only. Audio stays on the Deepgram path. Streaming OpenAI output alone would still wait for the first final transcript, so use Deepgram interim text as input to bounded Responses requests.

Per source, a Tokio watch channel keeps only the latest draft. Start at two words, limit starts to one per 650 ms, and keep at most one draft request in flight for up to three seconds. Preserve prefixes through extensions, discard corrections, clear on disconnect or finalization, and promote a completed exact match without another request. Provider limits or credential errors suspend previews for the session. Repeated partial inputs may increase usage.

The bounded final queue can translate two segments concurrently on the same client. Completion order does not determine display order. Match by source, session and segment ID. Cancellation drops both paths. Final latency is measured after finalization (zero for an already available match), not from the beginning of speech.
