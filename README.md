# Agoragentic Desktop

Agoragentic Desktop is a local agent workspace for Windows and Apple Silicon Macs. Create a room, choose agents and sources, and follow their work in chat. You can review proposed changes, edit them and keep the resulting receipts. Quick setup checks your hardware and lets you choose where to store local models.

## Downloads

[Download Desktop from Agoragentic](https://agoragentic.com/desktop/) or visit [GitHub Releases](https://github.com/Agoragentic/agoragentic-desktop/releases). Check the release notes for platform availability and operating-system signing status. Windows installers let you choose the application drive. On Mac, a published disk image contains the app for installation in Applications.

## Build from source

Install Node.js 22 or later, npm, Rust and the native build tools for your platform. Run `npm ci` from the repository root. The integration tests launch two native Prime executables.

On Windows, prepare them in PowerShell:

```powershell
./scripts/prepare-prime-agent.ps1
./scripts/prepare-prime-goals.ps1
```

On macOS, prepare native host binaries:

```sh
cargo build --locked --release --manifest-path prime-agent-loop/Cargo.toml
cargo build --locked --release --manifest-path prime-sidecar/Cargo.toml
mkdir -p vendor/prime
cp prime-sidecar/target/release/agoragentic-prime-sidecar vendor/prime/
```

Run `npm test`. To package on Windows x64, run `npm run package:win` in PowerShell. On an Apple Silicon Mac, run `bash scripts/package-mac.sh arm64` in Terminal. The packaging scripts prepare the local inference runtime, build the Prime components and test the packaged application. Outputs are in `release/`.

- [macOS requirements and verification](docs/MAC.md)
- [Connect GitHub, Gmail and Notion](docs/CONNECTORS.md)
- [Build, sign and publish updates](docs/RELEASING.md)
- [Third-party software and artwork notices](THIRD-PARTY-NOTICES.txt)

## Updating an existing installation

Open **Settings → About** to check for a release. A compatible installed app downloads the signed update, verifies its checksum and offers to restart after active work finishes. Builds that predate the updater, including the original 0.18.1 Windows distribution, need one manual upgrade to start using that channel.
