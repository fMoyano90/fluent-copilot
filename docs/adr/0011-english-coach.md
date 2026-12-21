# ADR 0011 — English Coach voice roleplay (FC-060)

Status: implemented locally in FC-060 (Split Studio UI validated via prototype); awaiting manual validation.

## Context and decision

FC-060 adds an in-memory **English Coach** view (`Sesión` | `Coach` | `Ajustes`) for practicing spoken English in technical and commercial scenarios without depending on real meeting recordings. Instead of adopting a cloud realtime audio API or cloud TTS, Coach reuses the existing local-first architecture:

1. **Explicit turn-based voice (auto-send on stop) + typed fallback (`Attempt`):** Users speak via an explicit *Start attempt* → *Stop & send* control using the existing microphone + Deepgram STT pipeline (mutually exclusive with active Live Session audio capture). Stopping sends the spoken transcript immediately without an editable pre-send grammar step so oral fluency is evaluated honestly (with a non-editable retry button if OpenAI fails transiently); typed input appears as a fallback when Deepgram is disabled or Live Session is actively capturing. The optional temporary context bar was removed from the Coach UI after manual testing to maximize conversation space.
2. **Local native TTS:** Coach turns play through the existing local speech bridge (`src-tauri/src/speech.rs` / macOS `say` with Web Speech fallback), auto-playing by default with an in-memory mute toggle, per-turn replay, and immediate stop on starting a voice attempt or leaving the view.
3. **One strict JSON OpenAI request per turn (`gpt-5.4-mini`, `store: false`, `reasoning: { effort: "none" }`):** Starting a Practice Session requests the opening Coach turn; each submitted Attempt sends a bounded window of up to 20 recent turns (plus optional temporary scenario context and opt-in Markdown profile, with static fields serialized first for prompt caching) and returns `Turn Feedback` (Spanish notes + natural English phrasing) alongside the next Coach turn, its hidden-by-default Spanish translation, and pre-generated `Turn Hint` fields (`keywords` and `full_suggestion`) whenever the active `Assistance Level` is not *Independent*. Ending a session with at least one Attempt triggers one final `Session Summary` request.
4. **Honest scope and privacy boundaries:** Practice Sessions stay strictly in memory (no audio, transcripts, or history persisted to disk in the MVP). Feedback evaluates only the submitted text and never claims validated proficiency, CEFR levels, or acoustic pronunciation scores.

## Considered options

- **OpenAI Realtime Audio API / cloud TTS:** Rejected for FC-060 MVP to avoid a new streaming audio protocol, per-minute/per-character audio billing, and higher complexity when local `say` + existing Deepgram STT already meet the practice loop.
- **Automatic VAD / silence-triggered turn submission:** Rejected because learners pausing mid-sentence to think in English get cut off prematurely, and reviewing the transcript prevents STT errors on technical terms from distorting coaching feedback.
- **Two-step turn flow with re-evaluated retries or separate on-demand hint calls:** Rejected in favor of one JSON response per turn to keep latency, error paths, and token cost low while making *On-demand help* instant (0 ms, no extra request).
- **Persisted practice history / progress tracking:** Deferred until the core Practice Session loop is validated by the maintainer.

## Consequences

- Coach lives in its own frontend view and Rust module (`coach.rs`) reusing `OpenAi::post_responses`, OpenAI/Deepgram credentials, `Cancel`, and `speech`, without adding complexity to `LiveSession.tsx`.
- Live Session and Coach share the microphone exclusively: Coach prompts the user to stop Live Session capture before starting a voice attempt.
- Changing `Assistance Level` mid-session applies from the next Coach turn; *On-demand help* reveals pre-generated keywords on click 1 and full suggestion on click 2 with zero extra API calls.
- Real-world pedagogical usefulness, voice pacing, and token usage require manual validation on the maintainer's Mac.
