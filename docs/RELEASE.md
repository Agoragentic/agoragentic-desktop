# Agoragentic Desktop 0.19.30

## Offline vision and clearer app connections

- Liquid Fusion VL 2B and its vision projector are included. New workspaces use Liquid when memory permits. Qwen 0.5B stays available for low-memory text replies. The installer is larger because it includes both models.
- Updating keeps your selected model. To switch, use **Change model** in chat or test Liquid in **Model setup**. The [LFM Open License](https://www.liquid.ai/lfm-license) has a $10 million annual revenue threshold for commercial use.
- **Connect an app** keeps provider names and actions readable at narrow widths and larger text sizes. Press Escape to close the Manage dialog and return to the same button.
- Builds and automated checks use Node.js 26.15.1. Desktop still uses the runtime included with Electron.

The optional [external supply search pilot](https://github.com/Agoragentic/agoragentic-desktop/blob/desktop-v0.19.30/docs/PTC_V2.md) stays offline unless you configure its local companion.

## Ask Prime for help on screen

Connect the optional [Freefall CLI](https://github.com/walidboulanouar/freefall#use-it-from-other-agents-mcp) under **Connections → Custom connectors → Freefall**. It installs separately. Freefall supports Apple silicon Macs running macOS 14 or later. Its Windows version is in preview.

Try “Use Freefall to preview how to find the Print menu.” Desktop defaults to a dry run. You can also ask for on-screen guidance or approve background work in a connected app. Each call requires your approval. A task ID confirms submission. Ask Prime to check that ID for the outcome, list tasks or stop the current task.

Freefall can send screen content to its model even during a dry run. Without the companion app it can capture the whole display. Background work may change data, and the mode stays set in the shared session. Press Esc twice in the Freefall app to stop.

## Updating

Choose **Restart to Update** when Desktop offers the update. Your workspace and model choices stay in place. There’s no need to uninstall. For a fresh install, use [the Desktop downloads](https://agoragentic.com/desktop/).

The Apple Silicon installer is signed with Developer ID and notarized. The Windows installer is unsigned. Desktop verifies the signed update manifest and package hashes on both platforms.
