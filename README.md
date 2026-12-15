# Fluent Copilot

**Break language barriers. Unlock opportunities.**

[Español](README.es.md) · [Roadmap](docs/ROADMAP.md) · [Contributing](CONTRIBUTING.md)

Fluent Copilot is an open-source desktop project for professionals who want to communicate more confidently in English. It started with a challenge familiar to many Latin American developers: explaining a technical decision in a second language while the conversation moves on.

Our goal is to help people express their own ideas in the moment and practice afterward, so they need less assistance over time.

> **Early development:** The maintainer [verified experimental audio capture](docs/STATUS.md#fc-poc-001) on one Intel Mac. The prototype requires macOS 14.6+. Live English transcription via Deepgram is implemented behind explicit per-source opt-in, and macOS Keychain credential storage is implemented; both await remaining manual validation. Translation, AI assistance and an installer are not available yet.

## What works today

Choose a microphone under **Input device** and press **Start microphone** to request access and measure your voice. Stop before changing devices. Use **Refresh inputs** after reconnecting a microphone or changing permissions. [Microphone capture and recovery were verified on one Intel Mac](docs/STATUS.md#fc-010--microphone-capture).

Under **Output device**, select the device playing your authorized audio and press **Start system audio**. Use headphones. The tap covers all apps on that output, not a single app. Duplex devices are unsupported. To switch, stop, **Refresh outputs**, select and restart. [Output selection and recovery were verified on one Intel Mac](docs/STATUS.md#fc-011--system-audio-capture). Raw audio never crosses IPC.

Live English transcription is opt-in per source. Check **Transcribe microphone/system audio with Deepgram (English)** before pressing Start. The UI then discloses that this source's audio is streamed off-device to `wss://api.deepgram.com/v1/listen` under your Deepgram account terms (model-improvement opt-out requested with `mip_opt_out=true`). Leave the box unchecked for local meter-only capture; audio is never sent for a source without that opt-in. Opt-in is a per-source one-shot intent: it is consumed by that source's start attempt (cleared immediately even on immediate failure), prechecking both sources preserves the other's intent, and while active the checkbox reflects native remote transcription state; manual refresh or device change clears only that source. While remote transcription is connecting, listening or reconnecting, the source status shows that explicitly. Changing the opt-in requires stopping the source first. Leaving the box unchecked never constructs a provider session, converts PCM for upload or opens a network connection.

Partial and finalized segments appear per source with a **Transcript lag (interim)** metric, while Stop and the meter stay above the bounded, scrollable transcript; no audio or transcript is recorded or saved. Stop cancels transcription directly and promptly, with no new audio sent after stop. Audio captured before the first connection opens (DNS/TLS/handshake) or during a reconnect is discarded and counted as dropped frames rather than replayed; reconnects are bounded and may leave a transcript gap. [Live STT status](docs/STATUS.md#fc-021--live-stt).

**Deepgram credential:** In the **Deepgram credential** section you can explicitly save or replace a key in this app's own macOS Keychain entry (`local.fluentcopilot.desktop` / `deepgram-api-key`) or delete only that entry. The masked, uncontrolled entry is sent to the native process only for the save action and clears promptly; the app never displays the key again, returns it over IPC, logs it or stores it outside the Keychain entry. The status checks only whether this app's entry exists—without retrieving the saved key—and shows the effective source without showing the key: `DEEPGRAM_API_KEY` in the environment is a clearly labelled override that takes precedence and is never imported automatically; an explicitly set empty/whitespace value is reported as an invalid override with fix/unset guidance and never falls back to the Keychain. Otherwise the saved Keychain entry is used. Missing, invalid or denied Keychain access returns a static error before capture starts with no silent fallback, and local meter-only capture works without a key or retrieving a saved password. If Keychain presence is unknown (including after a rejected refresh or uncertain save/delete failure), saving and deleting are disabled so an existing entry cannot be overwritten silently. [Keychain credential status](docs/STATUS.md#fc-0211--macos-keychain-credential-storage).

## Roadmap

1. Microphone and system audio tested separately and together on one Intel Mac.
2. Build production capture controls, streaming transcription and English-to-Spanish translation.
3. Let users request short response suggestions and practice speaking independently.
4. Evaluate other platforms and distribution after device testing.

See the [milestone gates](docs/ROADMAP.md) for the evidence required at each step.

## Desktop architecture and privacy

Rust and Tauri 2 host a React 19 interface built with strict TypeScript and Vite. Assets are bundled locally. There is no HTTP server, account or telemetry. The only outbound connection is an opt-in WebSocket to Deepgram while at least one opted-in source is active. [Architecture](docs/ARCHITECTURE.md) describes the native audio pipeline and transcription session.

Capture is visible, consensual and user-controlled, with no recording or transcript storage. **Bring Your Own Key (BYOK):** live transcription currently uses Deepgram. You can save the key in this app's macOS Keychain entry, or set `DEEPGRAM_API_KEY` in the environment as a clearly labelled override that takes precedence and is never auto-imported. The Rust process handles the key and never returns it to the frontend, logs it, puts it in URLs or stores it outside that Keychain entry; credential status only checks entry presence without reading the password. You pay Deepgram directly for usage and its processing/retention terms apply. Without opt-in, no key is needed, no saved password is retrieved and no provider connection is made. Raw audio never crosses IPC.

## Local setup (Intel Mac)

Use Xcode with Command Line Tools and the macOS SDK (tested build: Xcode 16.4, SDK 15.5), rustup, Node 24.18.0 and pnpm 10.33.0. See [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) and [local evidence](docs/STATUS.md).

Clone the repository and install the project-local toolchain. Set `RUSTUP_HOME` **in each new shell** from the project root. Keep both lockfiles.

```sh
git clone https://github.com/fMoyano90/fluent-copilot.git
cd fluent-copilot
export RUSTUP_HOME="$PWD/.rustup-local"
rustup toolchain install 1.97.1 --profile minimal --component rustfmt,clippy --no-self-update
pnpm install --frozen-lockfile
pnpm check
```

For live transcription, build first without any key (`pnpm check` or `pnpm build`). Then launch the already-built executable with the environment variable unset and enter your key in the app's masked **Deepgram credential** field to save it explicitly in macOS Keychain:

```sh
env -u DEEPGRAM_API_KEY ./src-tauri/target/debug/fluent-copilot
```

Alternatively, pass your own key only to the already-built executable through a hidden zsh prompt as the labelled environment override. Avoid literal `export` commands (shell history), passing the key to build commands (including `pnpm dev`, which runs a frontend build), or storing it in frontend config. The app never imports the environment override into the Keychain automatically:

```zsh
read -s "DEEPGRAM_API_KEY?Deepgram API key (hidden): "; echo
DEEPGRAM_API_KEY="$DEEPGRAM_API_KEY" ./src-tauri/target/debug/fluent-copilot
```

`pnpm check` stops at the first failure. Its individual steps, in order:

```sh
pnpm lint
pnpm test
pnpm build
cd src-tauri
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo check --locked
cargo build --locked --features tauri/custom-protocol
cd ..
```

`pnpm build` runs `pnpm typecheck` and `vite build`. Build the frontend before Cargo so Tauri can embed `dist/`. The final debug executable is `src-tauri/target/debug/fluent-copilot`. No installer is built.

## Manual desktop check

```sh
export RUSTUP_HOME="$PWD/.rustup-local"
pnpm dev
```

This builds static assets and runs `tauri dev --no-dev-server`. Restart after frontend edits. Expect one **Fluent Copilot** window showing **Ready to start. Version 0.1.0** after the native response. A version verification error or a persistent checking message fails the check. Quit with Command-Q and confirm the terminal returns without errors (`echo $?` should print `0`).

Vitest mocks IPC and provider messages. Only a manual run with your own authorized audio and Deepgram key checks live WebView, Keychain prompts, WebSocket, capture and teardown. For transcription, build without the key and launch the built executable instead of `pnpm dev`, using either the Keychain field with `env -u DEEPGRAM_API_KEY` or the hidden zsh environment override above; follow the [FC-021 manual checks](docs/STATUS.md#fc-021--live-stt) and [FC-021.1 Keychain checks](docs/STATUS.md#fc-0211--macos-keychain-credential-storage), and never use confidential audio or paste keys into logs or reports.

## Contribute

Bug reports, accessibility feedback and documentation improvements are welcome. Read the [contribution guide](CONTRIBUTING.md) and [code of conduct](CODE_OF_CONDUCT.md). Report vulnerabilities [privately](SECURITY.md).

## License

[GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`). The adapted [Tauri template](https://github.com/tauri-apps/create-tauri-app) and its icon retain their [MIT notice](LICENSE-TAURI-MIT). Dependencies retain their own licenses.
