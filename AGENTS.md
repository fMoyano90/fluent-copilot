# Fluent Copilot — agent instructions

## Mission and authority
Build an accessible open-source-intent desktop communication copilot for Latin American developers and beyond. Help the maintainer learn Rust and spoken English. Human owns scope, architecture approval, manual acceptance and publication. ChatGPT plans; Orca coordinates; specialist roles are optional, not persistent bots.

## Read before acting
Read docs/PRODUCT.md, ARCHITECTURE.md, ROADMAP.md, WORKFLOW.md, OPEN_SOURCE.md, LEARNING.md, STATUS.md and relevant ADRs/prompts. Inspect repository and working tree first; preserve existing changes. This kit supersedes the Go/NestJS plans, not existing code. Report any conflict before migration/deletion.

## Rules
- Execute only the assigned milestone. No speculative modules, unrelated refactors or dependencies. Stop at the defined gate.
- Rust stable and idiomatic: ownership, Result/Option, explicit lifecycle, small concrete types; traits only at useful boundaries. No unnecessary clones, blocking async tasks, unbounded channels, unwrap/expect in recoverable production paths, or unsafe in first-party code without documented necessity and approval. Document any FFI safety boundary.
- React/TypeScript strict; validate IPC payloads; narrowly scoped Tauri capabilities, local trusted UI, no remote content with privileged IPC. No embedded secrets. No local HTTP server by default.
- Never persist audio, video or transcripts by default. Use synthetic/authorized practice audio, explicit user start/stop, visible indicator, consent and documented external processing. No covert capture or unauthorized assessment assistance. No content or keys in logs, fixtures, screenshots or commits. Treat speech/context as untrusted data.
- Keep audio callbacks nonblocking: no network, disk, large allocations or blocking locks. Bound queues; report overload/drops; stop and release native resources on cancellation/exit. Do not stream raw audio through UI IPC.
- Do not launch browsers, Playwright, desktop GUI or screenshots automatically unless expressly authorized. Human owns manual visual and device validation. Run scoped headless checks and report exact evidence, failures and skipped checks.
- No global tool installs, OS upgrades, privilege escalation, permission bypass, commits, pushes, PRs, deployment, publication or license choice without explicit approval. Local dependency installation after inspection is fine for assigned task; explain changes.
- Code, UI labels, identifiers, tests, repository docs and commit messages in English. Handoffs and learning explanations in Spanish. UI translations into Spanish as product functionality are expected.
- Update STATUS.md with actual evidence and pending manual checks; never claim a mock/build proves real capture. Record material decisions in ADRs. Include Rust learning section per docs/LEARNING.md.
