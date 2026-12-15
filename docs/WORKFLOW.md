# Development workflow

## Responsibilities
Human: product owner, CTO, learner, final scope and manual acceptance. ChatGPT: requirements, architecture, prompts and handoff analysis. Orca: implementation coordinator. Specialists (frontend, Rust, audio/AI, reviewer) only when the task needs them; independent scopes only, with explicit file ownership. Do not create a permanent agent army.

## Cycle
1. Human + ChatGPT define a single task, context, explicit in/out scope, criteria and evidence.
2. Orca reads AGENTS.md, status and relevant code, checks working tree and prerequisites. Execute the requested task directly unless a real blocker requires input. Preserve unrelated changes.
3. Implement smallest working increment; do not build future layers. Review actual diff against task, security, error paths, tests and scope. Fix only in-scope issues.
4. Run scoped checks: cargo fmt --check, cargo clippy, cargo test, cargo check/build; targeted concurrency/lifecycle tests; frontend lint, typecheck, test and build. Report exact command, exit status, relevant evidence and skipped checks. No browser automation, desktop GUI launch or visual review without permission. Human runs actual device capture and permission tests; report unverified gates.
5. Handoff in Spanish, including Rust learning section. Human runs manual steps and shares findings; ChatGPT prepares corrections or the next task. Do not proceed automatically.
6. Update status and approved ADRs. Commits/PRs/pushes/releases only when explicitly authorized; conventional English commits. Never publish secrets or private context.

## Task template
```
Task ID / milestone:
Objective:
Context / relevant files:
In scope:
Out of scope:
Acceptance criteria:
Automated checks:
Manual validation (human):
Learning focus:
Deliverable / stop condition:
```

## Handoff template (Spanish)
```
Task ID and status: implemented | blocked | needs manual validation
Summary and changed files:
Decisions and alternatives:
Automated checks: command, exit code, relevant output
Live integration: tested live / mocked / not run
Limitations / deviations / blockers:
Manual steps and expected results:
Rust learning: concepts, exact files/functions to read, small exercise (or N/A)
Next proposed task (not started):
```

## Documentation discipline
AGENTS.md and product brief are durable context, not logs. STATUS.md contains active task, evidence, blockers and next action. ADRs capture material approved decisions, not every implementation detail. Task prompts and screenshots are transient unless capturing reusable requirements. Keep private context out of repository docs. Avoid duplicate reports.

## Definition of done
All scoped criteria implemented, no unrelated changes, checks pass or blockers documented, live vs mock evidence distinct, manual acceptance recorded only after human confirmation, status updated. For public contributions use the same quality and security gates; never merge solely on an agent's claim.
