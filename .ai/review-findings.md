# Confirmed review findings

2026-12-16 | MVP | Process-random device key persisted across launches | src-tauri/src/audio.rs
2026-12-16 | MVP | Conversation reset missed queued and in-flight audio | src-tauri/src/transcription.rs
2026-12-16 | MVP | Character-prefix matching retained a contradicted translation | src-tauri/src/translation.rs
2026-12-16 | MVP | Native opt-in validation allowed live microphone drafts | src-tauri/src/audio.rs
2026-12-16 | MVP | Device reset overwrote language and profile preferences | src/Settings.tsx
2026-12-16 | PR #7 | Native stop could arrive before playback registration and be lost | src-tauri/src/speech.rs
