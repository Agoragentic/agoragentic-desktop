# Agoragentic Desktop on macOS

Desktop's Mac app follows Linger's Mac app (`research/linger/apps/desktop`): an Apple Silicon build, a `.dmg` to install and an `.app.tar.gz` that updates swap in place, the traffic lights over a full-height window, closing to the Dock, a template menu bar icon, the login shell's PATH, and ad-hoc signing when there is no Developer ID. It runs on macOS 13 Ventura or later, up to the newest release, macOS 27 Golden Gate (Electron 45 needs 13; Linger asks for 14 because of its own native runtime). An Intel build is optional (CPU only).

## On the newest macOS (26 Tahoe, 27 Golden Gate)

- **App icon.** macOS 26 and later draw app icons from an Icon Composer project compiled into `Assets.car`; an app with only an `.icns` is shown shrunk on a light tile. Desktop ships `build/agoragentic.icon`, which electron-builder compiles with Xcode 26's `actool`, and keeps its own `.icns` (every size up to 1024 px) for macOS 13 to 15 and the `.dmg`. Building it needs **Xcode 26 or later** selected (`sudo xcode-select -s /Applications/Xcode.app`); without it the script warns and uses the `.icns`.
- **Apple Silicon.** macOS 27 runs only on Apple Silicon, which is Desktop's default build. Apple says Rosetta 2 goes away for most apps after macOS 27, so the optional Intel build won't run on Apple Silicon Macs from macOS 28 on.
- **Opening at login.** macOS 13 and later ask you to approve login items. When you turn on opening at login, Desktop opens System Settings → General → Login Items and tells you if it still needs your OK.
- **Local network.** macOS 15 and later ask before an app reaches devices on your network (a model server on another computer, for example). Desktop says why (`NSLocalNetworkUsageDescription`); its own local models on `127.0.0.1` never ask.
- **Gatekeeper.** Since macOS 15, right-click → Open no longer opens an app that isn't notarized: use System Settings → Privacy & Security → Open Anyway. Notarized builds open normally.
- **Minimum version check.** After building, `package-mac.sh` reads the minimum macOS of every program in the app (Electron, `llama-server`, the Rust tools, `gh`) and raises `LSMinimumSystemVersion` to the highest, so an older Mac gets a clear message instead of a crash. A Mac build has to be made on a Mac: Apple's code signing, notarization and the `.dmg` tools run only there.

You create and keep every key, certificate and password yourself. The build reads them from environment variables you set in your own Terminal window; nothing here creates, stores or uploads them.

## What is different on a Mac

| Area | Windows | macOS |
| --- | --- | --- |
| Local models (llama.cpp `b12818`) | CPU build and Vulkan build | Apple Silicon runs models on the GPU through Metal (unified memory; Desktop budgets about two thirds of RAM, three quarters on 36 GB+ Macs). The optional Intel build runs on the CPU. |
| Workspace data | Beside the installation (`Agoragentic Desktop Data\<user>`) | `~/Library/Application Support/Agoragentic Desktop` |
| Saved keys and tokens | Encrypted with Windows (DPAPI) | Encrypted with the login Keychain (Electron `safeStorage`) |
| Dictation | Windows English recognizer, or a local speech model | A local speech model (Settings → Voice → Speech model). The first use asks for microphone access. |
| OpenSet LLM | Through WSL2 | Not offered |
| Project shell (list and summarize files) | Windows PowerShell | Built-in, same results |
| Updates | Silent NSIS install | As Linger's `app-bundle` mode: the signed `.app.tar.gz` is unpacked with `/usr/bin/tar` beside the app, the bundles are swapped by two renames (the old one comes back if the second fails), and Desktop relaunches. Needs write access to the folder holding the app (an admin account in /Applications, or ~/Applications); otherwise Desktop shows a download link. |
| Window | Standard frame | Linger's inset chrome: traffic lights at 14,13 over the page, `html[data-desktop-chrome="inset"]` with a 38 px inset for the sidebar and a 44 px drag strip; ⌘ shortcuts (⌘K search, ⌘⇧N pocket notes, ⌘Return to save or attach) and a normal app menu |
| Closing the window | Quits, or keeps working in the tray if you chose that | Hides it; Desktop stays in the Dock and menu bar until ⌘Q, as Linger. Clicking the Dock icon brings it back. |
| Menu bar icon | Tray icon | A 16 pt template image (`ui/trayTemplate.png`, @2x) that macOS tints for light and dark menu bars |
| Tools on PATH | Windows PATH | As Linger: the login shell's PATH (`$SHELL -ilc`, so nvm, volta, fnm and Homebrew set up in your profile count), plus Homebrew, `~/.local/bin`, npm, volta, bun, cargo and `~/.claude/local` |
| Start at login | Installed app | Any copy running from an `.app` |

