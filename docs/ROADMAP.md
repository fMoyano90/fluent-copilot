# Roadmap — one active task at a time

**Current gate: [MVP stabilization](STATUS.md#mvp-stabilization).** PRs #1–#6 are merged. The local follow-up needs manual acceptance and separate delivery. The table follows the approved execution order; milestone numbers are stable identifiers.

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
| FC-040 | Manual suggestions and Spanish idea to English | PR #5 and Live Session PR #6 merged. Adding a turn explicitly requests a reply. Local follow-up adds draft mode and native playback. |
| MVP | Consolidation and adversarial review | Verify fixes, device restart, clear during speech, playback cancellation and sustained use on the maintainer's Mac. |
| FC-050 | Session-specific context | Build on the local profile, preferences, Keychain and selected turns. Keep session context editable, bounded and separate from persistent profile facts. |
| FC-041 | Optional auto suggestions | No duplicate suggestions, opt-in, manual fallback and measured latency |
| Performance | Latency and cost | Compare speech-to-final, final-to-translation, request-to-suggestion and per-session usage without logging content. |
| FC-060 | English Coach | Voice roleplay, feedback, assistance levels and user learning validation |
| FC-065 | Windows compatibility | Actual supported Windows host, WASAPI loopback and packaging tests; no unsupported claims |
| FC-070 | Community release | Name/license approved, clean history and dependency audit, clean install, native packaging/signing plan, actual platform matrix, safe demo and contributor docs |
| FC-080 | Optional expansion | Apple Silicon/Linux, offline models, more languages or managed cloud under separate approvals |

POC code may be discarded or reused only after review; do not pretend it is production quality. No licensing/publication or billing work without approval. Human manual acceptance required to advance. Each handoff includes learning per LEARNING.md.
