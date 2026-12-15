# Architecture — Rust + Tauri 2 + React

The shell uses `src/` and one Rust binary crate in `src-tauri/`. The local main window can invoke `app_version`, `microphone_inputs`, `system_outputs`, `set_capture` and `audio_status`. No daemon, HTTP listener or cloud backend is required. The [audio spike](STATUS.md#fc-poc-001) demonstrated independent and simultaneous capture via CPAL and CoreAudio taps on one Intel Mac.

FC-010 keeps microphone enumeration and authorization in `src-tauri/src/audio/microphone.rs`. Device names and process-local keys stay inside the local app. Explicit start resolves the selected input after permission checks. Each stream worker owns its CPAL stream and drains a bounded PCM queue; only status and meter data return from the capture loop.

FC-011 uses `src-tauri/src/audio/system.rs` to resolve a selected output-only device. A CoreAudio tap covers all processes on its first output stream, without video. `set_capture` requires `input` for microphone start or `output` for system start, never both. Stop needs only the source and `active: false`. Device identity or format changes require a new start; the tap never automatically follows a new default.

FC-020 uses `audio_status({ wait })` for immediate snapshots or a long poll with a 500 ms timeout on a blocking worker. A condition variable and generation counter wake all pending readers on a change or shutdown without polling; closing returns immediately. Starts, spawn failures, stops, worker finishes and shutdown signal waiters. Restart joins a finished worker before reusing its slot. Each response carries the latest microphone and system events, ordered independently by `(session, sequence)`. Elapsed milliseconds use a monotonic clock starting at stream playback and include stalls. This is a meter feed, not a lossless event log. A skipped UI update does not count as a dropped PCM frame. Each native queue holds about 250 ms; overflow discards the entire incoming block and counts its frames.

## Stack and version policy
Rust stable, Cargo, Tauri 2, React/Vite/strict TypeScript, Node supported LTS + pnpm; pin compatible toolchains/lockfiles after inspecting actual host (macOS Intel, SDK, deployment target). Start with official Tauri scaffold. Vitest, Rust tests, rustfmt, Clippy. Tailwind/shadcn when UI warrants. Tokio, serde, reqwest and a maintained async WebSocket library when real integrations require them. CPAL is a microphone candidate; native output capture is a distinct feasibility problem. Deepgram STT and OpenAI-compatible text adapter candidates, with model/provider choices configurable later. No provider keys for bootstrap/spike.

## Incremental layout
```
frontend/ or src/           # follow official scaffold; choose once
src-tauri/
  src/
    main.rs / lib.rs        # shell and command wiring
    audio/                 # only when capture starts
    session/               # later
    transcription/         # later
    conversation/          # later
    providers/             # later
  capabilities/            # least privilege
  Cargo.toml
  tauri.conf.json
```
Keep `Cargo.lock` and frontend lockfile, generated/build artifacts excluded. No empty future modules. Core code should accept ordinary Rust types and be testable without a WebView. Extract separate crate only on demonstrated need.

## Runtime target
User selects audio source(s) -> native capture -> bounded PCM buffer -> worker (normalization/resampling only if necessary) -> streaming STT -> utterance assembly -> translation and suggestions in independent tasks -> typed Tauri commands/channels or low-rate events -> React. UI receives status, levels and text, not raw PCM. Commands start/stop, configure and request help; channels carry incremental text and throttled levels. Separate mic/system source metadata and clock/format; don't mix prematurely or infer speaker identity from a combined stream. No IPC permission for arbitrary shell/files/network.

## Native audio feasibility
Mac Intel first: inspect `sw_vers`, `uname -m`, SDK/Xcode/CLT, Rust target and exact library version minimums. Test CPAL mic independently. Evaluate ScreenCaptureKit or CoreAudio taps (OS, SDK, permissions and crate support differ); CPAL loopback availability depends on selected version and platform, not implied by mic support. Prefer safe maintained bindings after checking license, maintenance and actual x86_64 support. If video is required by capture API, discard it immediately; never store/transmit it. With headphones, play known authorized audio and demonstrate system-source signal independent of mic. Check denial/revocation, no audio, device changes, stop/restart, sleep/exit as relevant. Windows WASAPI loopback and Linux PipeWire/PulseAudio are future targets, not verified support. Avoid virtual audio drivers as mandatory installation; if a fallback is needed, present trade-offs for approval. No bypass of OS permission prompts. Document whether capture is whole-system or app-specific and tell user which.

## Concurrency and audio
Capture callback produces samples with format/source/monotonic time into bounded buffers using nonblocking operations; no provider IO or UI calls in callback. Worker owns resampling and provider session. Define explicit overflow policy/counts and bounded queue duration after actual format measurements. Keep capture handle on required owning thread; avoid unsafe Send/Sync implementations. Session owns tasks, cancellation and teardown; stop is idempotent; await workers with deadlines. Avoid holding locks across await. Independent transcription, translation and suggestion tasks; cancel stale work, bound retries and surface discontinuities. Test slow downstream, errors, duplicate start/stop and disconnect; no claim that reconnect is lossless.

## Contracts and observability
Typed serde DTOs and explicit TS types/fixtures; generate bindings only if warranted. Use event IDs, session IDs, utterance IDs and sequence/timestamps when actual events appear. Distinguish STT final segment from utterance end; deduplicate, discard stale responses. Content-free structured metrics, no raw transcript logs. Target hypotheses (not measurements): partial transcript p95 <=2s, translation p95 <=3s after finalized utterance, first suggestion p95 <=3s after request. Record device/network/provider/format, sample count and method; use comparable monotonic clocks. Record idle/active CPU, memory and drops at capture gate, no invented performance guarantees.

## Security
Local assets, restrictive CSP, least-privilege capabilities per window, no remote privileged WebViews. Validate command inputs and session state. BYOK secrets eventually stored in OS keychain via reviewed implementation, never frontend bundles/localStorage/logs. Session context in memory, explicit retention opt-in only in separate scope. External providers receive audio/text only after disclosure and user start. Check provider retention policies and meeting consent. No telemetry default. Distribution/signing/notarization and updates separately reviewed.

## Implementation references (verify chosen version)
- https://v2.tauri.app/start/prerequisites/
- https://v2.tauri.app/reference/cli/
- https://v2.tauri.app/develop/calling-rust/
- https://v2.tauri.app/security/capabilities/
- https://doc.rust-lang.org/book/
- https://github.com/RustAudio/cpal
- https://docs.rs/screencapturekit/latest/screencapturekit/
- https://docs.rs/wasapi/latest/wasapi/
