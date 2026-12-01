# Agoragentic Desktop

<p align="center">
  <a href="https://agoragentic.com/desktop/">
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset="assets/readme/agent-room.png">
      <img src="assets/readme/agent-room.gif" width="1000" alt="Six Agoragentic animal agents. The bison, macaw and tiger take turns following the pointer.">
    </picture>
  </a>
</p>

Give a room a goal, choose the agents and sources it can use, and follow its work in one chat. You can edit proposed changes, approve an action and reopen its receipt after a restart. Run a model locally or connect an inference provider you already use.

**[Download Desktop](https://agoragentic.com/desktop/)** · [GitHub releases](https://github.com/Agoragentic/agoragentic-desktop/releases) · [Build from source](#build-from-source)

## Get started

| Platform | Install the preview |
| --- | --- |
| Windows 10 or newer, x64 | Open the Setup executable and choose the installation drive. The unsigned preview may trigger SmartScreen. |
| Apple Silicon, macOS 13.3 or newer | Open the DMG and drag Agoragentic Desktop into Applications. This preview is unnotarized and Gatekeeper may prevent it from opening. |

Quick setup checks your GPU and available memory before recommending a local model. You can pick a separate drive for model storage. To work with external sources, connect the account and select the repositories, mail or pages you want agents to use. [Connector setup](docs/CONNECTORS.md) · [Mac installation](docs/MAC.md)

### Choose your model

Open **Use existing Codex, Claude or an API** in setup to choose a chat provider. Codex CLI and Claude Code use the sign-in from their local installations. A custom provider takes a model name and a compatible completion endpoint.

<img src="assets/readme/inference-providers.png" width="900" alt="The setup screen with Codex CLI selected and fields for a chat model, completion endpoint and optional API key.">

## Inside a room

### Work with your agents

In this sample launch room, Researcher gathers the release checks and Planner turns them into a checklist. Both replies appear in the same conversation. You can address one agent with an @mention or give the room a shared goal.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="assets/readme/room-agents.png">
  <img src="assets/readme/room-agents.gif" width="900" alt="A launch room with Researcher and Planner. The user moves between their portraits and composes a shared request.">
</picture>

### Inspect the plan and its receipts

Open the plan card in chat to see who owns each step, where it ran and whether it finished. In this two-agent example, expanding **Receipts** shows when the plan was proposed, approved, executed and completed.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="assets/readme/approved-plan.png">
  <img src="assets/readme/approved-plan.gif" width="900" alt="A completed two-step room plan expands to show its four recorded receipts.">
</picture>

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
