# ADR 0007 — Local macOS meeting overlay

Status: proposed for manual acceptance.

The meeting must remain visible through the window. Use Tauri's transparent macOS window, native traffic lights and an overlay title bar. CSS alone cannot expose the desktop behind an opaque WebView. The private macOS API feature rules out Mac App Store distribution. Adjust the background independently of text surfaces.

Persist only service and source availability, opaque device IDs, language and background opacity in local preferences. Consent is per start and source. Keys remain in Keychain or the environment; status means presence, not a successful network check. Only newly entered values can be revealed.

Extend ADRs 0003 and 0005: `transcribe` accepts a boolean for compatibility or an explicit language (`en`, `es`). Rust fixes the language before starting the worker. Deepgram receives the selected language; OpenAI translates finals to the opposite language. Combine the two bounded streams by finalization time, matching translations by source, session and segment ID.

Extend ADR 0006: with OpenAI enabled, explicitly adding a final immediately requests an English reply using the complete updated context, replacing any pending assistance request. Typing, removing a selection and incoming speech alone never request suggestions. Playback requires a user click and a local English speech synthesis voice; there is no network fallback. Use headphones because output may be audible to others or captured by the selected audio route. Bookmarks, context and results remain in memory.
