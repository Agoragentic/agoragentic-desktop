#!/usr/bin/env bash
# Builds Agoragentic Desktop for macOS the way Linger ships its Mac app: Apple Silicon (arm64), a .dmg to install and
# an .app.tar.gz the updater swaps in.
# Run on a Mac, from the project folder:   bash scripts/package-mac.sh            (Apple Silicon, as Linger)
#                                          bash scripts/package-mac.sh arm64 x64  (also an Intel build, CPU only)
# Mirrors scripts/package-win.ps1 + finish-package.ps1: it prepares the bundled runtimes (llama.cpp with Metal, the
# Prime runner and sidecar built from source, the GitHub CLI, the sherpa-onnx speech addon), builds the unpacked
# app from a fixed snapshot, verifies the archive against the source, starts the app once, then makes the dmg and .app.tar.gz.
#
# Signing and notarization use YOUR Apple Developer ID through electron-builder's standard variables. Nothing here
# creates or stores credentials. Without them the app is ad-hoc signed, as Linger's local and fork builds are (it runs
# on the Mac that built it; other Macs need right-click → Open).
#   Signing:       CSC_LINK=<path to your Developer ID Application .p12>  CSC_KEY_PASSWORD=<its password>
#                  (or CSC_NAME="Developer ID Application: Your Name (TEAMID)" for a certificate in your keychain)
#   Notarizing:    APPLE_ID=<your Apple ID email>  APPLE_APP_SPECIFIC_PASSWORD=<app-specific password>  APPLE_TEAM_ID=<TEAMID>
#                  (or APPLE_API_KEY=<AuthKey_XXXX.p8 path>  APPLE_API_KEY_ID=...  APPLE_API_ISSUER=...)
# Options:  SKIP_SMOKE=1 skips the startup test (it needs a GUI session; an Intel build tested on Apple Silicon
#           runs under Rosetta 2).
# See docs/MAC.md.
set -euo pipefail

[ "$(uname -s)" = "Darwin" ] || { echo "Build the macOS app on a Mac (see docs/MAC.md)." >&2; exit 1; }
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
source "$ROOT/scripts/mac-minimum-os.sh"
ARCHES=("${@:-arm64}")
read -r -a ARCHES <<< "${ARCHES[*]}"
for a in "${ARCHES[@]}"; do [[ "$a" == arm64 || "$a" == x64 ]] || { echo "Unknown architecture $a (use arm64 or x64)." >&2; exit 1; }; done

for tool in node npm cargo rustup curl shasum tar ditto codesign xcrun file; do
  command -v "$tool" >/dev/null || { echo "Missing $tool. Install Xcode Command Line Tools (xcode-select --install), Node.js 22+ and Rust (rustup)." >&2; exit 1; }
done
[ -d node_modules/electron-builder ] || { echo "Run npm ci first." >&2; exit 1; }
node scripts/generate-capability-inventory.cjs --check
node scripts/generate-avatar-loops-manifest.cjs --check

# The app icon for macOS 26 and later (Tahoe, Golden Gate) is the Icon Composer project build/agoragentic.icon, which
# electron-builder compiles with Xcode 26's actool into Assets.car. Without it macOS shows the icon shrunk on a light
# tile. electron-builder runs `actool` by name, so put Xcode's copy on PATH. Without Xcode 26, fall back to the .icns.
ICON_ARGS=()
ACTOOL="$(xcrun -f actool 2>/dev/null || true)"
ACTOOL_MAJOR=""
[ -n "$ACTOOL" ] && ACTOOL_MAJOR="$("$ACTOOL" --version 2>/dev/null | grep -A1 short-bundle-version | grep -o '[0-9][0-9]*' | head -n1 || true)"
if [ -n "$ACTOOL_MAJOR" ] && [ "$ACTOOL_MAJOR" -ge 26 ]; then
  export PATH="$(dirname "$ACTOOL"):$PATH"
  echo "Compiling the macOS 26+ app icon with actool $ACTOOL_MAJOR."