## One-time setup on the Mac

1. Install Xcode 26 or later (from the App Store; needed for the macOS 26+ app icon), Node.js 22 or later, and Rust:

   ```sh
   sudo xcode-select -s /Applications/Xcode.app
   # Node.js: https://nodejs.org or `brew install node`
   # Rust:    https://rustup.rs
   ```

2. Get the project onto the Mac (clone it) and install its packages:

   ```sh
   cd "Agoragentic Desktop"
   npm ci
   ```

3. **For signed builds** (needed to give the app to anyone else): an Apple Developer Program membership and a **Developer ID Application** certificate. Create it in Xcode (Settings → Accounts → Manage Certificates → + → Developer ID Application) or at developer.apple.com, so it lands in your login keychain. Export it as a `.p12` if you prefer to point at a file.

4. **For notarization**: an app-specific password for your Apple ID (appleid.apple.com → Sign-In and Security → App-Specific Passwords) and your Team ID (developer.apple.com → Membership). An App Store Connect API key works too.

5. **For automatic updates on Mac** (optional): put your Team ID in `package.json`, so installed copies only accept updates signed by your team and notarized:

   ```json
   "agoragentic": { "updateFeed": "https://downloads.example.com/desktop", "updatePublisher": "", "updateTeamId": "ABCDE12345" }
   ```

## Build

