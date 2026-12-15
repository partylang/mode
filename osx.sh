#!/bin/bash
# Build the Mode installer for macOS.
# Usage:
#   ./osx.sh          - build and sign dist/mode-<version>.pkg (nothing is uploaded)
#   ./osx.sh notarize - the same, then have Apple notarize it and staple the ticket
#
# The package installs /Applications/Mode.app. The app carries its own copy of
# Party (taken from the `party` checkout next to this repository), so nothing
# else has to be installed first. To run programs it needs python3 (3.12 or
# newer) and cc on the machine; Apple's command line tools provide cc.

set -e

MODE="${1:-build}"
case "$MODE" in build|notarize) ;; *) echo "osx.sh: unknown mode '$MODE' (build | notarize)" >&2; exit 2 ;; esac

export NOTARY_TOOL_KEYCHAIN_PROFILE="${NOTARY_TOOL_KEYCHAIN_PROFILE:-ciign}"
APP_IDENTITY="${APP_IDENTITY:-Developer ID Application: CIIGN LLC (VB3DPD2466)}"
INSTALLER_IDENTITY="${INSTALLER_IDENTITY:-Developer ID Installer: CIIGN LLC (VB3DPD2466)}"
APP_NAME="Mode"
BUNDLE_ID="org.partylang.mode"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"
VERSION=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' app/src-tauri/tauri.conf.json | head -1)
if [ -z "$VERSION" ]; then
    echo "error: could not read the version from app/src-tauri/tauri.conf.json" >&2
    exit 1
fi
if [ "$(uname -m)" != arm64 ]; then
    echo "error: Mode is built on, and for, Apple silicon" >&2
    exit 1
fi
if [ ! -f ../party/party/__init__.py ]; then
    echo "error: there is no Party checkout at ../party, and the app must carry Party" >&2
    exit 1
fi

t0=$(date +%s)
step() { echo; echo "[osx.sh +$(( $(date +%s) - t0 ))s] $*"; echo "========================================="; }

step "Building $APP_NAME v$VERSION"
mkdir -p dist
PKG_PATH="$SCRIPT_DIR/dist/mode-$VERSION.pkg"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
stage="$work/stage"; resources="$work/resources"; parts="$work/parts"
mkdir -p "$stage/Applications" "$resources" "$parts"

step "Building the app (release)..."
( cd app
  [ -d node_modules ] || npm ci
  # Tauri is not given an identity: the app is signed below, in one place.
  env -u APPLE_SIGNING_IDENTITY -u APPLE_CERTIFICATE npm run tauri build -- --bundles app )
APP="$SCRIPT_DIR/app/src-tauri/target/release/bundle/macos/$APP_NAME.app"
[ -d "$APP" ] || { echo "the build did not leave $APP" >&2; exit 1; }

step "Staging the app..."
ditto "$APP" "$stage/Applications/$APP_NAME.app"
STAGED="$stage/Applications/$APP_NAME.app"
find "$STAGED" -name "__pycache__" -type d -prune -exec rm -rf {} +
find "$STAGED" -name ".DS_Store" -delete
xattr -cr "$STAGED"

# The app must carry what it runs: its engine, and Party with its runtime and
# library modules. An app without them is a broken release.
for f in MacOS/mode Resources/python/mode_probe.py Resources/python/disco_kernel.py Resources/party/party/cli.py Resources/party/party/boost.py Resources/party/party/arrays.py Resources/party/party/methods.py Resources/party/party/boostsite/sitecustomize.py Resources/party/party/rt.py Resources/party/party/accel.py Resources/party/party/lib/math.py Resources/party/LICENSE; do
    [ -f "$STAGED/Contents/$f" ] || { echo "the app is missing Contents/$f" >&2; exit 1; }
done
if ! diff -rq -x "__pycache__" -x ".DS_Store" ../party/party "$STAGED/Contents/Resources/party/party" >/dev/null; then
    echo "the Party inside the app is not the Party in ../party" >&2
    diff -rq -x "__pycache__" -x ".DS_Store" ../party/party "$STAGED/Contents/Resources/party/party" | head -5 >&2
    exit 1
fi
if [ "$(lipo -archs "$STAGED/Contents/MacOS/mode")" != arm64 ]; then
    echo "the app's binary is not arm64" >&2
    exit 1
