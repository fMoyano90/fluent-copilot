# Maintainer learning track

Learn Rust and spoken English through real product development, not passive agent reports. No invented learning results. Code/docs English; explanations Spanish.

| Milestone | Rust concepts |
|---|---|
| FC-000 | Cargo, crates/modules, structs, Result, ownership, tests, commands |
| FC-POC-001 / FC-010 / FC-011 | Borrowing, callbacks, lifetimes, RAII/Drop, Send/Sync, OS resource lifecycles |
| FC-020 | Bounded channels, threads vs async tasks, backpressure, cancellation |
| FC-021 | Traits at provider boundaries, async IO, serialization, error propagation |
| FC-021.1 | Safe OS bindings, blocking work off runtime threads, OSStatus mapping, secret-free DTOs, test fakes |
| FC-030 | Tokio tasks, provider boundaries with async HTTP, bounded queues, stable identities and stale-result cancellation |
| FC-040 | One active async command with a cancellation token, `tokio::select!` over pending key resolution and provider work, request-id stale guards, input/response bounds, untrusted-input prompts and fake-provider tests without network |
| FC-050 / FC-060 | Domain enums, invariants, testable policy, secret management |
| FC-065 / FC-070 | cfg targets, native dependencies, profiling, packaging |

Each handoff explains 2–3 concepts in Spanish, exact files/functions, why chosen, alternative, common failure, a 10–20 minute optional exercise without AI. Do not implement exercise unless requested. Bootstrap example: add a test for invalid input to a pure function and explain Result vs panic. If no Rust applies, say so. Do not block handoff on exercise.

## English practice
Read English aloud for mic tests, listen to authorized technical audio for system tests, compare transcript and intended words (not a pronunciation score), learn vocabulary from translation, answer aloud before requesting help, compare and repeat suggestions. Coach progressively reduces assistance: full answer, keywords, on-demand, independent. Respect assessment rules. Keep private practice and customer context out of repo.
