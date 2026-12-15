# Changelog

Notable changes follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Desktop shell with a native version command, response validation and error handling.
- Verified desktop audio feasibility on one Intel Mac: independent microphone and system audio capture, simultaneous capture and device release (FC-POC-001).
- Local microphone capture with input selection, macOS permission handling, visible level meter, bounded native queue with dropped-frame counts and recovery guidance for permission or device failures (FC-010).
- Optional system audio capture using a CoreAudio process tap on a selected output, with output eligibility checks, route and format change handling and explicit permission errors (FC-011).
- Real-time audio status IPC with independent microphone and system sessions, typed meter updates and no raw audio over IPC (FC-020).
- Opt-in per-source live English transcription through Deepgram's fixed streaming endpoint, with partial and finalized segments, a **Transcript lag (interim)** metric, bounded retries and safe failure states (FC-021).
- Deepgram credential management: save or replace a key in this app's own macOS Keychain entry, delete only that entry, and see the effective credential source without displaying the key. The masked entry clears promptly after save, replace or delete (FC-021.1).
- Opt-in per-source live English-to-Spanish translation of finalized transcript segments through the fixed OpenAI Responses endpoint (`gpt-5.4-mini`), with paired Spanish text by stable segment id, translation status, static errors, dropped-segment count and **Translation latency (last completed)** (FC-030).
- OpenAI credential management in the same app-owned macOS Keychain service with a separate fixed `openai-api-key` account, explicit save/replace/delete and a labelled `OPENAI_API_KEY` environment override with no automatic import (FC-030).
- English and Spanish setup guides, community policies, issue and PR templates, Rust and TypeScript tests, local quality checks and a macOS CI workflow.
- AGPL-3.0-only licensing for the project.

### Changed

- Deepgram credentials now resolve from an explicit saved macOS Keychain entry, with `DEEPGRAM_API_KEY` in the environment acting as a clearly labelled override that is never imported automatically. Local meter-only capture needs no key.
- Starting transcription reads the credential once per opt-in start; missing, invalid or denied Keychain access shows a static error before capture starts and never falls back silently. An explicitly set empty or whitespace-only `DEEPGRAM_API_KEY` is reported as an invalid override with fix/unset guidance instead of missing-key or Keychain fallback. Pending starts reject overlaps and are cancelled by Stop or shutdown without affecting an active other source, while Stop on the same source remains available while its start waits on Keychain.
- Translation is an explicit per-source opt-in that requires transcription, is consumed per start, and accepts only newly accepted finalized segments through a bounded non-blocking queue processed by an independent worker. English transcription and meters continue independently when translation fails, times out or overflows; pending and in-flight translation work is cancelled on Stop or shutdown, and stale session results are ignored. Terminal English STT failures close translation state instead of leaving it active indefinitely, while transient reconnects keep translation available and running meters are never stopped by that failure path.
- The translation worker reuses one lazily built HTTP client per session (created inside the worker thread, never on capture or STT threads) and explicitly requests `reasoning: { effort: "none" }` for `gpt-5.4-mini`, verified against the official model and Responses API documentation, with no extra API traffic.
- Translation terminal failure is a single transition that preserves the first error message and sequence, including when STT later terminates; explicit stop still turns translation off and a new start resets it. Production endpoint, timeout and proxy behavior stay unchanged; `#[cfg(test)]`-only offline tests exercise the real reqwest transport/parser against loopback-only ephemeral listeners (with test-only `no_proxy()`) for body-cap, exact-boundary, redirect and timeout behavior using bounded helpers.
- Translation consent in the UI and tests reuses the shared `ConsentState` helpers with two independent per-source state values instead of duplicate translation-consent helpers, while keeping the transcription prerequisite and distinct active-phase display.
- Credential resolution, status, save and delete use shared generic internals for the fixed Deepgram and OpenAI accounts with isolated environment overrides and static error allowlists; the existing Deepgram Keychain account and commands are preserved.
- `reqwest 0.13.5` is now a direct dependency with `rustls-no-provider` (reusing the pinned rustls ring provider and platform verifier) for the fixed HTTPS client; the pinned `Cargo.lock` adds only the transitive TLS platform packages.

### Security

- Audio leaves the device only after explicit per-source opt-in and start, under the user's Deepgram account terms, with model-improvement opt-out requested and no audio or transcript recorded or saved by the app.
- Deepgram keys are never returned over IPC, logged, placed in URLs or echoed in errors; credential status checks only entry presence without retrieving the saved password, and stale status is invalidated after rejected refreshes or uncertain write failures so saving/deleting remain disabled while presence is unknown. Only allowlisted static credential errors are displayed; provider transcripts are treated as untrusted bounded data, redirects are not followed, and key-management commands are restricted to the local main window.
- Finalized English text is sent to OpenAI only after a separate per-source translation opt-in and start, with visible disclosure of external processing and OpenAI account charges; never audio or partial transcript. Requests are fixed text-only Responses API calls with `store: false`, no tools or history, limited output, sensitive Bearer auth, no redirects, timeouts and a 64 KiB response cap. Completed responses are parsed only from `output[].content[].output_text` text items; transcript input is treated as untrusted prompt-injection-resistant data, provider bodies and keys are never echoed, logged or persisted, and OpenAI keys use the same never-returned, metadata-only status and static-error safeguards as Deepgram keys.
