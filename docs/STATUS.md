# Project status

- Working name: Fluent Copilot (availability unverified).
- Selected direction: Rust + Tauri 2 + React, desktop-first, open-source intent, local installation/BYOK; Rust and English learning.
- FC-000 (2026-12-15): implemented and accepted by the maintainer. Initial directory contained docs and prompts only; `git status -sb` exited 128 (no Git repository).
- Adapted `create-tauri-app@4.7.5` React TS template. One local window, static Vite assets, restrictive CSP and only `allow-app-version` for `main`. Rust returns Cargo's version; React validates a numeric triplet before showing readiness.
- FC-001: public source setup approved under [AGPL-3.0-only](../LICENSE). No binary release.

## Local build evidence

- `sw_vers`: macOS 26.6.2 (25G83); `uname -m`: x86_64; `sysctl -n machdep.cpu.brand_string`: Intel Core i9-9880H.
- `xcode-select -p`: `/Applications/Xcode.app/Contents/Developer`; Xcode 16.4 (16F6), CLT installed, SDK 15.5, Apple clang 17.0.0 (clang-1700.0.13.5).
- `rustc -Vv`: stable 1.97.1 (8bab26f4f, LLVM 22.1.6); `cargo -V`: 1.97.1 (c980f4866). Host and only installed target: `x86_64-apple-darwin`. Global `cargo fmt --version` and `cargo clippy --version` initially exited 1 (missing components). Installed pinned Rust with both components under `.rustup-local` only; use [README setup](../README.md).
- Node 24.18.0, pnpm 10.33.0, React 19.2.9, TypeScript 5.9.3. `pnpm exec tauri info` (0): Tauri/CLI 2.13.1, API 2.13.0, tauri-build 2.8.1, no plugins. Both Rust packages require Rust 1.92 or newer.
- `pnpm install --frozen-lockfile` (0): lockfile up to date. pnpm skipped the esbuild postinstall; Vite built successfully. First `pnpm check` exited 101 during Clippy (indexed scaffold PNG); switched to the template's RGBA 32x32 PNG.

FC-000 `RUSTUP_HOME="$PWD/.rustup-local" pnpm check` exited 0. Local checks only at bootstrap. Cargo commands run in `src-tauri/`.

| Command | Exit | Relevant output |
|---|---:|---|
| `pnpm lint` | 0 | `Checked 3 files in 51ms. No fixes applied.` |
| `pnpm test` | 0 | `3 passed (3)` (mock IPC: success, malformed payload, rejection) |
| `pnpm typecheck` (inside build) | 0 | `tsc --noEmit`, no diagnostics |
| `pnpm build` | 0 | Vite 7.3.8: `30 modules transformed.`, `built in 1.33s` |
| `cargo fmt --check` | 0 | No diff |
| `cargo clippy --locked --all-targets -- -D warnings` | 0 | `Finished` dev profile in 4.93s |
| `cargo test --locked` | 0 | `test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s` |
| `cargo check --locked` | 0 | `Finished` dev profile in 5.19s |
| `cargo build --locked --features tauri/custom-protocol` | 0 | `Finished` dev profile in 31.79s |

`file src-tauri/target/debug/fluent-copilot`: `Mach-O 64-bit executable x86_64`. `xcrun vtool -show-build` reports minimum 10.13 and SDK 15.5; `otool -L` confirms WebKit linkage. Binary metadata does not establish support for older systems.

**Manual acceptance:** the maintainer confirmed the FC-000 checklist, including one window, live `Ready to start. Version 0.1.0` and clean exit. Automated IPC tests use mocks. Packaging, capture and other platforms remain unverified. FC-POC-001 requires separate approval.

## FC-001 pre-publication evidence

- Initialized `main` in place with no prior Git history or remotes. Added bilingual documentation, community policies, GitHub forms and a macOS CI job. No application source changes.
- Reviewed 41 publication candidates, including project prompts and the template PNG. Gitleaks 8.30.1 reported `no leaks found`. Personal path and credential pattern checks found no matches. Dependency directories, generated files and build outputs are excluded.
- Reviewed license declarations for 377 locked Cargo dependencies and 123 npm packages. No incompatible terms identified for source publication. Five MPL-2.0 crates (`cssparser`, `cssparser-macros`, `dtoa-short`, `option-ext`, `selectors`) remain separate dependencies. Preserve notices and check source obligations before distributing binaries.
- `pnpm install --frozen-lockfile --offline` and `RUSTUP_HOME="$PWD/.rustup-local" pnpm check` exited 0. Three Vitest tests, one Rust test, typecheck, lint, Vite build, rustfmt, Clippy, Cargo check and native build passed.
- Workflow checks: actionlint, zizmor, poutine and pinact verification exited 0. Remote results are tracked in [GitHub Actions](https://github.com/fMoyano90/fluent-copilot/actions/workflows/ci.yml), separately from local evidence.