Without a Developer ID, for trying it on your own Mac (ad-hoc signed, as Linger's local builds):

```sh
bash scripts/package-mac.sh            # Apple Silicon
bash scripts/package-mac.sh arm64 x64  # also an Intel build
```

Signed and notarized. Set your own values in this Terminal window first:

```sh
export CSC_NAME="Developer ID Application: Your Name (ABCDE12345)"   # certificate in your keychain
# or: export CSC_LINK=~/keys/developer-id.p12; export CSC_KEY_PASSWORD='<p12 password>'
export APPLE_ID="you@example.com"
export APPLE_APP_SPECIFIC_PASSWORD="<app-specific password>"
export APPLE_TEAM_ID="ABCDE12345"
bash scripts/package-mac.sh
```

`npm run package:mac` does the same. For each architecture the script:

1. downloads the pinned llama.cpp macOS build, the GitHub CLI and the starter model, and refuses anything whose SHA-256 differs from the pinned value;
2. builds the Prime runner (`prime-agent-loop`) and goal sidecar (`prime-sidecar`) from source for `aarch64-apple-darwin` or `x86_64-apple-darwin` (it runs `rustup target add` for you);
3. puts that architecture's sherpa-onnx speech addon into a fixed snapshot of the project;
4. builds the unpacked app, checks every source file in its archive against the snapshot, and starts it once (`SKIP_SMOKE=1` skips that, for example over SSH; an Intel build started on Apple Silicon needs Rosetta 2);
5. makes the `.dmg` and `.app.tar.gz`, signed with the hardened runtime and `build/entitlements.mac.plist` (the same keys as Linger's) when `CSC_NAME`/`CSC_LINK` is set and notarized and stapled when the Apple variables are set too; without a Developer ID it signs ad-hoc with the hardened runtime off;
6. unpacks the `.app.tar.gz` with `/usr/bin/tar` and checks it again: `codesign --verify --deep --strict`, and with a Developer ID the Team ID against `updateTeamId`, and for notarized builds `spctl` (Gatekeeper) and `stapler validate`.

The results land in `release/`:

```
release/Agoragentic-Desktop-<version>-macos-arm64.dmg          for people to install (drag to Applications)
release/Agoragentic-Desktop-<version>-macos-arm64.app.tar.gz   for automatic updates
(and the same two for macos-x64 if you built for Intel)
```

An ad-hoc signed build only opens on the Mac that built it (on another Mac, only after System Settings → Privacy & Security → Open Anyway). Don't hand it to other people.

## Publishing an update

Updates use one signed list for every platform (see [RELEASING.md](RELEASING.md) for the update key and feed).

1. Build Windows on the PC (`npm run package:win`) and the Mac on the Mac (`bash scripts/package-mac.sh`), with the same `version`.
2. Copy the Mac `.app.tar.gz` file(s) into `release/` on the computer that holds your private update key.
3. Sign the list and upload the files it names:

   ```sh
   node scripts/sign-release.cjs --key <path to your private update key> --notes "What's new"
   ```

   It includes every package of this version it finds in `release/` (Windows installer, Mac `.app.tar.gz`). It checks Authenticode on Windows and the Mac signature on a Mac; the Mac archives were already checked by `package-mac.sh`.

## The app icon

- `build/agoragentic.icon` (macOS 26 and later) is an Icon Composer project made with `node scripts/make-icns.cjs --icon-composer`: one full-bleed 1024 px layer redrawn from the logo's design (orange body, navy square at half its width), which macOS masks to its squircle. You can open and refine it in Apple's Icon Composer app.
- `build/agoragentic.icns` (macOS 13 to 15, and the `.dmg`) is generated from `build/agoragentic.ico` with `node scripts/make-icns.cjs`. The `.ico` is 256 px at most, so the 512 and 1024 px sizes are smooth upscales; for sharper ones give it a 1024 px PNG: `node scripts/make-icns.cjs icon-1024.png build/agoragentic.icns`.

## Checked only on a Mac

The macOS code paths are unit-tested on Windows with the platform injected, and the electron-builder configuration is validated against electron-builder's schema. These need a real Mac to confirm:

- On macOS 27 Golden Gate (and 26 Tahoe): `actool` compiles `build/agoragentic.icon` (its `icon.json` follows a project known to build, but no Icon Composer app checked it here), the Dock and Finder show the icon without a tile, and the window, Dock and menu bar behave as described.
- The minimum-version check reads every bundled program, and a Mac on macOS 13 opens the app.
- Approving the login item in System Settings, and the local network prompt for a model server on another computer.
- `package-mac.sh` end to end: the llama.cpp archive layout (it finds `llama-server` and its dylibs wherever they are), `--prepackaged` dmg and tar.gz creation, ad-hoc signing, signing every bundled binary, notarization and stapling.
- The app starts, finds the bundled `llama-server`, and a model loads on Metal (Apple Silicon) or the CPU (Intel); the memory budget suits real Macs.
- sherpa-onnx loads from `app.asar.unpacked` under the hardened runtime, and the microphone permission prompt appears.
- The hidden title bar: traffic lights clear of the sidebar, window dragging from the top strip, the app menu and ⌘ shortcuts.
- Keychain-backed `safeStorage` (Desktop asks for Keychain access the first time on some setups).
- The in-place update: `tar` unpacking beside the app, the Team ID and Gatekeeper checks, swapping the bundle while running and relaunching.
- Closing to the Dock, the template menu bar icon, and the login-shell PATH probe with your shell profile.
- Open at login and the menu bar icon size.
- The bundled `gh`, Prime runner and sidecar run when launched from the app (PATH from Finder is extended with Homebrew and user tool folders).
