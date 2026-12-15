# Project status

- Working name: Fluent Copilot (availability unverified).
- Selected direction: Rust + Tauri 2 + React, desktop-first, open-source intent, local installation/BYOK; Rust and English learning.
- FC-000 (2026-12-15): implemented and accepted by the maintainer. Initial directory contained docs and prompts only; `git status -sb` exited 128 (no Git repository).
- Adapted `create-tauri-app@4.7.5` React TS template. One local window, static Vite assets, restrictive CSP and only `allow-app-version` for `main`. Rust returns Cargo's version; React validates a numeric triplet before showing readiness.
- FC-001: public source setup approved under [AGPL-3.0-only](../LICENSE). No binary release.

## FC-021 — live STT

**Implemented; awaiting maintainer review and manual validation.** Opt-in live English transcription uses Deepgram over a fixed `wss://api.deepgram.com/v1/listen` WebSocket. Existing local meter-only capture is unchanged: without the per-source opt-in no transcription session is created, no PCM is converted for upload and no connection is made. With opt-in, the existing capture worker downmixes drained f32 frames to mono linear16 little-endian in its 100 ms drain loop (never the CPAL callback) and uses bounded non-blocking `try_send` (8 chunks, about 800 ms; full blocks are dropped whole and counted in `dropped_frames`). Raw PCM never crosses IPC.

