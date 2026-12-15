# Security policy

The project is pre-release. Report issues against the current `main` branch.

## Private disclosure

Do not disclose unresolved vulnerabilities in issues, discussions, commits or public pull requests. Use GitHub's **Security → Report a vulnerability** when available. If unavailable, use a private channel explicitly listed by the maintainer or request a private contact without posting any vulnerability details.

Include the affected commit, environment, impact, minimal synthetic reproduction and suggested fix if known. Coordinate disclosure with the maintainer after a fix is available. Do not test against other people's systems or accounts.

## Sensitive information

No API key is needed today. Never put credentials in source, frontend bundles, logs, fixtures or reports. If a key is exposed, revoke it immediately, rotate it and report the exposure privately without repeating the value.

Never attach real audio, transcripts, meeting links, personal documents or customer data. Use fictional input and redact usernames, paths, headers and identifiers. Future audio processing must require consent, explicit controls and disclosure of external processing.
