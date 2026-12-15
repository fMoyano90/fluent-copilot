# Project status

- Working name: Fluent Copilot (availability unverified).
- Selected direction: Rust + Tauri 2 + React, desktop-first, open-source intent, local installation/BYOK; Rust and English learning.
- FC-000 (2026-12-15): implemented and accepted by the maintainer. Initial directory contained docs and prompts only; `git status -sb` exited 128 (no Git repository).
- Adapted `create-tauri-app@4.7.5` React TS template. One local window, static Vite assets, restrictive CSP and only `allow-app-version` for `main`. Rust returns Cargo's version; React validates a numeric triplet before showing readiness.
- FC-001: public source setup approved under [AGPL-3.0-only](../LICENSE). No binary release.

## FC-020 — realtime engine and IPC

**Implemented; awaiting review and manual acceptance.** Native workers drain separate bounded PCM queues. The UI receives the latest typed meter events, tracks elapsed stream time and ignores older sessions and duplicate or late sequences. Intermediate readings may be skipped by design. PCM stays native.

Review follow-up: `audio_status({ wait })` now uses a versioned condition variable instead of a capacity-one channel with a non-blocking receiver lock, so overlapping waits sleep instead of polling and shutdown wakes them immediately without waiting for the timeout. A restart joins the finished worker before reuse; starts and worker spawn failures signal waiters. The frontend loop is extracted as `watchAudio` and tested for one in-flight request, cleanup during pending requests and late replies.

`RUSTUP_HOME="$PWD/.rustup-local" pnpm check` exited 0 on macOS Intel: lint, 13 Vitest tests (mock IPC), typecheck, Vite build, rustfmt, Clippy with warnings denied, 18 Rust tests, Cargo check and custom-protocol build. Synthetic stereo tests exercise wraparound, overload and recovery. Worker tests cover concurrent waiters, start notifications, simultaneous failures, cancellation, pending-reader wake on shutdown and independent restarts. No GUI or hardware run by the agent.

### Manual acceptance pending

Quit older instances and run `./src-tauri/target/debug/fluent-copilot` after the build. Use headphones and authorized practice audio.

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
