# Roadmap — one active task at a time

FC-000 accepted. FC-001 covers public source setup. FC-POC-001, [FC-010 microphone capture](STATUS.md#fc-010--microphone-capture) and [FC-011 system audio capture](STATUS.md#fc-011--system-audio-capture) passed on the maintainer's Intel Mac. [FC-020](STATUS.md#fc-020--realtime-engine-and-ipc) passed manual/adversarial checks and PR #1 is merged. [FC-021](STATUS.md#fc-021--live-stt) was merged in PR #2; the maintainer confirmed live microphone and system transcription, with remaining manual checks pending. [FC-021.1](STATUS.md#fc-0211--macos-keychain-credential-storage) adds macOS Keychain storage for the fixed Deepgram key and awaits review and manual validation. FC-030 is next and has not started.

| ID | Scope | Gate / evidence |
|---|---|---|
| FC-000 | Minimal Tauri shell | Compatible pinned tools, Rust command test, frontend checks, native build; human launches locally |
| FC-001 | Public source repository | AGPL-3.0-only, community docs, publication audit, GitHub settings and initial CI status |
| FC-POC-001 | Desktop audio feasibility (Mac Intel) | Real mic and system signal independently + simultaneously with headphones, start/stop, denied permission, cleanup, CPU/RAM/drops; floating window feasibility; explicit go/no-go |
| FC-010 | Production microphone capture | Visible control, device status, bounded PCM pipeline, lifecycle tests and manual speech |
| FC-011 | Production system audio | Explicit supported source, native permissions, headphone test, dual-source lifecycle, no video retention |
| FC-020 | Realtime engine and IPC | Bounded queues, typed events, cancellation, synthetic PCM fixture, frontend state and no raw audio IPC |
| FC-021 | Live STT | Merged in PR #2; live mic and system transcription confirmed, remaining manual evidence: simultaneous use, partial/final checks, no duplicate finals, failure/reconnect, dropped frames and latency baseline |
| FC-021.1 | macOS Keychain storage for the fixed Deepgram key | Implemented; awaiting review and manual validation: explicit save/replace/delete, masked ephemeral entry, metadata-only status without password retrieval, labelled env override without auto-import, pending-start Stop/shutdown cancellation, disabled save/delete on unknown presence, denied/locked Keychain and local-only meter checks, no secret leakage; offline fake-store and UI-helper tests in PR CI |
| FC-030 | Live English-Spanish translation | 20 exploratory examples, technical terms, nonblocking transcription, latency |
| FC-040 | Manual response suggestions + Spanish idea to English | 10 examples, concise truthful answers, stale cancellation; first MVP |
| FC-041 | Optional auto suggestions | No duplicate suggestions, opt-in, manual fallback and measured latency |
| FC-050 | Context, preferences, BYOK storage | Editable context, bounded memory, secure OS credential storage, no invented facts |
| FC-060 | English Coach | Voice roleplay, feedback, assistance levels and user learning validation |
| FC-065 | Windows compatibility | Actual supported Windows host, WASAPI loopback and packaging tests; no unsupported claims |
| FC-070 | Community release | Name/license approved, clean history and dependency audit, clean install, native packaging/signing plan, actual platform matrix, safe demo and contributor docs |
| FC-080 | Optional expansion | Apple Silicon/Linux, offline models, more languages or managed cloud under separate approvals |

POC code may be discarded or reused only after review; do not pretend it is production quality. No licensing/publication or billing work without approval. Human manual acceptance required to advance. Each handoff includes learning per LEARNING.md.
