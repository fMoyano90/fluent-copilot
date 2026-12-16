# Roadmap — one active task at a time

**Current gate: [FC-041 — optional auto suggestions](STATUS.md#fc-041--optional-auto-suggestions).** PRs #1–#8 are merged (`5dbc5f4`); FC-050 merged in PR #8. FC-041 is the active task. The table follows the approved execution order; milestone numbers are stable identifiers.

| ID | Scope | Gate / evidence |
|---|---|---|
| FC-000 | Minimal Tauri shell | Compatible pinned tools, Rust command test, frontend checks, native build; human launches locally |
| FC-001 | Public source repository | AGPL-3.0-only, community docs, publication audit, GitHub settings and initial CI status |
| FC-POC-001 | Desktop audio feasibility (Mac Intel) | Real mic and system signal independently + simultaneously with headphones, start/stop, denied permission, cleanup, CPU/RAM/drops; floating window feasibility; explicit go/no-go |
| FC-010 | Production microphone capture | Visible control, device status, bounded PCM pipeline, lifecycle tests and manual speech |
| FC-011 | Production system audio | Explicit supported source, native permissions, headphone test, dual-source lifecycle, no video retention |
| FC-020 | Realtime engine and IPC | Bounded queues, typed events, cancellation, synthetic PCM fixture, frontend state and no raw audio IPC |
| FC-021 | Live STT | Merged in PR #2; live mic and system transcription confirmed, remaining manual evidence: simultaneous use, partial/final checks, no duplicate finals, failure/reconnect, dropped frames and latency baseline |
| FC-021.1 | macOS Keychain storage for the fixed Deepgram key | Merged in PR #3; maintainer confirmed `RUSTUP_HOME="$PWD/.rustup-local" pnpm check` passed locally and Keychain delete/replace working; remaining manual scenarios and final acceptance pending. Earlier remote CI capacity cancellation is distinct from the local check; explicit save/replace/delete, metadata-only status, labelled env override, pending-start Stop/shutdown cancellation, disabled operations on unknown presence, no secret leakage |
| FC-030 | Live English-Spanish translation | Merged in PR #4; maintainer confirmed local `pnpm check` passed and live translation works. Perceived delay is noticeable for real-time use and optimization is deferred; the current latency metric starts at final enqueue and future measurement should distinguish speech-to-final from final-to-Spanish latency. 20 synthetic exploratory examples/criteria remain in [FC-030](STATUS.md#fc-030--live-english-spanish-translation); no assumption that every example or remaining manual scenario was tested, and remote CI runner-capacity cancellations stay separate |
| FC-040 | Manual suggestions and Spanish idea to English | PR #5, Live Session PR #6 and follow-up PR #7 merged. Adding a turn explicitly requests a reply; draft mode and native playback are merged. |
| MVP | Consolidation and adversarial review | Verify fixes, device restart, clear during speech, playback cancellation and sustained use on the maintainer's Mac. |
| FC-050 | Session-specific context | Merged in PR #8. Optional, temporary, editable session context in Live Session, bounded to 2,048 code points (spaces count); sent only with reply suggestions (manual, or automatic when that opt-in is enabled) and when adding a turn, independent of the 4,096-character question/turns; separate opt-in profile; no automatic history. **Limpiar contexto** preserves it, a separate clear or **Nueva sesión** discards it, and idea/draft are excluded. |
| FC-041 | Optional auto suggestions | **Active task.** Temporary opt-in off by default; auto reply for new finalized system questions ending `?` after an 800 ms debounce; manual priority/fallback and a single-sample latency that includes the debounce; no duplicate suggestions and no new backend. |
| Performance | Latency and cost | Compare speech-to-final, final-to-translation, request-to-suggestion and per-session usage without logging content. |
| FC-060 | English Coach | Voice roleplay, feedback, assistance levels and user learning validation |
| FC-065 | Windows compatibility | Actual supported Windows host, WASAPI loopback and packaging tests; no unsupported claims |
| FC-070 | Community release | Name/license approved, clean history and dependency audit, clean install, native packaging/signing plan, actual platform matrix, safe demo and contributor docs |
| FC-080 | Optional expansion | Apple Silicon/Linux, offline models, more languages or managed cloud under separate approvals |

POC code may be discarded or reused only after review; do not pretend it is production quality. No licensing/publication or billing work without approval. Human manual acceptance required to advance. Each handoff includes learning per LEARNING.md.
