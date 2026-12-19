# FC-060 — English Coach Specification

Status: Approved design baseline (from `grill-with-docs`; pending UI prototype validation before implementation).
Related artifacts: [GLOSSARY.md](../../GLOSSARY.md), [ADR 0011](../adr/0011-english-coach.md).

## Objective & Scope

Build an in-memory **English Coach** view inside Fluent Copilot (`Live Session` | `Coach` | `Configuración`) for practicing spoken English in technical and commercial scenarios without depending on real meeting recordings.

### Included in FC-060 MVP
- **4 curated Scenarios** (technical & commercial):
  1. Daily standup
  2. Technical interview / system design
  3. Client demo / technical explanation
  4. Scope / timeline negotiation
  - Plus an optional temporary practice context note and opt-in to the existing local Markdown profile.
- **Explicit turn-based voice + optional text (`Attempt`):**
  - Users press *Start attempt* → speak in English → press *Stop attempt* using the existing microphone + Deepgram STT pipeline.
  - Transcribed text lands in an editable input field so users can fix STT errors on technical terms before pressing **Send attempt** (or type directly when no microphone/Deepgram key is available).
- **Local native Coach voice (TTS):**
  - Reuses `src-tauri/src/speech.rs` (macOS `say` + Web Speech fallback).
  - Auto-plays new Coach turns by default with an in-memory mute toggle, per-turn replay, and immediate stop when starting a voice attempt or leaving the Coach view.
- **4 progressive `Assistance Level` options** (chosen at start and switchable between turns, applying from the next Coach turn):
  1. **Full suggestion:** automatically displays a suggested English reply plus its Spanish meaning before the user's Attempt.
  2. **Keywords:** automatically displays 3–5 English keywords/phrases plus a brief structure cue.
  3. **On-demand help:** starts clean; an explicit **Ask for help** button reveals keywords on click 1 and full suggestion on click 2 instantly (pre-generated in the same turn payload, zero extra API calls).
  4. **Independent:** no hints and no help button during the turn.
- **Coach turn translation:** hidden by default behind a **Show translation** toggle (returned in the same turn JSON, zero extra API calls).
- **Brief per-turn feedback (`Turn Feedback`):** 3 concise Spanish sections with English examples:
  1. What worked well (grounded in what the user actually said).
  2. A more natural English phrasing of the user's own idea (with local voice playback button, never inventing facts).
  3. Specific adjustment (1–2 concrete vocabulary, grammar, or clarity notes; omitted when none needed).
  - Never reports validated proficiency, CEFR levels, or acoustic pronunciation scores.
- **End-of-session synthesis (`Session Summary`):** generated on demand via **Finish & view summary** (strengths + 2–3 recurring phrasing/communication patterns to reinforce).

## Out of Scope

- Disk persistence of audio, transcripts, practice sessions, or progress history (memory-only in MVP).
- OpenAI Realtime Audio API or cloud TTS.
- Automatic silence/VAD turn submission.
- Two-step re-evaluated turn retries or separate on-demand hint API calls.
- Persisted custom scenario builder.
- Validated proficiency, CEFR, or pronunciation scoring.

## Rules & Contracts

- **Audio exclusivity:** Live Session and Coach never capture the microphone simultaneously. If Live Session capture is active, Coach warns the user and blocks starting a voice attempt until Live Session capture stops (typed attempts remain available).
- **Provider & payload bounds:**
  - Fixed OpenAI Responses endpoint (`https://api.openai.com/v1/responses`), `model: "gpt-5.4-mini"`, `store: false`, `reasoning: { effort: "none" }`, strict `json_schema` output.
  - Structured input serializes static context first (`profile`, `scenario_context`, `history`) and the changing `attempt` last for prompt-cache stability.
  - Bounded in-memory context window of up to **20 recent turns**; max **2,000 characters** per Attempt.
  - **1 request per turn:** start session = 1 request (opening turn + translation + hints if not Independent); each Attempt = 1 request (`feedback`, `next_coach_turn`, `coach_translation`, `hints?`); end session (with ≥1 Attempt) = 1 request (`Session Summary`).
- **Backend boundary:** dedicated `src-tauri/src/coach.rs` reusing `OpenAi::post_responses`, OpenAI credential resolution, `Cancel`, and `speech`, with commands scoped exclusively to the local `main` window capability.

## Edge Cases & Error Handling

- **Single active request:** at most one Coach request is active at a time. Explicit cancel, starting a new request, switching views, or closing the window cancels in-flight work and discards late results.
- **Attempt preservation on error:** if OpenAI fails (network, timeout, rate limit, invalid key, malformed output), a static safe error is shown and the user's Attempt text remains in the input box for retry.
- **Missing credentials:** missing OpenAI key shows a clear notice with a shortcut to Settings; missing Deepgram key disables voice input with a notice while keeping typed practice available.
- **Empty summary guard:** **Finish & view summary** is disabled when 0 Attempts have been submitted.

## Acceptance Criteria

1. Start a Practice Session in any of the 4 Scenarios with optional temporary context and opt-in Markdown profile; receive opening turn with local voice playback and switch across all 4 Assistance Levels between turns.
2. Complete one Attempt by voice (editing transcribed text before sending) and one by text; receive Spanish Turn Feedback with playable natural English phrasing and the next Coach turn with hidden-by-default translation.
3. Verify microphone exclusivity with Live Session, automatic Coach voice stop on speaking or leaving the view, Attempt preservation on error, and Session Summary generation after ≥1 Attempt.
4. `RUSTUP_HOME="$PWD/.rustup-local" pnpm check` passes with offline Rust and frontend tests covering JSON schema parsing, 20-turn windowing, Assistance Level hint behavior, cancellation, and error preservation.

## Open for Prototype Validation

- Validate layout and information hierarchy across 3 structurally distinct UI prototypes (`VariantA`, `VariantB`, `VariantC`) inside the Fluent Copilot shell before implementing production `Coach` UI and `src-tauri/src/coach.rs`.
