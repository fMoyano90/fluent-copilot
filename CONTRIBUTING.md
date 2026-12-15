# Contributing to Fluent Copilot

Please read the [code of conduct](CODE_OF_CONDUCT.md). Documentation, accessibility feedback and reproducible bug reports are useful even without a code change.

## Start with an issue

Search existing issues first. For bugs, include the commit, OS, CPU architecture, minimal steps, expected result and actual behavior. Use synthetic examples and remove private paths and content. Follow [SECURITY.md](SECURITY.md) for vulnerabilities.

For features, describe the user problem, alternatives, privacy impact and a measurable outcome. Check the [roadmap](docs/ROADMAP.md) and agree on scope before starting substantial work.

## Develop and verify

Fork the repository and clone your fork. Follow [local setup](README.md#local-setup-intel-mac) from the root of that clone, starting at `export RUSTUP_HOME`. Use the pinned Node, pnpm and Rust versions.

```sh
git switch main
git pull --ff-only
git switch -c fix/version-message
pnpm check
```

Keep changes focused. Use strict TypeScript, validate IPC data, handle Rust errors explicitly and keep permissions narrow. Write code and documentation in English, keeping the Spanish README aligned. Add regression tests for behavior changes. Explain new dependencies and their licenses.

Run `pnpm check` before submission. It runs lint, Vitest, type checking, the frontend build, rustfmt, Clippy, Rust tests, checks and native compilation. Report failures or unavailable checks. For desktop behavior, follow the manual README check and distinguish device evidence from mocks.

## Submit a pull request

Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/), for example `fix(ipc): reject malformed version responses`. Push your branch to your fork and open a PR against `main`. Link the issue, complete the template, wait for CI and respond to review. Keep unrelated changes separate.

You are responsible for agent-assisted work. Review every diff, verify claims and disclose substantial AI assistance in the PR. Never send private conversations, credentials or unauthorized code to a model. Do not let agents publish or sign on your behalf without review.

By contributing, you confirm you have permission to submit the work under [AGPL-3.0-only](LICENSE). Preserve third-party notices and identify any third-party material.