fi

step "Signing the app..."
# Hardened runtime and a secure timestamp: Apple's notary service asks for both.
codesign --force --options runtime --timestamp --sign "$APP_IDENTITY" "$STAGED"
codesign --verify --strict --verbose=2 "$STAGED"

step "Building the component package..."
# Not relocatable: the app goes to /Applications, never onto another copy of
# Mode that happens to be on the disk (a build folder, for one).
pkgbuild --analyze --root "$stage" "$work/components.plist" >/dev/null
/usr/libexec/PlistBuddy -c "Set :0:BundleIsRelocatable false" "$work/components.plist"
COPYFILE_DISABLE=1 pkgbuild --root "$stage" \
    --component-plist "$work/components.plist" \
    --identifier "$BUNDLE_ID" \
    --version "$VERSION" \
    --install-location "/" \
    --ownership recommended \
    "$parts/mode.pkg"

step "Building the installer..."
cp LICENSE "$resources/LICENSE.txt"
cat > "$resources/welcome.html" <<WELCOME
<html><body style="font-family: -apple-system, Helvetica, sans-serif; font-size: 13px; line-height: 1.5">
<h2>Mode $VERSION</h2>
<p>Mode is the editor for Party, the compiler that turns Python into native ARM64 code. It shows what became machine code, races your program against CPython, and has notebooks where the loops are compiled.</p>
<p>This installs <code>Mode.app</code> in <code>/Applications</code>. Party comes inside it.</p>
<p>To run programs, Mode needs <code>python3</code> (3.12 or newer) and <code>cc</code>. Apple's command line tools provide <code>cc</code>: <code>xcode-select --install</code>.</p>
</body></html>
WELCOME
cat > "$resources/conclusion.html" <<CONCLUSION
<html><body style="font-family: -apple-system, Helvetica, sans-serif; font-size: 13px; line-height: 1.5">
<h2>Mode is installed</h2>
<p>Open <b>Mode</b> from Applications. The first launch offers a five-minute tour on a small example project.</p>
<p>Documentation: <a href="https://github.com/partylang/mode">github.com/partylang/mode</a></p>
<p>To remove it later, move Mode to the Trash.</p>
</body></html>
CONCLUSION
cat > "$work/distribution.xml" <<DIST
<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
    <title>$APP_NAME</title>
    <organization>org.partylang</organization>
    <domains enable_localSystem="true"/>
    <options customize="never" require-scripts="false" hostArchitectures="arm64"/>
    <welcome file="welcome.html" mime-type="text/html"/>
    <license file="LICENSE.txt"/>
    <conclusion file="conclusion.html" mime-type="text/html"/>
    <choices-outline>
        <line choice="default">
            <line choice="$BUNDLE_ID"/>
        </line>
    </choices-outline>
    <choice id="default"/>
    <choice id="$BUNDLE_ID" visible="false">
        <pkg-ref id="$BUNDLE_ID"/>
    </choice>
    <pkg-ref id="$BUNDLE_ID" version="$VERSION" onConclusion="none">mode.pkg</pkg-ref>
</installer-gui-script>
DIST

rm -f "$PKG_PATH"
productbuild --distribution "$work/distribution.xml" \
    --resources "$resources" \
    --package-path "$parts" \
    --sign "$INSTALLER_IDENTITY" \
    --timestamp \
    "$PKG_PATH"

step "Verifying the signature..."
pkgutil --check-signature "$PKG_PATH"
echo "PKG created at: $PKG_PATH"

if [ "$MODE" = notarize ]; then
    step "Notarizing the installer..."
    echo "Uploading to Apple - this may take several minutes..."
    xcrun notarytool submit "$PKG_PATH" \
        --keychain-profile "$NOTARY_TOOL_KEYCHAIN_PROFILE" \
        --wait
    xcrun stapler staple "$PKG_PATH"

    step "Verifying notarization..."
    spctl --assess -vv --type install "$PKG_PATH"
    echo; echo "[osx.sh +$(( $(date +%s) - t0 ))s] Build and notarization complete!"
else
    echo; echo "[osx.sh +$(( $(date +%s) - t0 ))s] Build complete (signed, not notarized)"
    echo "For a notarized installer: ./osx.sh notarize"
fi
echo "PKG: $PKG_PATH"
