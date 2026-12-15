# FC-000 — Minimal desktop bootstrap

Read AGENTS.md and required docs. Inspect git status and existing files first. Do not overwrite existing implementation or migrate automatically. Record `sw_vers`, `uname -m`, `xcode-select -p`, SDK/compiler availability, `rustc -Vv`, `cargo -V`, installed Rust targets, Node/pnpm versions and available Tauri prerequisites. On non-macOS adapt inspection and do not claim Mac validation. Do not install global tools or upgrade OS without approval. If missing prerequisite, stop/report or complete independent scoped docs/checks; no fake success.

## Objective
Smallest executable Tauri 2 + Rust + React/TypeScript app. No capture or AI yet.

## In scope
1. Use official compatible Tauri 2 scaffold (inspect exact supported versions before pinning; no blind latest). One main window, local bundled UI, narrow capabilities, no remote content or unnecessary plugins. Pin compatible toolchains and document requirements. Keep Cargo and frontend lockfiles.
2. Minimal English UI: Fluent Copilot / Ready to start. One typed Rust command returning actual app readiness/version or a simple deterministic result, with pure Rust function unit test and visible frontend result. Handle invocation failures. No fake active listening state.
3. Basic TS strict checks, Vitest test for UI state or command wrapper with explicit mocked IPC. No live claim based on mock. Provide README exact install/run/check/build commands and limitations; .gitignore, no keys. No server, no DB. Add CI config only if straightforward and clearly distinguish local vs remote evidence.
4. Run cargo fmt --check, clippy, test, check/build and frontend lint/typecheck/test/build as configured, plus native compile without launching GUI. Document any skipped checks and target. If packaging requires signing or GUI, defer; report why. Use real executable commands matching selected scripts.
5. Update docs/STATUS.md and report compatibility findings. Human manually runs `pnpm tauri dev` (or exact configured equivalent), observes real command result and clean shutdown; agent must not launch GUI.

## Out of scope
Audio libraries/permissions, system capture, floating windows, streaming, Tokio unless scaffold itself requires it, AI, secrets storage, accounts, DB, packaging/release signing, Docker, web server, license, publication. No commits or pushes; no browser/GUI automation.

## Acceptance
Build and checks reported with exact outputs and exit codes; Rust unit test and UI test; minimal restricted shell; documented manual run, visible command result and clean exit pending human confirmation. Report blockers and next action. No claims of native capture support.

## Learning and stop
Explain Cargo crate/module structure, ownership, Result and command boundary with exact source paths and optional exercise. Spanish handoff per WORKFLOW.md. Stop at FC-000; do not start FC-POC-001.
