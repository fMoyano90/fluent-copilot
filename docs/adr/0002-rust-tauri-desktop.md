# ADR 0002 — Rust + Tauri desktop-first

Status: direction approved by maintainer; feasibility pending. Supersedes Go/React web ADR 0001. If existing repo has that ADR, keep as superseded history.

## Context and decision
A desktop copilot needs native audio capture, visible compact windows, simple local installation and efficient continuous processing. Maintainer wants Rust and English learning. Choose Tauri 2 + Rust + React/TS, no local server or Go sidecar. IPC only across shell boundary, native core decoupled where practical. Keep future provider adapters independent. Validate native macOS Intel capture before product investment.

## Alternatives
Go + Wails: simpler Go learning and direct bindings; native audio integration still needs evidence. Electron + TS: mature capture/UI APIs, bundled Chromium overhead; viable fallback if capture blocks Tauri, not selected. Tauri + Go sidecar: adds runtime and distribution complexity. Web-only: simpler for browser capture but limited for system audio. Rust does not guarantee lower end-to-end latency; network and external model processing may dominate.

## Consequences and reversal gate
Rust learning curve, native permissions, OS-specific capture and signing/packaging complexity. Windows next after Mac evidence; no Linux/Apple Silicon claims until tested. If FC-POC-001 fails, report exact blockers, one safe alternative capture path and fallback tradeoffs; human decides whether to revise ADR. No silent framework change. License decision separate.