else
  echo "Xcode 26 or later isn't selected (actool ${ACTOOL_MAJOR:-missing}): using the .icns icon, which macOS 26 and later show on a light tile. Install Xcode 26+ and run: sudo xcode-select -s /Applications/Xcode.app" >&2
  ICON_ARGS=(--config.mac.icon=build/agoragentic.icns)
fi

VERSION="$(node -p 'require("./package.json").version')"
PRODUCT="$(node -p 'require("./package.json").build.productName')"
CACHE="$ROOT/.build-cache"
VCACHE="$ROOT/.vendor-cache/mac"
export ELECTRON_BUILDER_CACHE="$CACHE/electron-builder" ELECTRON_CACHE="$CACHE/electron" npm_config_cache="$CACHE/npm"
export CARGO_HOME="${CARGO_HOME:-$CACHE/cargo}"
BUILD_ID="$(date +%Y%m%d%H%M%S)-$$"
mkdir -p "$VCACHE" "$CACHE/packages" release

# Pinned downloads (SHA-256 from the publishers' release pages). Same llama.cpp release and starter model as Windows.
LLAMA_TAG=b12818
LLAMA_SHA_arm64=b05fc72e0ed39d343f7e955d3fc67087ea56e161dc0cfb462f5f0163af372234
LLAMA_SHA_x64=fb387c67db69f9b40ff920a54353f235b8c112744a662350a3f129940dfaf85a
GH_VERSION=2.106.0
GH_SHA_arm64=22b2b723dfbc69b6022b1b08604ff51c0db5aa8b6774b4ced1a47b8413a995d6
GH_SHA_x64=f43a04a5ffe0717e2e39d7591cbc50db24c6c38d09d0ea4998be27cd197758e3
QWEN=https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/9217f5db79a29953eb74d5343926648285ec7e67
QWEN_SHA=74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db
SHERPA_VERSION="$(node -p 'require("./node_modules/sherpa-onnx-node/package.json").optionalDependencies["sherpa-onnx-darwin-arm64"]')"

sha() { shasum -a 256 "$1" | cut -d' ' -f1; }
# fetch URL FILE SHA: download once into the cache and refuse anything that doesn't match the pinned digest.
fetch() {
  if [ -f "$2" ] && [ "$(sha "$2")" = "$3" ]; then return; fi
  curl -fL --retry 3 --connect-timeout 25 -o "$2.partial" "$1"
  [ "$(sha "$2.partial")" = "$3" ] || { rm -f "$2.partial"; echo "Could not verify $1" >&2; exit 1; }
  mv "$2.partial" "$2"
}

# electron-builder notarizes the app during its signed directory pass, but its
# prepackaged DMG target does not submit the DMG itself. Submit and staple the
# installer image explicitly so Gatekeeper can validate the artifact users
# download (credentials are read only from the standard environment variables).
notarize_dmg() {
  if [ -n "${APPLE_API_KEY:-}" ] && [ -n "${APPLE_API_KEY_ID:-}" ] && [ -n "${APPLE_API_ISSUER:-}" ]; then
    xcrun notarytool submit "$1" --key "$APPLE_API_KEY" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" --wait
  else
    xcrun notarytool submit "$1" --apple-id "$APPLE_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD" --team-id "$APPLE_TEAM_ID" --wait
  fi
  xcrun stapler staple "$1"
}

# Signing and notarization come only from the environment.
SIGNED=0; NOTARIZE=0
if [ -n "${CSC_LINK:-}" ] || [ -n "${CSC_NAME:-}" ]; then SIGNED=1; fi
if [ "${PUBLISH:-false}" = true ] && [ -n "${CSC_LINK:-}" ] && [ -z "${CSC_NAME:-}" ]; then
  echo "Stable macOS packaging requires CSC_NAME (the exact Developer ID Application identity) so pre-signed native addons use the same team; refusing an ad-hoc child signature." >&2
  exit 1
fi
if [ "$SIGNED" = 1 ] && { { [ -n "${APPLE_ID:-}" ] && [ -n "${APPLE_APP_SPECIFIC_PASSWORD:-}" ] && [ -n "${APPLE_TEAM_ID:-}" ]; } || \
   { [ -n "${APPLE_API_KEY:-}" ] && [ -n "${APPLE_API_KEY_ID:-}" ] && [ -n "${APPLE_API_ISSUER:-}" ]; }; }; then NOTARIZE=1; fi
