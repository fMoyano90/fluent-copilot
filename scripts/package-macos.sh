#!/bin/bash
# Build, sign, verify and package the local Intel macOS release.
# FC_SIGNING_SHA1 must be the public SHA-1 fingerprint of an existing signing
# certificate. Ad hoc signing is intentionally not supported.
set -euo pipefail
IFS=$'\n\t'

readonly SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
readonly APP_NAME="Fluent Copilot"
readonly BUNDLE_ID="local.fluentcopilot.desktop"
readonly DMG_NAME="Fluent-Copilot-0.1.0-intel.dmg"
readonly APP_PATH="$ROOT_DIR/src-tauri/target/release/bundle/macos/$APP_NAME.app"
readonly BUILT_ICON="$APP_PATH/Contents/Resources/icon.icns"
readonly SOURCE_ICON="$ROOT_DIR/src-tauri/icons/icon.png"
readonly INSTALLED_APP="/Applications/$APP_NAME.app"
readonly CODESIGN="/usr/bin/codesign"
readonly HDIUTIL="/usr/bin/hdiutil"

info() { printf '==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

cleanup() {
  local status=$?
  trap - EXIT
  if [ -n "${WORK_DIR:-}" ] && [ -d "$WORK_DIR" ] && [ -O "$WORK_DIR" ]; then
    rm -rf -- "$WORK_DIR"
  fi
  exit "$status"
}

[ "$(uname -s)" = "Darwin" ] || die "macOS is required"
[ "$(uname -m)" = "x86_64" ] || die "an Intel x86_64 Mac is required (found $(uname -m))"

if [ -z "${FC_SIGNING_SHA1:-}" ]; then
  die "FC_SIGNING_SHA1 is required: set it to the public 40-hex SHA-1 fingerprint of the signing certificate; ad hoc signing is not supported"
fi
case "$FC_SIGNING_SHA1" in
  *[!0-9A-Fa-f]*) die "FC_SIGNING_SHA1 must contain only hexadecimal characters" ;;
esac
[ "${#FC_SIGNING_SHA1}" -eq 40 ] || die "FC_SIGNING_SHA1 must be exactly 40 hexadecimal characters"
FC_SIGNING_SHA1="$(printf '%s' "$FC_SIGNING_SHA1" | tr '[:lower:]' '[:upper:]')"
readonly EXPECTED_DR="identifier \"$BUNDLE_ID\" and certificate leaf = H\"$FC_SIGNING_SHA1\""

if [ -d "$ROOT_DIR/.rustup-local" ]; then
  export RUSTUP_HOME="$ROOT_DIR/.rustup-local"
fi

command -v pnpm >/dev/null 2>&1 || die "pnpm is not available on PATH"
for tool in ditto iconutil sips; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is required"
done

check_installed_requirement() {
  local app="$1" dr_output dr_line details
  [ -e "$app" ] || return 0

  info "Checking installed app requirement: $app"
  if ! dr_output="$("$CODESIGN" -d -r- "$app" 2>&1)"; then
    die "installed app is unsigned or unreadable: $app; migrate or remove it manually before installing this build"
  fi
  dr_line="$(printf '%s\n' "$dr_output" | sed -n 's/^#*[[:space:]]*designated => //p')"
  [ -n "$dr_line" ] || die "could not read the designated requirement of installed app: $app"

  if [ "$(printf '%s' "$dr_line" | tr '[:lower:]' '[:upper:]')" = \
       "$(printf '%s' "$EXPECTED_DR" | tr '[:lower:]' '[:upper:]')" ]; then
    info "Installed app already uses the expected designated requirement."
    return 0
  fi

  if ! grep -Eq '^cdhash H"[0-9A-Fa-f]{40}"$' <<< "$dr_line"; then
    printf 'installed requirement: %s\n' "$dr_line" >&2
    die "installed app has a different designated requirement; migrate or remove it manually before installing this build"
  fi
  if ! details="$("$CODESIGN" -dvv "$app" 2>&1)"; then
    die "installed app signature is unreadable: $app"
  fi
  if ! grep -Fqx 'Signature=adhoc' <<< "$details"; then
    die "installed app has a cdhash requirement but is not ad hoc signed; remove it manually before installing this build"
  fi
  printf 'warning: installed app uses a verified ad hoc cdhash requirement; the first signed install will migrate it and macOS may ask for permissions again.\n' >&2
}

