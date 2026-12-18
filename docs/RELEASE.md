# Agoragentic Desktop 0.19.29

## Clearer status and more reliable updates

- Work and chat explain when scheduled jobs are queued behind a foreground task or another local server request. Memory and Game Mode have their own messages.
- Desktop respects the update service’s retry time when many requests arrive together. You can leave the app open while automatic updates retry.
- Freefall setup and approval cards tell you when Desktop cannot verify the screen destination. Check the configured provider in Freefall before approving, including for dry runs.
- Project previews record the packaged versions of Micro ECF and Harness Core. This release updates those libraries along with the Agoragentic SDK, ECF Core and Golden Loop.

The optional [external supply search pilot](https://github.com/Agoragentic/agoragentic-desktop/blob/desktop-v0.19.29/docs/PTC_V2.md) stays offline unless you configure its local companion.

## Ask Prime for help on screen

Connect the optional [Freefall CLI](https://github.com/walidboulanouar/freefall#use-it-from-other-agents-mcp) under **Connections → Custom connectors → Freefall**. It installs separately. Freefall supports Apple silicon Macs running macOS 14 or later. Its Windows version is in preview.

Try “Use Freefall to preview how to find the Print menu.” Desktop defaults to a dry run. You can also ask for on-screen guidance or approve background work in a connected app. Each call requires your approval. A task ID confirms submission. Ask Prime to check that ID for the outcome, list tasks or stop the current task.

Freefall can send screen content to its model even during a dry run. Without the companion app it can capture the whole display. Background work may change data, and the mode stays set in the shared session. Press Esc twice in the Freefall app to stop.

## Updating

Choose **Restart to Update** when Desktop offers the update. Your workspace and model choices stay in place. There’s no need to uninstall. For a fresh install, use [the Desktop downloads](https://agoragentic.com/desktop/).

The Apple Silicon installer is signed with Developer ID and notarized. The Windows installer is unsigned. Desktop verifies the signed update manifest and package hashes on both platforms.
