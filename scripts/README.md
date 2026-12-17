# macOS Intel packaging

`package-macos.sh` builds, signs, verifies and packages the local Intel release. It is manual and repeatable; it does not install the app or change permissions.

## Requirements

- Intel Mac (`x86_64`) with macOS 14.6 or later.
- Installed pnpm dependencies and Rust toolchain.
- An existing code-signing certificate in the login Keychain.

## Usage

```sh
FC_SIGNING_SHA1="<40-hex-public-sha1-fingerprint>" ./scripts/package-macos.sh
```

`FC_SIGNING_SHA1` is mandatory and must be the public SHA-1 fingerprint of the signing certificate. The script never falls back to ad hoc signing and does not create keys or change trust, TCC or Keychain state.

The script:

1. Reuses `.rustup-local` as `RUSTUP_HOME` when present.
2. Copies the existing built `Contents/Resources/icon.icns` before rebuilding; if unavailable, it generates one with `sips` and `iconutil`.
3. Runs `pnpm exec tauri build --bundles app` with `bundle.active` and a temporary icon override.
4. Signs explicitly with `/usr/bin/codesign --force --sign "$FC_SIGNING_SHA1" --timestamp=none`.
5. Verifies the exact designated requirement (`identifier "local.fluentcopilot.desktop"` plus `certificate leaf = H"<fingerprint>"`) with `codesign --verify --deep --strict -R=...`, normalizing fingerprint case.
6. If `/Applications/Fluent Copilot.app` exists, rejects it when unsigned or unreadable, accepts the expected requirement, and allows migration only for an ad hoc `cdhash` requirement with `Signature=adhoc` verified.
7. Stages the app and an `/Applications` symlink, creates an HFS+ UDZO DMG, and verifies it with `hdiutil` before replacing `~/Downloads/Fluent-Copilot-0.1.0-intel.dmg`.

The temporary directory is removed on success, failure or interruption. The existing DMG is replaced only after the new image verifies.