- `src-tauri/src/transcription.rs` owns the provider boundary (`ListenProvider`/reader/writer traits with test fakes), message parsing, transcript reducer, latency metric and async session lifecycle. `tokio-tungstenite 0.30.0` with rustls/webpki roots connects with `Authorization: Token <DEEPGRAM_API_KEY>` marked as a sensitive header value; the key is read only in Rust from the environment and is never sent to the frontend, logged, put in the URL or included in errors. Redirects are never followed; HTTP statuses map to static messages (including HTTP 402 to a nonretryable insufficient-credits message, per Deepgram's documented errors), and provider descriptions and transcripts are untrusted and never logged or echoed into errors. Provider messages are parsed before locking the transcript, and provider start/duration timestamps outside JavaScript's safe-integer millisecond range are rejected so malformed values cannot poison the whole IPC payload. The query is fixed: `model=nova-3&language=en&encoding=linear16&sample_rate=<captured rate>&channels=1&interim_results=true&smart_format=true&mip_opt_out=true`.
- Each source has an explicit opt-in checkbox (disabled while that source is active or no device is selected) with disclosure that audio leaves the device to Deepgram under the user's Deepgram account terms, plus visible connection/listening/reconnecting/failed status, partial text, finalized segments and dropped-frame count. Opt-in is a per-source one-shot intent captured before the start request and cleared only for that source immediately, so a failed start cannot leave consent checked and prechecking one source does not clear the other. While a source is active, the displayed checkbox is derived from native transcription phase (connecting/listening/reconnecting); manual refresh or device change clears only that source. Active remote phases are labelled clearly, and Stop/meter stay above a height-bounded scrollable transcript that wraps long strings. `set_capture` accepts optional `transcribe: true` on start (ignored on stop); absent/false stays meter-only. Enabled `Connecting` state is created synchronously in `Slot::start` before worker creation, so API-key, runtime or thread-spawn startup failures become visible `Failed` errors and closed/stopped sessions cannot be resurrected. Missing/invalid `DEEPGRAM_API_KEY` returns a static error before capture starts.
- Stop calls a shared per-session cancellation token directly from `Slot::stop`/shutdown; its short mutex gate blocks new enqueues once stop begins, including during startup, and the token wakes connects, sends, reads and retry waits promptly. Capture/audio locks are not held across worker joins or network waits (shutdown and restart take handles under the lock and join after releasing it). A 1 s ping runs independently; `KeepAlive` is sent after 4 s without audio or a successful keepalive and resets its clock on success ([Deepgram KeepAlive guidance](https://developers.deepgram.com/docs/audio-keep-alive)); a 3 s watchdog and 5 s connect/2 s send timeouts detect failures. A dequeued chunk whose send fails or times out is counted once in `dropped_frames` (intentional cancellation is excluded; remaining queue blocks are counted once by discard). Disconnects retry with bounded exponential backoff (300/600/1200 ms, at most 3 reconnects) while the meter keeps running. Audio captured while the initial connection is opening or during a disconnect is discarded before sending, never replayed, and counted as dropped frames, so startup speech may be dropped and reconnect may leave a transcript gap.
- Partial updates replace the latest partial; final `Results` deduplicate by provider segment timing `(start_ms, duration_ms)` within a connection (not text), so repeated words at another time stay distinct. Recent dedupe keys are bounded, the transcript keeps at most the latest 100 finals in memory for the active capture session, and stale/stopped sessions cannot update it. The frontend validates payloads and merges by session and sequence; stopping preserves completed finals, clears partial text, and a new start resets the transcript.
- **Transcript lag (interim)** is defined as `max(0, sent_audio_ms_on_connection - (start + duration)*1000)` sampled when each interim `Results` arrives, where sent audio counts mono samples successfully written to the current socket. It measures lag behind audio already submitted on the current connection (network, sender-side delay and provider processing) and excludes audio still unsent in capture/transcription queues or dropped during startup/reconnect. It resets on reconnect and is not updated by finals, per Deepgram streaming latency guidance. It is a single per-interim sample shown in the UI, not a p95 claim.
- Material decisions and alternatives are recorded in [ADR 0003](adr/0003-deepgram-live-stt.md). No recording, transcript persistence or new Tauri capabilities/commands were added; `DEEPGRAM_API_KEY` is environment-only for this milestone.

### Local checks

`RUSTUP_HOME="$PWD/.rustup-local" pnpm check` exited 0 on macOS Intel: `pnpm lint` (7 files), `pnpm test` (19 Vitest tests, mock IPC), `pnpm typecheck`, Vite build (37 modules), `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo test --locked` (43 Rust tests), `cargo check --locked` and `cargo build --locked --features tauri/custom-protocol`. `plutil -lint src-tauri/Info.plist` exited 0. Synthetic offline tests cover provider message parsing including out-of-safe-range timestamp rejection, partial/final lifecycle, duplicate finals by segment timing vs equal text, provider errors and stale/closed sessions, synchronous enabled startup failure visibility, bounded transcript/queue/dedupe, latency formula, sensitive auth header, PCM downmix, explicit HTTP status mapping (including 402 credits), auth/connection failures, bounded reconnect, discarded startup/reconnect audio without replay, direct stop cancellation of queued/late-startup audio, prompt cancellation during reconnect, ping cadence and 4 s KeepAlive reset cadence, send failure/timeout chunk counting without double count or cancellation count, watchdog behavior, consent one-shot logic (both prechecked, failure clearing, refresh/device clear, reload derived active checkbox), control-error handling and meter-only paths. No real Deepgram key, network STT, GUI, device or live audio validation was run by the agent.

### Manual acceptance pending

Quit older instances. Use headphones and authorized practice audio only. Build first without the key, then launch the already-built executable directly so the key is not passed to any build command or saved in shell history:

```zsh
export RUSTUP_HOME="$PWD/.rustup-local"
pnpm check
read -s "DEEPGRAM_API_KEY?Deepgram API key (hidden): "; echo
DEEPGRAM_API_KEY="$DEEPGRAM_API_KEY" ./src-tauri/target/debug/fluent-copilot
```

Run unset-key checks with `env -u DEEPGRAM_API_KEY ./src-tauri/target/debug/fluent-copilot`. Never paste the key or transcript content into logs or reports.

1. With `env -u DEEPGRAM_API_KEY` and both opt-ins unchecked, start mic and/or system audio. Confirm audio meters still work, transcript status stays **Transcription off (meter only)**, no provider error appears and nothing is sent. With the key unset, check an opt-in and press Start; confirm a clear key error appears, capture does not start falsely and the opt-in resets.
2. While idle, precheck BOTH microphone and system audio opt-ins, then start only the microphone with a key set. Confirm only the microphone checkbox becomes active/disabled from native remote state (Connecting → Listening with explicit **Remote transcription active** label), while the system checkbox remains checked for its planned later start; stop/restart the microphone and confirm only that source needs fresh opt-in. Confirm the disclosure is visible before Start, partial text updates and finalized English segments appear, and latency updates with **Transcript lag (interim)**. Speak during Connecting and confirm startup audio is dropped/counted and not sent later. Say the same word twice as separate utterances; confirm both finals remain (dedupe is by segment, not text). Note observed lag range and any dropped frames.
3. While active, confirm the opt-in checkbox and device selector are disabled, and that Stop and the meter stay visible above a bounded scrollable transcript when many/long segments accumulate. Reload the WebView while remote transcription is active and confirm the displayed checkbox still reflects native Connecting/Listening/Reconnecting state. Press Stop; confirm status returns off promptly, no new audio is sent, partial text clears, completed finals remain, capture releases and the checkbox is unchecked. Trigger an immediate start failure (for example missing key) and confirm the opt-in does not remain checked. Restart and confirm the old session's transcript is cleared, late results from the old session do not appear and fresh opt-in is required. Repeat after manual Refresh/device change (only that source resets) and confirm both-prechecked flow: starting one source does not clear the other.
4. Opt in system audio while microphone stays meter-only (or vice versa); confirm separate source statuses/transcripts and that stopping one keeps the other's meter/transcription running. Confirm no raw PCM appears in UI/IPC and no new files are created.
5. During Listening, disrupt the network (for example toggle Wi-Fi off/on). Confirm Reconnecting appears with bounded attempts, the meter keeps running, queued audio is not replayed as duplicate text, and either a new connection resumes or Failed shows a static retry error after the bound. Press Stop during a reconnect wait and confirm it cancels promptly. Test an invalid key separately and confirm the API key rejection message without leaking the key.
6. Quit with transcription active via Command-Q and confirm clean exit (`echo $?` prints 0), device release and no transcript/audio files. Scan terminal output for presence of the key or transcript content; report any leak immediately. Verify lag excludes unsent queue audio: it reflects only audio already submitted on the current connection, not audio captured before connection or queued frames counted as dropped.

## FC-020 — realtime engine and IPC

**PASS — accepted by the maintainer after manual/adversarial checks; PR #1 is merged.** Native workers drain separate bounded PCM queues. The UI receives the latest typed meter events, tracks elapsed stream time and ignores older sessions and duplicate or late sequences. Intermediate readings may be skipped by design. PCM stays native.

Review follow-up: `audio_status({ wait })` now uses a versioned condition variable instead of a capacity-one channel with a non-blocking receiver lock, so overlapping waits sleep instead of polling and shutdown wakes them immediately without waiting for the timeout. A restart joins the finished worker before reuse; starts and worker spawn failures signal waiters. The frontend loop is extracted as `watchAudio` and tested for one in-flight request, cleanup during pending requests and late replies.

`RUSTUP_HOME="$PWD/.rustup-local" pnpm check` exited 0 on macOS Intel: lint, 13 Vitest tests (mock IPC), typecheck, Vite build, rustfmt, Clippy with warnings denied, 18 Rust tests, Cargo check and custom-protocol build. Synthetic stereo tests exercise wraparound, overload and recovery. Worker tests cover concurrent waiters, start notifications, simultaneous failures, cancellation, pending-reader wake on shutdown and independent restarts. No GUI or hardware run by the agent.

### Manual acceptance

The maintainer confirmed the checks below passed; PR #1 is merged. Reproduction steps: quit older instances and run `./src-tauri/target/debug/fluent-copilot` after the build. Use headphones and authorized practice audio.

1. Start both sources. Confirm separate levels, elapsed times, frames and drop counts for 60 seconds. Pause playback and resume; check the microphone continues.
2. Stop and restart each source three times while the other runs. The stopped meter should clear its peak and freeze its counters. Only the restarted source should reset time and frames. Watch for stale readings or stuck controls.
3. Briefly minimize the app during capture. On return verify current levels without replaying old readings. Stop during startup if possible, then quit with both active and verify device release.

## FC-011 — system audio capture

**PASS — accepted by the maintainer on the tested Intel Mac.** The maintainer confirmed all four manual checks below passed, including independent playback capture with headphones, simultaneous capture for 60 seconds, output recovery, permission restoration and device release on exit. No numerical CPU, memory or dropped-frame readings were supplied.

- `system_outputs` lists local output names, process-local keys, the current default and any eligibility errors. The selector initially suggests the default; select a supported output explicitly if it is unavailable. Only the Start action opens a tap. This neither routes playback nor changes the macOS default.
- CPAL 0.18.2 uses CoreAudio process taps on stream 0 of the selected output, including all apps playing there. Duplex outputs and unverified input capabilities are rejected because CPAL could open microphone input. No video, recording, raw audio IPC or new dependency.
- The worker checks device identity, rate and channels once per second. Disconnection, format changes and reported access errors end that source and require explicit restart. Switching the macOS default alone does not move the tap. No frames for 2 s is a stall, not proof of permission denial. A paused output may resume without restarting.
- macOS manages system audio authorization. The UI reports explicit permission errors and suggests checking playback and access when there is no signal. The app does not request screen capture or infer system audio authorization from microphone access, screen permission or silent samples.

### Local checks

`RUSTUP_HOME="$PWD/.rustup-local" pnpm check` exited 0. `pnpm lint`, `pnpm test` (9 passed, mocked IPC), `pnpm build` including `pnpm typecheck`, `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo test --locked` (14 passed), `cargo check --locked` and `cargo build --locked --features tauri/custom-protocol` all exited 0. Tests cover output selection, duplex rejection, route changes, access errors and a simulated output failure/restart while a microphone worker stays active.

`plutil -lint src-tauri/Info.plist` exited 0. Binary inspection confirmed x86_64, the current Vite asset, `system_outputs`, both usage descriptions and CoreAudio process tap create/destroy imports. No device or GUI tests were run by the agent.

### Manual acceptance and reproduction steps

Quit older instances. After `pnpm check`, run `./src-tauri/target/debug/fluent-copilot` from the root. Use headphones and authorized practice audio. Report only observations and counters.

1. Confirm **Output device** and **Refresh outputs** appear. Check that a duplex output, if present, is marked unsupported. Select the output actually playing the audio.
2. Keep the mic stopped. Start system audio, play/pause/resume and speak during the pause. Verify the level follows playback, not speech, and playback stays audible. Record permission prompts, sample rate, channels, frames and drops.
3. Run both for 60 seconds. Alternate speech and playback, then overlap. Stop each separately and verify the other continues. Repeat start/stop three times. Note CPU, memory and drops if available.
4. If possible, change the playback route, then disconnect the selected output with the mic active. Verify no automatic switch, check the mic stays active, refresh outputs and explicitly restart. Report unsupported or unavailable scenarios.
5. Test denial and restoration under System Settings → Privacy & Security → Screen & System Audio Recording. Note error or silence, relaunch if requested, and retry. Quit with both sources active and confirm indicator release and normal playback.

## FC-010 — microphone capture

**PASS — accepted by the maintainer on the tested Intel Mac.** The maintainer initially saw the previous “Local audio test” interface. After quitting and launching `./src-tauri/target/debug/fluent-copilot`, the “Local audio capture” interface listed multiple inputs, showed microphone access allowed and reported signals on both sources. The reason the older interface was visible was not established.

| Source | Format | Frames observed | Queue drops at observation |
|---|---|---:|---:|
| Microphone | 48,000 Hz, mono, f32 | 868,352 | 0 |
| System | 48,000 Hz, stereo, f32 | 772,608 | 0 |

- Select an input or refresh the list while stopped. The system default is listed first when available. The app uses a process-local identifier rather than exposing CoreAudio UIDs. It does not persist device choices or fall back to another device at start.
- `macos-privacy` 0.1.0 (MIT OR Apache-2.0, default features disabled) supplies safe Rust access to AVFoundation microphone authorization. Only explicit start can request permission. Denial, restrictions or unknown access block opening. The worker rechecks access every second while active. Cancellation stops waiting for a response; the OS dialog itself may remain.
- CPAL and the bounded 250 ms PCM queue remain native. Two seconds without frames flags a stall; five seconds without microphone frames ends the session. Silent PCM is valid. A disconnected device or stream error requires an explicit restart. The system source remains experimental.
- Local `RUSTUP_HOME="$PWD/.rustup-local" pnpm check` exited 0 after correcting a React hook lint failure. `pnpm lint`, `pnpm test` (7 passed, mock IPC), `pnpm build` including `pnpm typecheck`, `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo test --locked` (9 passed), `cargo check --locked` and `cargo build --locked --features tauri/custom-protocol` all exited 0. `RUSTUP_HOME="$PWD/.rustup-local" cargo build --manifest-path src-tauri/Cargo.toml --locked` and `plutil -lint src-tauri/Info.plist` also exited 0.

### Manual acceptance and reproduction steps

The maintainer confirmed the remaining checks passed: speech after ten seconds of silence, three stop/start cycles, switching inputs, permission denial and restoration, applicable external device checks, and device release on exit.

From the project root run `export RUSTUP_HOME="$PWD/.rustup-local"` then `pnpm dev`. Use your own speech. No recordings are needed.

1. With system capture stopped, speak, pause for over five seconds and resume. Check the meter, frame count and dropped frames.
2. Stop and restart three times. Verify counters freeze on stop, reset on restart and the microphone indicator clears on stop.
3. Deny or revoke microphone access in macOS Privacy & Security, then restore it. Relaunch if macOS requests it. Refresh inputs and verify that a new explicit start is required.
4. If available, select an external microphone, unplug it and confirm capture does not switch to another input. Reconnect, refresh and retry. Report any unavailable scenarios.
5. With headphones, confirm the experimental system meter still works independently. Close during microphone capture and verify release; repeat with Command-Q.

## FC-POC-001

**PASS — audio feasibility on the maintainer's Intel Mac.** The maintainer manually confirmed independent microphone capture, independent system capture, simultaneous capture and device release. This result applies to the tested setup only. The following notes describe the original spike.

### Implementation and limits

- Intel `x86_64-apple-darwin`, macOS 26.6.2 (25G83), Xcode 16.4, SDK 15.5, Rust 1.97.1. The SDK declares `AudioHardwareCreateProcessTap` from 14.2; [CPAL 0.18.2](https://docs.rs/crate/cpal/0.18.2/source/README.md) requires 14.6+ for loopback. Deployment minimum set to 14.6 for the spike, not a compatibility claim.
- CPAL (Apache-2.0) opens the default microphone or a private CoreAudio process tap and temporary aggregate device on stream 0 of the default output. All processes on that output are in scope, not a selected app. No video. Output devices advertising input are rejected because CPAL would choose input instead of a tap. Stop and restart after route changes. No virtual driver or second backend.
- Each source uses an independent `rtrb` 0.4.1 queue (MIT OR Apache-2.0), interleaved f32 at the default rate and channel count (8–192 kHz, 1–8 channels). Capacity is floor(rate / 4) frames, about 250 ms; at 48 kHz stereo, 12,000 frames or 96,000 bytes. Full queue: reject the incoming block and count its frames. Counts describe processed frames and local queue drops, not OS losses.
- Workers measure absolute peak across channels every 100 ms. React reads snapshots about every 150 ms while active. Serde (MIT OR Apache-2.0) serializes only status, format, levels and counters. No audio storage or network. Stop releases the stream on its worker; closing requests both stops and joins workers. A pending OS permission dialog may require a response before shutdown completes.
- Permission strings are embedded. Explicit permission errors are shown when reported. No independent OS authorization query: zero samples cannot distinguish silence from denied access; “Signal observed” means nonzero PCM occurred in this session. No frames for 2 s is a separate stalled state. Record the actual macOS prompt and app/terminal attribution.

### Local evidence

`RUSTUP_HOME="$PWD/.rustup-local" pnpm check` exited 0: `pnpm lint` (7 files), `pnpm test` (5 passed, mocked IPC), `pnpm build` including `pnpm typecheck` (37 modules), then in `src-tauri/`: `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo test --locked` (5 passed including synthetic PCM, overflow, lifecycle and stall recovery), `cargo check --locked`, `cargo build --locked --features tauri/custom-protocol` (all 0).

`RUSTUP_HOME="$PWD/.rustup-local" cargo build --manifest-path src-tauri/Cargo.toml --locked` and `plutil -lint src-tauri/Info.plist` exited 0. `file`, `xcrun vtool -show-build`, `nm -u` and Mach-O plist inspection confirmed x86_64, minimum 14.6, SDK 15.5, tap create/destroy imports and both usage descriptions. These checks do not verify actual signal or teardown.

### Manual evidence sheet

Run `export RUSTUP_HOME="$PWD/.rustup-local"` then `pnpm dev` from the root. Close unrelated audio apps, use headphones, and play only authorized practice material. Do not submit recordings or conversation content. Note the system prompt, input/output type, peak range, frame count, Hz, channels, drops and whether playback stays normal. Read final counters before starting the next session.

| Test | Expected observation | Actual |
|---|---|---|
| Launch and idle, 60 s | Both stopped; note CPU % and memory in Activity Monitor for the app and WebView | Pending |
| Microphone only | Speak, pause, speak. Mic follows voice; system stays stopped | Independent capture confirmed |
| System only | Stop mic first. Play/pause through headphones; output follows playback, not speech. Playback remains audible | Independent capture confirmed |
| Both, 60 s | Alternate voice and playback, then overlap. Record both counters, drops, CPU % and memory with the same process selection | Simultaneous capture confirmed; duration and metrics not reported |
| Silence | Levels decay; distinguish zero PCM from stalled frame counts | Pending |
| Deny and restore each permission | Check Privacy & Security → Microphone and Screen & System Audio Recording. Note prompts, error or silence; restart if requested and retest | Pending |
| Missing/disconnected device | Stop, disconnect an external device and retry; note fallback or failure. If unavailable to test, record why | Pending |
| Three start/stop cycles | Each counter resets on start and freezes on stop. Stopping one leaves the other responsive | Pending |
| Close while active | Check window close and Command-Q separately; confirm capture indicators clear and normal playback continues | Device release confirmed; exit paths not reported separately |
| Optional window pin | Toggle on/off over another ordinary window. Report separately from audio | Pending |

Pending rows indicate missing evidence, not failures. Window pinning is separate from audio feasibility. Production capture requires explicit approval.

## FC-000 local build evidence

- `sw_vers`: macOS 26.6.2 (25G83); `uname -m`: x86_64; `sysctl -n machdep.cpu.brand_string`: Intel Core i9-9880H.
- `xcode-select -p`: `/Applications/Xcode.app/Contents/Developer`; Xcode 16.4 (16F6), CLT installed, SDK 15.5, Apple clang 17.0.0 (clang-1700.0.13.5).
- `rustc -Vv`: stable 1.97.1 (8bab26f4f, LLVM 22.1.6); `cargo -V`: 1.97.1 (c980f4866). Host and only installed target: `x86_64-apple-darwin`. Global `cargo fmt --version` and `cargo clippy --version` initially exited 1 (missing components). Installed pinned Rust with both components under `.rustup-local` only; use [README setup](../README.md).
- Node 24.18.0, pnpm 10.33.0, React 19.2.9, TypeScript 5.9.3. `pnpm exec tauri info` (0): Tauri/CLI 2.13.1, API 2.13.0, tauri-build 2.8.1, no plugins. Both Rust packages require Rust 1.92 or newer.
- `pnpm install --frozen-lockfile` (0): lockfile up to date. pnpm skipped the esbuild postinstall; Vite built successfully. First `pnpm check` exited 101 during Clippy (indexed scaffold PNG); switched to the template's RGBA 32x32 PNG.

FC-000 `RUSTUP_HOME="$PWD/.rustup-local" pnpm check` exited 0. Local checks only at bootstrap. Cargo commands run in `src-tauri/`.

| Command | Exit | Relevant output |
|---|---:|---|
| `pnpm lint` | 0 | `Checked 3 files in 51ms. No fixes applied.` |
| `pnpm test` | 0 | `3 passed (3)` (mock IPC: success, malformed payload, rejection) |
| `pnpm typecheck` (inside build) | 0 | `tsc --noEmit`, no diagnostics |
| `pnpm build` | 0 | Vite 7.3.8: `30 modules transformed.`, `built in 1.33s` |
| `cargo fmt --check` | 0 | No diff |
| `cargo clippy --locked --all-targets -- -D warnings` | 0 | `Finished` dev profile in 4.93s |
| `cargo test --locked` | 0 | `test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s` |
| `cargo check --locked` | 0 | `Finished` dev profile in 5.19s |
| `cargo build --locked --features tauri/custom-protocol` | 0 | `Finished` dev profile in 31.79s |

`file src-tauri/target/debug/fluent-copilot`: `Mach-O 64-bit executable x86_64`. `xcrun vtool -show-build` reports minimum 10.13 and SDK 15.5; `otool -L` confirms WebKit linkage. Binary metadata does not establish support for older systems.

**Manual acceptance:** the maintainer confirmed the FC-000 checklist, including one window, live `Ready to start. Version 0.1.0` and clean exit. Automated IPC tests use mocks. See FC-POC-001 above for subsequent device testing.

## FC-001 pre-publication evidence

- Initialized `main` in place with no prior Git history or remotes. Added bilingual documentation, community policies, GitHub forms and a macOS CI job. No application source changes.
- Reviewed 41 publication candidates, including project prompts and the template PNG. Gitleaks 8.30.1 reported `no leaks found`. Personal path and credential pattern checks found no matches. Dependency directories, generated files and build outputs are excluded.
- Reviewed license declarations for 377 locked Cargo dependencies and 123 npm packages. No incompatible terms identified for source publication. Five MPL-2.0 crates (`cssparser`, `cssparser-macros`, `dtoa-short`, `option-ext`, `selectors`) remain separate dependencies. Preserve notices and check source obligations before distributing binaries.
- `pnpm install --frozen-lockfile --offline` and `RUSTUP_HOME="$PWD/.rustup-local" pnpm check` exited 0. Three Vitest tests, one Rust test, typecheck, lint, Vite build, rustfmt, Clippy, Cargo check and native build passed.
- Workflow checks: actionlint, zizmor, poutine and pinact verification exited 0. Remote results are tracked in [GitHub Actions](https://github.com/fMoyano90/fluent-copilot/actions/workflows/ci.yml), separately from local evidence.