check_installed_requirement "$INSTALLED_APP"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/fluent-copilot-package.XXXXXX")" \
  || die "could not create a temporary directory"
readonly WORK_DIR
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

ICON_OVERRIDE="$WORK_DIR/icon.icns"

if [ -s "$BUILT_ICON" ]; then
  info "Reusing the existing built icon.icns"
  cp "$BUILT_ICON" "$ICON_OVERRIDE"
else
  info "No built icon.icns found; generating one from src-tauri/icons/icon.png"
  [ -s "$SOURCE_ICON" ] || die "cannot find a usable icon: neither $BUILT_ICON nor $SOURCE_ICON is available"
  ICONSET="$WORK_DIR/icon.iconset"
  mkdir -p "$ICONSET"
  make_icon() { sips -z "$1" "$1" "$SOURCE_ICON" --out "$ICONSET/$2.png" >/dev/null; }
  make_icon 16 icon_16x16
  make_icon 32 icon_16x16@2x
  make_icon 32 icon_32x32
  make_icon 64 icon_32x32@2x
  make_icon 128 icon_128x128
  make_icon 256 icon_128x128@2x
  make_icon 256 icon_256x256
  make_icon 512 icon_256x256@2x
  make_icon 512 icon_512x512
  make_icon 1024 icon_512x512@2x
  iconutil -c icns "$ICONSET" -o "$ICON_OVERRIDE" || die "iconutil could not create icon.icns"
fi
[ -s "$ICON_OVERRIDE" ] || die "the temporary icon.icns is empty"

CONFIG_FILE="$WORK_DIR/tauri.release.conf.json"
cat > "$CONFIG_FILE" <<EOF
{
  "bundle": {
    "active": true,
    "icon": ["$ICON_OVERRIDE"]
  }
}
EOF

info "Building the app bundle"
(cd "$ROOT_DIR" && pnpm exec tauri build --bundles app --config "$CONFIG_FILE")
[ -d "$APP_PATH" ] || die "build did not produce $APP_PATH"

info "Signing with certificate $FC_SIGNING_SHA1"
"$CODESIGN" --force --sign "$FC_SIGNING_SHA1" --timestamp=none "$APP_PATH"

info "Verifying signature and designated requirement"
LEAF_REQ="$EXPECTED_DR"
"$CODESIGN" --verify --deep --strict -R="$LEAF_REQ" "$APP_PATH"

DR_OUTPUT="$("$CODESIGN" -d -r- "$APP_PATH" 2>&1)" || die "could not read the designated requirement"
DR_LINE="$(printf '%s\n' "$DR_OUTPUT" | sed -n 's/^#*[[:space:]]*designated => //p')"
[ -n "$DR_LINE" ] || die "could not read the designated requirement"
if [ "$(printf '%s' "$DR_LINE" | tr '[:lower:]' '[:upper:]')" != \
     "$(printf '%s' "$EXPECTED_DR" | tr '[:lower:]' '[:upper:]')" ]; then
  printf 'unexpected designated requirement: %s\n' "$DR_LINE" >&2
  die "designated requirement does not exactly match: $EXPECTED_DR"
fi

STAGE_DIR="$WORK_DIR/dmg"
mkdir -p "$STAGE_DIR"
ditto "$APP_PATH" "$STAGE_DIR/$APP_NAME.app"
ln -s /Applications "$STAGE_DIR/Applications"

DMG_OUT="$WORK_DIR/$DMG_NAME"
info "Creating $DMG_NAME"
"$HDIUTIL" create -volname "$APP_NAME" -srcfolder "$STAGE_DIR" -ov -format UDZO -fs HFS+ "$DMG_OUT"

info "Verifying the DMG before replacing the existing one"
"$HDIUTIL" verify "$DMG_OUT"

DOWNLOADS="$HOME/Downloads"
[ -d "$DOWNLOADS" ] || die "Downloads directory not found: $DOWNLOADS"
DESTINATION="$DOWNLOADS/$DMG_NAME"
info "Replacing $DESTINATION"
mv -f "$DMG_OUT" "$DESTINATION"

info "Done: $DESTINATION"
