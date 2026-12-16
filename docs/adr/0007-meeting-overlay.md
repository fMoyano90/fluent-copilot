# ADR 0007 — Local macOS meeting overlay

Status: proposed for manual acceptance.

Playback update: an empty WebView voice list is not evidence that macOS lacks voices. When local English speech is unavailable in the WebView, the main window can request local synthesis via `/usr/bin/say`. Resolve installed English voices on each request, pass bounded text via stdin, discard process diagnostics and cancel playback on stop, replacement or exit. Tokio's process feature supports cancellation without blocking the runtime. A separate, argument-free command opens the fixed macOS Accessibility settings destination. The user chooses and downloads voices in macOS; no automatic installation or network TTS.

The meeting must remain visible through the window. Use Tauri's transparent macOS window, native traffic lights and an overlay title bar. CSS alone cannot expose the desktop behind an opaque WebView. The private macOS API feature rules out Mac App Store distribution. Adjust the background independently of text surfaces.

Persist only service and source availability, opaque device IDs, language and background opacity in local preferences. Consent is per start and source. Keys remain in Keychain or the environment; status means presence, not a successful network check. Only newly entered values can be revealed.

Device preferences must outlive a process. Keep the 16-hex-character IPC format using the first eight bytes of SHA-256 over an app-specific prefix and the CoreAudio UID. This is a local lookup key, not anonymization or a credential. The UID stays native. Old randomized selections cannot be recovered: prompt for explicit reselection rather than silently using a different source.

Extend ADRs 0003 and 0005: `transcribe` accepts a boolean for compatibility or an explicit language (`en`, `es`). Rust fixes the language before starting the worker. Deepgram receives the selected language; OpenAI translates finals to the opposite language. Combine the two bounded streams by finalization time, matching translations by source, session and segment ID.

Extend ADR 0006: with OpenAI enabled, explicitly adding a final immediately requests an English reply using the complete updated context, replacing any pending assistance request. Typing, removing a selection and incoming speech alone never request suggestions. Playback requires a user click and a local English speech synthesis voice; there is no network fallback. Use headphones because output may be audible to others or captured by the selected audio route. Bookmarks, context and results remain in memory.
