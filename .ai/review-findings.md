# Confirmed review findings

2026-12-16 | MVP | Process-random device key persisted across launches | src-tauri/src/audio.rs
2026-12-16 | MVP | Conversation reset missed queued and in-flight audio | src-tauri/src/transcription.rs
2026-12-16 | MVP | Character-prefix matching retained a contradicted translation | src-tauri/src/translation.rs
2026-12-16 | MVP | Native opt-in validation allowed live microphone drafts | src-tauri/src/audio.rs
2026-12-16 | MVP | Device reset overwrote language and profile preferences | src/Settings.tsx
2026-12-16 | PR #7 | Native stop could arrive before playback registration and be lost | src-tauri/src/speech.rs
2026-12-16 | FC-041 | A microphone restart could expose an old system question as new when using the mixed conversation feed; fixed by tracking system finals only | src/LiveSession.tsx
2026-12-16 | FC-041 | Listening-to-listening system session changes could retain automatic consent; fixed by binding opt-in to the transcription session | src/LiveSession.tsx
2026-12-16 | FC-042 | A microphone reconnect within the same capture session retained permission to include microphone turns in automatic replies | src/LiveSession.tsx
2026-12-16 | PR #10 | A pre-opt-in system turn stopped the mixed history scan and dropped eligible microphone turns with earlier timestamps; filter each source independently | src/session.ts
2026-12-16 | Performance | During silence, sent audio advanced without a new transcript sequence; merge only forward duration changes for the same session and sequence | src/audio.ts
2026-12-16 | FC-043 | A system reconnect and new question in one snapshot could attach pre-consent history after the memory checkbox cleared | src/LiveSession.tsx
2026-12-16 | FC-043 | A new automatic question retained the previous answer during debounce and potentially after cancellation | src/LiveSession.tsx
2026-12-17 | FC-043 | One microphone copy of two consecutive system finals could appear as user speech in the feed and conversation memory | src/session.ts
2026-12-17 | PR #12 | A long second system segment put the first final outside the echo window even when both sources finished together | src/session.ts
2026-12-17 | PR #12 | Counting only turns before the selected question froze the memory counter after new finals and resets | src/LiveSession.tsx
2026-12-17 | FC-044 | A hidden idea draft blocked automatic questions from appearing in the empty reply field | src/LiveSession.tsx
2026-12-17 | PR #15 | Dropping the changed-input guard on rx.mark_changed() caused an infinite preview retry loop after transient errors or 3 s timeouts on an unchanged partial | src-tauri/src/translation.rs
2026-12-19 | PR #16 | Coach boundedHistory capped only turn count (20) without the 8,000-char backend budget; coachOwnsMic stayed true after a failed mic start without showing micInfo.error; Coach mic finals leaked into hidden LiveSession; scenario buttons stayed enabled mid-session | src/coach.ts, src/CoachPanel.tsx, src/LiveSession.tsx
2026-12-21 | PR #17 | canRequestHint stayed enabled during active voice recording locking out Detener y enviar; switching independent to on_demand on a hintless turn rendered a blank HintPanel; warm_voice_cache raced with resolve_voice without timeout or deduplication; over-limit spoken attempt had no recovery action | src/CoachPanel.tsx, src-tauri/src/speech.rs
