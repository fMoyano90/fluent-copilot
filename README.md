# Fluent Copilot

**Break language barriers. Unlock opportunities.**

[Español](README.es.md) · [Roadmap](docs/ROADMAP.md) · [Contributing](CONTRIBUTING.md)

Fluent Copilot is an open-source desktop project for professionals who want to communicate more confidently in English. It started with a challenge familiar to many Latin American developers: explaining a technical decision in a second language while the conversation moves on.

Our goal is to help people express their own ideas in the moment and practice afterward, so they need less assistance over time.

> **Early development:** The maintainer [verified experimental audio capture](docs/STATUS.md#fc-poc-001) on one Intel Mac. The prototype requires macOS 14.6+. No transcription, translation, AI assistance or installer is available.

## What works today

Choose a microphone under **Input device** and press **Start microphone** to request access and measure your voice. Stop before changing devices. Use **Refresh inputs** after reconnecting a microphone or changing permissions. [Microphone capture and recovery were verified on one Intel Mac](docs/STATUS.md#fc-010--microphone-capture).

Under **Output device**, select the device playing your authorized audio and press **Start system audio**. Use headphones. The tap covers all apps on that output, not a single app. Duplex devices are unsupported. To switch, stop, **Refresh outputs**, select and restart. [Output selection and recovery were verified on one Intel Mac](docs/STATUS.md#fc-011--system-audio-capture). Raw audio never crosses IPC.

## Roadmap

1. Microphone and system audio tested separately and together on one Intel Mac.
2. Build production capture controls, streaming transcription and English-to-Spanish translation.
3. Let users request short response suggestions and practice speaking independently.
4. Evaluate other platforms and distribution after device testing.

See the [milestone gates](docs/ROADMAP.md) for the evidence required at each step.

## Desktop architecture and privacy

Rust and Tauri 2 host a React 19 interface built with strict TypeScript and Vite. Assets are bundled locally. There is no HTTP server, account, telemetry or provider connection. [Architecture](docs/ARCHITECTURE.md) describes the planned native audio pipeline and where Tokio may be needed.

Future capture must be visible, consensual and user-controlled, with no recording or transcript storage by default. We plan provider-independent adapters and **Bring Your Own Key (BYOK)**: you choose a provider and pay its usage charges directly. Cloud processing may send data off-device and must be disclosed before use. No key is needed today.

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

Vitest mocks IPC; only the manual run checks the live WebView connection and shutdown.

## Contribute

Bug reports, accessibility feedback and documentation improvements are welcome. Read the [contribution guide](CONTRIBUTING.md) and [code of conduct](CODE_OF_CONDUCT.md). Report vulnerabilities [privately](SECURITY.md).

## License

[GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`). The adapted [Tauri template](https://github.com/tauri-apps/create-tauri-app) and its icon retain their [MIT notice](LICENSE-TAURI-MIT). Dependencies retain their own licenses.