if [ "$SIGNED" = 1 ]; then echo "Signing with your Developer ID certificate."; else echo "No CSC_LINK or CSC_NAME: ad-hoc signing (no Developer ID, no notarization)."; export CSC_IDENTITY_AUTO_DISCOVERY=false; fi
SHERPA_SIGN_IDENTITY="${CSC_NAME:--}"
# codesign accepts a full common name. electron-builder selects the certificate
# class itself and rejects a qualifier beginning with "Developer ID Application:".
if [[ "${CSC_NAME:-}" == "Developer ID Application: "* ]]; then
  export CSC_NAME="${CSC_NAME#Developer ID Application: }"
fi
if [ "$NOTARIZE" = 1 ]; then echo "Notarizing with your Apple account."; elif [ "$SIGNED" = 1 ]; then echo "No notarization credentials: the app is signed but not notarized."; fi
TEAM_ID="$(node -p 'require("./package.json").agoragentic.updateTeamId || ""')"

for ARCH in "${ARCHES[@]}"; do
  TRIPLE=$([ "$ARCH" = arm64 ] && echo aarch64-apple-darwin || echo x86_64-apple-darwin)
  BUILD="$CACHE/packages/mac-$BUILD_ID-$ARCH"
  STAGE="$BUILD/project"; OUT="$BUILD/output"
  mkdir -p "$STAGE/vendor" "$OUT"
  echo "== $PRODUCT $VERSION for macOS $ARCH"

  # 1. llama.cpp engine. The arm64 build includes Metal; the x64 build runs on the CPU.
  LLAMA_SHA_VAR="LLAMA_SHA_$ARCH"; tarball="$VCACHE/llama-$LLAMA_TAG-macos-$ARCH.tar.gz"
  fetch "https://github.com/ggml-org/llama.cpp/releases/download/$LLAMA_TAG/llama-$LLAMA_TAG-bin-macos-$ARCH.tar.gz" "$tarball" "${!LLAMA_SHA_VAR}"
  unpacked="$BUILD/llama"; mkdir -p "$unpacked"; tar -xzf "$tarball" -C "$unpacked"
  server="$(find "$unpacked" -type f -name llama-server | head -n1)"
  [ -n "$server" ] || { echo "Missing llama-server in the llama.cpp archive." >&2; exit 1; }
  starter="$STAGE/vendor/starter"; mkdir -p "$starter/licenses"
  cp -p "$server" "$starter/"
  # These runtime assets are siblings of llama-server; use a shell glob for BSD portability.
  for asset in "$(dirname "$server")"/*.dylib "$(dirname "$server")"/*.metal "$(dirname "$server")"/*.metallib; do
    [ -f "$asset" ] && cp -pP "$asset" "$starter/"
  done
  find "$unpacked" -type f \( -iname '*license*' -o -iname '*copying*' -o -iname '*notice*' \) -exec sh -c 'cp "$1" "$2/$(echo "${1#$3/}" | tr / _)"' _ {} "$starter/licenses" "$unpacked" \;
  file "$starter/llama-server" | grep -q "$([ "$ARCH" = arm64 ] && echo arm64 || echo x86_64)" || { echo "llama-server is not an $ARCH program." >&2; exit 1; }
  # Starter model and the notices that ship with it (shared with the Windows build).
  fetch "$QWEN/qwen2.5-0.5b-instruct-q4_k_m.gguf" "$VCACHE/starter.gguf" "$QWEN_SHA"
  cp "$VCACHE/starter.gguf" "$starter/starter.gguf"
  curl -fLsS --retry 3 -o "$starter/licenses/llama.cpp-LICENSE.txt" "https://raw.githubusercontent.com/ggml-org/llama.cpp/$LLAMA_TAG/LICENSE"
  curl -fLsS --retry 3 -o "$starter/licenses/Qwen-LICENSE.txt" "$QWEN/LICENSE"
  node scripts/bundle-liquid.cjs --destination "$starter/liquid"
  echo "Verified Liquid Fusion model and projector from the prepared local cache."

  # 2. GitHub CLI for this architecture.
  GH_ARCH=$([ "$ARCH" = arm64 ] && echo arm64 || echo amd64); GH_SHA_VAR="GH_SHA_$ARCH"
  ghzip="$VCACHE/gh_${GH_VERSION}_macOS_$GH_ARCH.zip"
  fetch "https://github.com/cli/cli/releases/download/v$GH_VERSION/gh_${GH_VERSION}_macOS_$GH_ARCH.zip" "$ghzip" "${!GH_SHA_VAR}"
  mkdir -p "$BUILD/gh" "$STAGE/vendor/github-cli"; ditto -x -k "$ghzip" "$BUILD/gh"
  cp "$(find "$BUILD/gh" -type f -path '*/bin/gh' | head -n1)" "$STAGE/vendor/github-cli/gh"
  cp "$(find "$BUILD/gh" -type f -name LICENSE | head -n1)" "$STAGE/vendor/github-cli/LICENSE"
  chmod +x "$STAGE/vendor/github-cli/gh"

  # 3. Prime runner and goal sidecar, built from source for this architecture.
  rustup target add "$TRIPLE" >/dev/null
  CARGO_TARGET_DIR="$CACHE/prime-goal-target" cargo build --locked --release --target "$TRIPLE" --manifest-path prime-sidecar/Cargo.toml
  CARGO_TARGET_DIR="$ROOT/prime-agent-loop/target" cargo build --locked --release --target "$TRIPLE" --manifest-path prime-agent-loop/Cargo.toml
  mkdir -p "$STAGE/vendor/prime" "$STAGE/vendor/prime-agent"
  bash scripts/build-mac-game-load.sh "$ARCH" "$STAGE/vendor/prime"
  cp "$CACHE/prime-goal-target/$TRIPLE/release/agoragentic-prime-sidecar" prime-sidecar/LICENSE "$STAGE/vendor/prime/"
  [ -f vendor/prime/README.md ] && cp vendor/prime/README.md "$STAGE/vendor/prime/"
  cp "$ROOT/prime-agent-loop/target/$TRIPLE/release/agoragentic-pa-runner" "$STAGE/vendor/prime-agent/"
  cp prime-sidecar/LICENSE "$STAGE/vendor/prime-agent/MIT-PRIME-AGENT.txt"

  # 4. The fixed snapshot: sources, tracked vendor files, and node_modules with this architecture's speech addon.
  for d in src ui docs build licenses; do ditto "$d" "$STAGE/$d"; done
  ditto vendor/mermaid "$STAGE/vendor/mermaid"
  cp package.json package-lock.json README.md LICENSE NOTICE THIRD-PARTY-NOTICES.txt "$STAGE/"
  ditto node_modules "$STAGE/node_modules"
  rm -rf "$STAGE"/node_modules/sherpa-onnx-win-* "$STAGE"/node_modules/sherpa-onnx-linux-* "$STAGE"/node_modules/sherpa-onnx-darwin-*
  (cd "$BUILD" && npm pack --silent "sherpa-onnx-darwin-$ARCH@$SHERPA_VERSION" >/dev/null)
  mkdir -p "$STAGE/node_modules/sherpa-onnx-darwin-$ARCH"
  tar -xzf "$BUILD/sherpa-onnx-darwin-$ARCH-$SHERPA_VERSION.tgz" -C "$STAGE/node_modules/sherpa-onnx-darwin-$ARCH" --strip-components 1
  # Electron Builder signs unpacked Mach-O children during the enclosing app
  # pass, which changes their bytes after ASAR recorded its integrity hash.
  # Sign this native addon in the fixed snapshot first, then exclude only this
  # known addon from the enclosing pass. Developer-ID builds can provide
  # CSC_NAME; CI/local ad-hoc builds use '-'.
  # With CSC_LINK, electron-builder's beforePack hook imports the certificate
  # into its temporary keychain and signs these children using that identity.
  # Local/keychain and preview builds are signed here before ASAR is created.
  while IFS= read -r -d '' native; do
    file -b "$native" | grep -q 'Mach-O' || continue
    [ -n "${CSC_LINK:-}" ] && continue
    timestamp=--timestamp
    [ "$SHERPA_SIGN_IDENTITY" = "-" ] && timestamp=--timestamp=none
    codesign --force --sign "$SHERPA_SIGN_IDENTITY" "$timestamp" "$native"
  done < <(find "$STAGE/node_modules/sherpa-onnx-darwin-$ARCH" -type f -print0)
  [ -f "$STAGE/build/agoragentic.icns" ] || node scripts/make-icns.cjs "$STAGE/build/agoragentic.ico" "$STAGE/build/agoragentic.icns"
  [ -f "$STAGE/build/agoragentic.icon/icon.json" ] || { echo "Missing build/agoragentic.icon (node scripts/make-icns.cjs --icon-composer)." >&2; exit 1; }

  # Prepackaged targets bypass Electron Builder's doPack/doSignAfterPack path. Set the
  # final minimum OS before the first (and only) signing pass, so later PlistBuddy edits
  # cannot invalidate a Developer ID signature.
  MIN_OS="$(node -e 'const fs=require("fs"), p=process.argv[1]; console.log(JSON.parse(fs.readFileSync(p)).build.mac.minimumSystemVersion)' "$STAGE/package.json")"
  while IFS= read -r -d '' bin; do
    file -b "$bin" | grep -q 'Mach-O' || continue
    v="$(mac_minimum_os_for_binary "$bin")"
    [ -n "$v" ] || continue
    higher="$(node -e 'const [a,b]=process.argv.slice(1), p=s=>s.split(".").map(Number); const x=p(a), y=p(b); console.log((y[0]||0)>(x[0]||0)||((y[0]||0)===(x[0]||0)&&(y[1]||0)>(x[1]||0))||((y[0]||0)===(x[0]||0)&&(y[1]||0)===(x[1]||0)&&(y[2]||0)>(x[2]||0))?b:a)' "$MIN_OS" "$v")"
    [ "$higher" = "$MIN_OS" ] || { echo "$(basename "$bin") needs macOS $v."; MIN_OS="$higher"; }
  done < <(find "$STAGE" -type f -perm -u+x -print0)
  node -e 'const fs=require("fs"), p=process.argv[1], v=process.argv[2], j=JSON.parse(fs.readFileSync(p)); j.build.mac.minimumSystemVersion=v; fs.writeFileSync(p, JSON.stringify(j,null,2)+"\n")' "$STAGE/package.json" "$MIN_OS"

  # 5. Unpacked app, checked against the snapshot and started once. Electron Builder's
  # prepackaged path does not sign, so the directory target is the signing pass.
  BUILDER="$STAGE/node_modules/electron-builder/cli.js"
  echo "Building from fixed snapshot $STAGE"
  DIR_SIGN_ARGS=(--config.mac.identity=- --config.mac.hardenedRuntime=false)
  [ "$SIGNED" = 1 ] && DIR_SIGN_ARGS=()
  [ "$NOTARIZE" = 1 ] && DIR_SIGN_ARGS+=(--config.mac.notarize=true)
  if [ "$SIGNED" = 1 ]; then
    node "$BUILDER" --projectDir "$STAGE" --mac dir "--$ARCH" --publish never \
      "--config.directories.output=$OUT" --config.npmRebuild=false "${DIR_SIGN_ARGS[@]}" ${ICON_ARGS[@]+"${ICON_ARGS[@]}"}
  else
    CSC_IDENTITY_AUTO_DISCOVERY=false node "$BUILDER" --projectDir "$STAGE" --mac dir "--$ARCH" --publish never \
      "--config.directories.output=$OUT" --config.npmRebuild=false "${DIR_SIGN_ARGS[@]}" ${ICON_ARGS[@]+"${ICON_ARGS[@]}"}
  fi
  APP="$(find "$OUT" -name "$PRODUCT.app" -type d | head -n1)"
  [ -n "$APP" ] || { echo "The unpacked app wasn't built." >&2; exit 1; }
  # The builder owns the signed icon resources. macOS 26 and later use Assets.car through CFBundleIconName.
  if [ -f "$APP/Contents/Resources/Assets.car" ]; then
    [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIconName' "$APP/Contents/Info.plist")" = Icon ] || { echo "The app has no CFBundleIconName for macOS 26+." >&2; exit 1; }
  fi
  # The staged package already carried the computed minimum before signing. Read it back
  # as evidence rather than mutating the signed bundle after the fact.
  PLIST_MIN="$(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' "$APP/Contents/Info.plist")"
  [ "$PLIST_MIN" = "$MIN_OS" ] || { echo "Bundle minimum OS $PLIST_MIN differs from staged minimum $MIN_OS." >&2; exit 1; }
  echo "Runs on macOS $MIN_OS and later; this Mac has macOS $(sw_vers -productVersion)."
  node scripts/verify-package.cjs "$APP/Contents" "$STAGE" --signed | tee "$BUILD/archive-verification.json"
  if [ "${SKIP_SMOKE:-0}" != 1 ]; then
    if [ "$ARCH" = arm64 ] && [ "$(uname -m)" = arm64 ]; then
      node scripts/check-mac-gpu.cjs "$APP/Contents/Resources/prime/agoragentic-game-load"
    fi
    AG_RELIABILITY_SMOKE_DIR="$BUILD/reliability" node scripts/smoke-reliability.cjs "$APP/Contents/MacOS/$PRODUCT" || { echo "The verified app failed chat, cancellation, storage or backup checks." >&2; exit 1; }
    AG_RECOVERY_SMOKE_DIR="$BUILD/recovery" node scripts/smoke-workspace-recovery.cjs "$APP/Contents/MacOS/$PRODUCT" || { echo "The verified app failed isolated history recovery checks." >&2; exit 1; }
    AG_HISTORY_SMOKE_DIR="$BUILD/history" node scripts/smoke-chat-history.cjs "$APP/Contents/MacOS/$PRODUCT" || { echo "The verified app failed earlier-history navigation checks." >&2; exit 1; }
    node scripts/smoke-personal-agent.cjs "$APP/Contents/MacOS/$PRODUCT" || { echo "The verified app failed its startup test." >&2; exit 1; }
    node scripts/smoke-usage-reporting.cjs "$APP/Contents/MacOS/$PRODUCT" || { echo "The verified app failed its usage consent and restart test." >&2; exit 1; }
    node scripts/smoke-local-setup.cjs "$APP/Contents/MacOS/$PRODUCT" || { echo "The verified app failed local model inference and restart checks." >&2; exit 1; }
    if [ -n "${AG_LIQUID_MODEL_DIR:-}" ]; then
      AG_LIQUID_SMOKE_DIR="$BUILD/liquid" node scripts/smoke-liquid-setup.cjs "$APP/Contents/MacOS/$PRODUCT" || { echo "The verified app failed Liquid inference, restart or Qwen fallback checks." >&2; exit 1; }
    fi
    node scripts/smoke-model-discovery.cjs "$APP/Contents/MacOS/$PRODUCT" || { echo "The verified app failed responsive model discovery checks." >&2; exit 1; }
    node scripts/smoke-wallet-installed.cjs "$APP/Contents/MacOS/$PRODUCT" || { echo "The verified app failed wallet onboarding and restart checks." >&2; exit 1; }
    AG_RISK_FORK_SMOKE_DIR="$BUILD/risk-fork" node scripts/smoke-risk-fork-packaged.cjs "$APP/Contents/MacOS/$PRODUCT" || { echo "The verified app failed local Risk Fork enforcement acceptance." >&2; exit 1; }
    AG_GOOGLE_SMOKE_DIR="$BUILD/google-workspace" node scripts/smoke-google-workspace.cjs "$APP/Contents/MacOS/$PRODUCT" || { echo "The verified app failed support IPC or synthetic Google viewer checks." >&2; exit 1; }
    AG_PARITY_SMOKE_DIR="$BUILD/parity" node scripts/smoke-parity.cjs "$APP/Contents/MacOS/$PRODUCT" || { echo "The verified app failed capability, remote workspace or backup provenance checks." >&2; exit 1; }
    AG_ARTWORK_SMOKE_DIR="$BUILD/artwork" node scripts/smoke-agent-artwork.cjs "$APP/Contents/MacOS/$PRODUCT" || { echo "The verified app failed portrait playback checks." >&2; exit 1; }
  fi

  # 6. dmg and .app.tar.gz from the verified app. With your Developer ID electron-builder signs with the hardened
  #    runtime and notarizes when configured; without it, ad-hoc signing with the hardened runtime off (an ad-hoc
  #    signature has no team, so library validation would refuse the bundled dylibs).
  ARTIFACTS="$BUILD/artifacts"; mkdir -p "$ARTIFACTS"
  SIGN_ARGS=(--config.mac.identity=- --config.mac.hardenedRuntime=false)
  [ "$SIGNED" = 1 ] && SIGN_ARGS=(--config.dmg.sign=true)
  [ "$NOTARIZE" = 1 ] && SIGN_ARGS+=(--config.mac.notarize=true)
  node "$BUILDER" --projectDir "$STAGE" --prepackaged "$APP" --mac dmg tar.gz "--$ARCH" --publish never \
    "--config.directories.output=$ARTIFACTS" --config.npmRebuild=false ${SIGN_ARGS[@]+"${SIGN_ARGS[@]}"}

  # 7. Check what will ship: the .app.tar.gz (what the updater installs) holds a verified app with a valid signature;
  #    Developer ID builds match updateTeamId, and notarized builds pass Gatekeeper.
  UPDATE="$ARTIFACTS/Agoragentic-Desktop-$VERSION-macos-$ARCH.app.tar.gz"; DMG="$ARTIFACTS/Agoragentic-Desktop-$VERSION-macos-$ARCH.dmg"
  [ -f "$UPDATE" ] && [ -f "$DMG" ] || { echo "Missing $UPDATE or $DMG." >&2; exit 1; }
  CHECK="$BUILD/update-check"; mkdir -p "$CHECK"; /usr/bin/tar -xzf "$UPDATE" -C "$CHECK"
  [ -d "$CHECK/$PRODUCT.app" ] || { echo "$UPDATE doesn't hold $PRODUCT.app at its top level." >&2; exit 1; }
  codesign --verify --deep --strict --verbose=2 "$CHECK/$PRODUCT.app"
  node scripts/verify-package.cjs "$CHECK/$PRODUCT.app/Contents" "$STAGE" --signed >/dev/null
  # Smoke the actual DMG mount, not only the unpacked app. SKIP_SMOKE is the
  # existing unattended/headless CI opt-out; SKIP_DMG_SMOKE can disable only
  # this additional GUI check while retaining the unpacked smoke.
  if [ "${SKIP_SMOKE:-0}" != 1 ] && [ "${SKIP_DMG_SMOKE:-0}" != 1 ]; then
    bash "$ROOT/scripts/smoke-mac.sh" "$DMG" "$ARCH"
  fi
  if [ "$SIGNED" = 1 ]; then
    signer_team="$(codesign -dv --verbose=4 "$CHECK/$PRODUCT.app" 2>&1 | sed -n 's/^TeamIdentifier=//p')"
    echo "Signed by team $signer_team."
    if [ -n "$TEAM_ID" ] && [ "$signer_team" != "$TEAM_ID" ]; then echo "package.json agoragentic.updateTeamId is $TEAM_ID, but the app is signed by $signer_team." >&2; exit 1; fi
    if [ "$NOTARIZE" = 1 ]; then
      notarize_dmg "$DMG"
      spctl --assess --type open --context context:primary-signature --verbose "$DMG"
      spctl --assess --type execute --verbose "$CHECK/$PRODUCT.app"
      xcrun stapler validate "$CHECK/$PRODUCT.app"
      xcrun stapler validate "$DMG"
    fi
  fi
  cp "$UPDATE" "$DMG" release/
  echo "Built release/$(basename "$DMG") and release/$(basename "$UPDATE")"
done
cp THIRD-PARTY-NOTICES.txt release/
for f in spacegrotesk-OFL.txt inter-OFL.txt jetbrainsmono-OFL.txt; do cp "ui/$f" release/; done
echo "Done. Next: docs/MAC.md → Publishing an update."
