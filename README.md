# Fluent Copilot

**Break language barriers. Unlock opportunities.**

[Español](README.es.md) · [Roadmap](docs/ROADMAP.md) · [Contributing](CONTRIBUTING.md)

Fluent Copilot is an open-source desktop project for professionals who want to communicate more confidently in English. It started with a challenge familiar to many Latin American developers: explaining a technical decision in a second language while the conversation moves on.

Our goal is to help people express their own ideas in the moment and practice afterward, so they need less assistance over time.

> **Early development:** The maintainer [verified experimental audio capture](docs/STATUS.md#fc-poc-001) and a personal installation on one Intel Mac. The prototype requires macOS 14.6+. [MVP stabilization](docs/STATUS.md#mvp-stabilization) is in progress. Reply suggestions are manual by default, with an optional per-session automatic mode for new system-audio questions. There is no public installer.

## What works today

**Device upgrade:** If a previously selected device is shown as unavailable after upgrading, reselect it once in **Configuración** and save. The app now remembers stable device identifiers and will not silently switch a missing selection to another device.

**Listen locally:** Use **Configuración → Voz en inglés → Probar voz**. If needed, **Abrir voces de macOS** opens Accessibility settings, where you can download an English system voice. Retry after the download. When the WebView cannot find an English voice, the desktop app uses macOS `say` locally. Playback does not call OpenAI.

**Express an idea:** Choose **Traducir** for a faithful translation when you know what you want to say in Spanish, or **Redactar** to develop an idea into a spoken English answer. For a work story, describe the situation, what you did and any outcome you want to mention. For a concept, describe what you want to explain and to whom. Both modes share one idea draft, separate from the question draft and line anchor, and send only that idea text to OpenAI when submitted, without the profile, session note or conversation memory.

**Follow the conversation:** The single footer composer has three modes, each with its own independent ⓘ disclosure: **Responder** (default), **Redactar** and **Traducir**. In **Responder**, type a question or choose **Responder** on a transcript line, which switches to **Responder** and sends that line as a reply request immediately; there is no manual accumulation of context for replies. Enter sends and Shift+Enter inserts a newline. The newest turn stays highlighted above scrollable history. In narrow windows, choose **Conversación** to return to the transcript.

Audio levels and capture status appear in the navigation bar. **Limpiar respuesta** in the suggestions panel clears the response while preserving conversation memory and the session note.

**Start fresh:** Choose **Nueva sesión → Limpiar y continuar** to discard history, drafts, bookmarks, speaker corrections, selected context, session context, typed ideas, suggestions, conversation memory and its opt-ins. Active devices, echo cancellation, Deepgram connections and translation stay on. Use **Detener** to stop audio. Preferences and the optional profile are preserved.

**Correct a voice:** Click a participant label and choose another number if Deepgram split one person across labels. This applies to that detected voice in the same connection, including future turns and selected context. Choose the original number to undo it. Corrections do not rewrite manually edited text or trigger a new request.

Choose a microphone under **Input device** and press **Start microphone** to request access and measure your voice. Stop before changing devices. Use **Refresh inputs** after reconnecting a microphone or changing permissions. [Microphone capture and recovery were verified on one Intel Mac](docs/STATUS.md#fc-010--microphone-capture).

Under **Output device**, select the device playing your authorized audio and press **Start system audio**. Use headphones. The tap covers all apps on that output, not a single app. Duplex devices are unsupported. To switch, stop, **Refresh outputs**, select and restart. [Output selection and recovery were verified on one Intel Mac](docs/STATUS.md#fc-011--system-audio-capture). Raw audio never crosses IPC.

Live English transcription is opt-in per source. Check **Transcribe microphone/system audio with Deepgram (English)** before pressing Start. The UI then discloses that this source's audio is streamed off-device to `wss://api.deepgram.com/v1/listen` under your Deepgram account terms (model-improvement opt-out requested with `mip_opt_out=true`). Leave the box unchecked for local meter-only capture; audio is never sent for a source without that opt-in. Opt-in is a per-source one-shot intent: it is consumed by that source's start attempt (cleared immediately even on immediate failure), prechecking both sources preserves the other's intent, and while active the checkbox reflects native remote transcription state; manual refresh or device change clears only that source. While remote transcription is connecting, listening or reconnecting, the source status shows that explicitly. Changing the opt-in requires stopping the source first. Leaving the box unchecked never constructs a provider session, converts PCM for upload or opens a network connection.

Only system audio shows a live draft. Both sources contribute finalized turns to the conversation. No audio or transcript is recorded or saved. Stop cancels transcription directly and promptly, with no new audio sent after stop. Audio captured before the first connection opens (DNS/TLS/handshake) or during a reconnect is discarded and counted as dropped frames rather than replayed; reconnects are bounded and may leave a transcript gap. [Live STT status](docs/STATUS.md#fc-021--live-stt).

**Using speakers:** Start transcription on both sources. Sonora AEC3 uses system playback as a local reference to reduce echo before microphone audio reaches Deepgram. It adds about 40 ms of microphone buffering at supported rates (including 44.1 and 48 kHz). A secondary text filter hides likely duplicate turns of at least three words, including echoes spanning multiple speakers in one final. It can hide an immediate deliberate repetition or miss a differently transcribed echo. For listening only, start system audio alone.

**Participants:** System transcription requests [Deepgram speaker diarization](https://developers.deepgram.com/docs/diarization). The app labels finalized voices as **Participante 1**, **Participante 2**, etc. The microphone stays **Tú**. Numbers are estimates within one connection, not verified identities; they may change on reconnect. Missing labels fall back to **Audio del sistema**. Each turn can generate a separate translation request. See [ADR 0010](docs/adr/0010-echo-and-speakers.md).

**Translation:** Choose English → Spanish or Spanish → English before capture. With Deepgram transcription enabled, either source can opt into finals-only translation. Only system audio offers live OpenAI translation (partial and final text). Both modes use `https://api.openai.com/v1/responses` with `gpt-5.4-mini`, `store: false`, no audio, tools or history. Account terms, retention and charges apply. Live mode can cost more: overlapping partials may be sent during playback. Draft translations can change and never enter history as drafts. Final translations are matched by segment ID. The displayed latency measures time after finalization, not time from speech to first draft. No transcript or translation is saved. [Live translation design](docs/adr/0008-incremental-translation.md).

**Assistance:** With OpenAI enabled, the footer composer's **Responder** mode sends a typed question or selected transcript line to OpenAI for an English reply and Spanish meaning, with optional profile, session note and conversation memory. **Redactar** develops an idea and **Traducir** translates one faithfully, sending only the shared idea text. Each mode has an independent ⓘ disclosure; you can cancel, clear, copy or listen locally. Each reply is a single request; drafts are never added to the conversation or history. [Meeting overlay](docs/adr/0007-meeting-overlay.md).

**Session performance:** Expand **Rendimiento de la sesión** inside **Captura de audio** to see local-only averages and counts for transcription finalization, translation latency, sent audio, final versus live-draft translation attempts, assistance attempts and request-to-suggestion time. It also shows input and output tokens reported by OpenAI for successful responses, grouped for assistance (manual reply, automatic reply, **Traducir/Redactar**) and for translation drafts versus finals. These are reported usage, not billed amounts; cancellations, stale, failed or missing usage can be absent from the totals, and an exact draft reused as a final is counted once. All values stay in memory, contain no content, last across capture restarts and reset with **Nueva sesión**. No extra provider calls or data storage are added.

**Conversation memory:** In **Sugerencias**, **Memoria conversacional** is off by default and lasts only for the current session; it works independently of automatic suggestions while system audio is listening. When checked, manual and automatic replies can use up to 20 earlier transcript lines (6,000 characters max), in order and only before the question you reply to; only lines finalized after each box is checked are included, and partials, translations, assistant replies and anything said after a targeted line are never included. A typed question uses the latest eligible lines. Check the separate **Incluir mis intervenciones** box to include only microphone lines finalized after you check it.

- **Privacy and cost:** Memory is sent to OpenAI only when you request a reply or when automatic suggestions are on, together with the question, optional profile and session note. Audio never goes to OpenAI, and memory is not saved or logged. More memory can increase OpenAI usage and cost, with no measured quality gain.
- **What gets cleared:** **Limpiar respuesta** clears the reply but keeps memory and the session note; **Reiniciar memoria** starts a fresh history without stopping capture; **Nueva sesión** turns memory off and clears it. A system restart or reconnect clears memory, and a microphone reconnect clears microphone turns. **Traducir** and **Redactar** never use memory.

**Optional auto suggestions:** In **Sugerencias**, a separate opt-in checkbox (off by default, per-session, never persisted) turns on automatic reply suggestions. When enabled, a new finalized system-audio turn whose trimmed text ends in `?` is sent as a single reply request after a 350 ms debounce (same model); a newer system final cancels and replaces any pending or in-flight auto request. The same request includes **Memoria conversacional** when checked, plus your optional profile and session note, never the microphone audio track, manual context field or translations. System audio covers every app playing on the selected output, and no speaker is identified. [FC-041](docs/STATUS.md#fc-041--optional-auto-suggestions) · [FC-043](docs/STATUS.md#fc-043--conversation-memory).

**Session context:** **Contexto de sesión** is collapsible with an indicator and holds an optional, temporary note for the current session, such as the meeting goal or background. It is sent to OpenAI only with manual or automatic reply suggestions, never with translation or **Traducir/Redactar** wording. It is capped at 2,048 code points (spaces count), reported rather than truncated, kept in memory only, and accompanies the question and, only if you opt in, your profile. **Limpiar respuesta** leaves it intact; its own clear action or **Nueva sesión** discards it.

**Optional profile:** In **Configuración → Mi perfil**, adapt the CV template or paste your own Markdown (UTF-8, up to 8,192 characters). Saving creates `~/Library/Application Support/local.fluentcopilot.desktop/profile.md` as plain text. You can also edit it externally. When profile use is enabled, each reply suggestion sends the current file contents to OpenAI alongside the selected context. Translation and idea wording never use it. Use for practice or permitted conversations.

**Deepgram and OpenAI credentials:** In the **Deepgram credential** section you can explicitly save or replace a key in this app's own macOS Keychain entry (`local.fluentcopilot.desktop` / `deepgram-api-key`) or delete only that entry. The **OpenAI credential** section works the same way with its own separate fixed account (`local.fluentcopilot.desktop` / `openai-api-key`), leaving the Deepgram entry untouched. Each masked, uncontrolled entry is sent to the native process only for the save action and clears promptly; the app never displays a key again, returns it over IPC, logs it or stores it outside its Keychain entry. Each status checks only whether this app's entry exists—without retrieving the saved key—and shows the effective source without showing the key: `DEEPGRAM_API_KEY` and `OPENAI_API_KEY` in the environment are clearly labelled overrides that take precedence and are never imported automatically; an explicitly set empty/whitespace value is reported as an invalid override with fix/unset guidance and never falls back to the Keychain. Otherwise the saved Keychain entry is used. Missing, invalid or denied Keychain access returns a static error before capture starts with no silent fallback, and local meter-only capture works without a key or retrieving a saved password. If Keychain presence is unknown (including after a rejected refresh or uncertain save/delete failure), saving and deleting are disabled so an existing entry cannot be overwritten silently. [Keychain credential status](docs/STATUS.md#fc-0211--macos-keychain-credential-storage).

## Roadmap

1. Microphone and system audio tested separately and together on one Intel Mac.
2. Build production capture controls, streaming transcription and English-to-Spanish translation.
3. Let users request short response suggestions manually through the unified footer composer — **Responder**, **Redactar** and **Traducir** (FC-044) — or, optionally, automatically for new finalized system questions (FC-041), with shared optional conversation memory for manual and automatic replies (FC-043, superseding FC-042's automatic-only history), and practice speaking independently.
4. Evaluate other platforms and distribution after device testing.

See the [milestone gates](docs/ROADMAP.md) for the evidence required at each step.

## Desktop architecture and privacy

Rust and Tauri 2 host a React 19 interface built with strict TypeScript and Vite. Assets are bundled locally. There is no HTTP server, account or telemetry. Outbound connections exist only after explicit user action/opt-in: an opt-in WebSocket to Deepgram while at least one opted-in source is active, an opt-in HTTPS text-only request to OpenAI when a finalized segment is ready for translation, and an HTTPS text-only OpenAI single reply request from the composer's **Responder** mode (immediate on line **Responder** or typed question) or, only when the optional auto-suggestion opt-in is enabled, for each newly finalized system question after a 350 ms debounce; **Redactar** and **Traducir** send only the shared idea text. Manual and automatic replies include the optional bounded conversation-memory suffix only when **Memoria conversacional** is enabled. [Architecture](docs/ARCHITECTURE.md) describes the native audio pipeline, transcription session, translation worker and manual assistance service.

Capture is visible, consensual and user-controlled, with no recording or transcript storage. **Bring Your Own Key (BYOK):** live transcription uses Deepgram, while live Spanish translation and manual assistance use OpenAI with separate keys (one OpenAI key for both OpenAI features). You can save each key in this app's own macOS Keychain entry, or set `DEEPGRAM_API_KEY`/`OPENAI_API_KEY` in the environment as clearly labelled overrides that take precedence and are never auto-imported. The Rust process handles the keys and never returns them to the frontend, logs them, puts them in URLs or stores them outside those Keychain entries; credential status only checks entry presence without reading the password. You pay Deepgram and OpenAI directly for usage, and their processing/retention terms apply. Without opt-in/action, no key is needed, no saved password is retrieved and no provider connection is made. Raw audio never crosses IPC and is never sent to OpenAI; assistance inputs, recent-conversation snapshots and results are never logged or persisted.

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

For Spanish translation, save your own OpenAI key in the app's masked **OpenAI credential** fieldset or pass it only to the already-built executable as the labelled environment override (again, never to build commands or `pnpm dev`):

```zsh
read -s "OPENAI_API_KEY?OpenAI API key (hidden): "; echo
OPENAI_API_KEY="$OPENAI_API_KEY" ./src-tauri/target/debug/fluent-copilot
```

Set both environment variables only if both features are used. The same OpenAI key enables opt-in live translation and manual assistance. Manual assistance sends text only after you press its action button; the optional auto-suggestion opt-in (off by default) additionally sends each newly finalized system question ending in `?` after a 350 ms debounce. Manual and automatic replies include the shared optional conversation-memory suffix only when **Memoria conversacional** is checked (system turns, and microphone turns only with its separate **Incluir mis intervenciones** checkbox); **Traducir** and **Redactar** never use it. Translation is disabled unless its per-source checkbox is checked together with transcription; neither provider receives content without that source's start and opt-in or, for assistance, your explicit button click or auto-suggestion opt-in.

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

Vitest mocks IPC and provider messages. Only a manual run with your own authorized audio and Deepgram/OpenAI keys checks live WebView, Keychain prompts, WebSocket, HTTPS translation/assistance requests, capture and teardown. For transcription, translation and manual assistance, build without keys and launch the built executable instead of `pnpm dev`, using either the Keychain fields with `env -u DEEPGRAM_API_KEY -u OPENAI_API_KEY` or the hidden zsh environment overrides above; follow the [FC-021 manual checks](docs/STATUS.md#fc-021--live-stt), [FC-021.1 Keychain checks](docs/STATUS.md#fc-0211--macos-keychain-credential-storage), [FC-030 translation checks](docs/STATUS.md#fc-030--live-english-spanish-translation), [FC-040 manual assistance checks](docs/STATUS.md#fc-040--manual-response-suggestions-and-spanish-idea-to-english), [FC-042 recent-conversation checks](docs/STATUS.md#fc-042--recent-conversation-for-automatic-suggestions) and [FC-043 conversation-memory checks](docs/STATUS.md#fc-043--conversation-memory), and never use confidential audio/content or paste keys into logs or reports.

## Contribute

Bug reports, accessibility feedback and documentation improvements are welcome. Read the [contribution guide](CONTRIBUTING.md) and [code of conduct](CODE_OF_CONDUCT.md). Report vulnerabilities [privately](SECURITY.md).

## License

[GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`). The adapted [Tauri template](https://github.com/tauri-apps/create-tauri-app) and its icon retain their [MIT notice](LICENSE-TAURI-MIT). Dependencies retain their own licenses.
