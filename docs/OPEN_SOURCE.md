# Open-source and community direction

## Intent
Publish a genuinely open-source locally installed desktop communication copilot for Latin American developers and beyond. Keep the core functionality available to community users; BYOK means users pay their own provider costs, not that inference is free. No application-imposed commercial feature gate in the planned community core. Safety/resource limits are still required.

## License decision — approved in FC-001
Fluent Copilot uses [AGPL-3.0-only](../LICENSE). Commercial use is allowed. Distribution carries copyleft and corresponding source obligations. Under section 13, a modified version supporting remote network interaction must prominently offer those users access to its corresponding source at no charge.

Contributions use the same project license. Retain third-party notices, including [the scaffold MIT notice](../LICENSE-TAURI-MIT) and the separate attribution in the [code of conduct](../CODE_OF_CONDUCT.md). Review new dependency terms and recheck notices and source availability before distributing binaries.

## Commercial option — not current scope
A future managed service may charge for hosting, simplified onboarding, support and provider usage. No paywall, billing, accounts, cloud deployment, or proprietary modules planned now. Native packaging, signing/notarization, Windows signing and release checks require separate review; do not promise cost-free signed distribution. Separate commercial design only if demand is demonstrated. Avoid promises of lifetime free service or unrestricted provider capacity.

## Repository and contribution preparation
Keep both READMEs aligned on status, prerequisites, source builds, privacy and BYOK. Follow [CONTRIBUTING](../CONTRIBUTING.md) and [SECURITY](../SECURITY.md). Audit changes and history for sensitive data before publication. Keep private customer, meeting and personal data out of the repository.

## Build in public
Optional public posts from the maintainer after approval, grounded in actual working demos, lessons and measured results; no agent auto-posting. Do not announce unbuilt features as shipped. A public repository can be approved before a stable release; label development status accurately.

## References
- https://www.gnu.org/licenses/agpl-3.0.html
- https://opensource.org/license/mit
