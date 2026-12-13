# Agoragentic Desktop 0.19.23

## Use a model you already run in Magnitude

Start Magnitude separately and choose a local model there. In **Settings → Computers**, choose **Find local model servers**, pick the model, then **Test selected model** and **Use**. Switch back from **Change model** in chat. You can also assign a saved model to an agent or background work.

The short connection test can request a visible reply without reasoning when the model supports it. Your regular chat keeps its own model settings. Magnitude is optional and this update keeps your existing model selection. See the [setup guide](https://github.com/Agoragentic/agoragentic-desktop/blob/desktop-v0.19.23/docs/MAGNITUDE.md).

## Keep working in Game Mode

Desktop lets one background request at a time start on local model servers in Game Mode, down from two. New background work waits while a foreground request is active or memory is tight. Scheduled chats can retry without holding up the rest of the schedule. Work already running can finish.

Magnitude controls its own GPU, RAM and SSD use. Desktop does not install or stop its service. Choose a local model in Magnitude if your work needs to stay on this computer.

## Updating

Choose **Restart to Update** when Desktop offers the update. Your workspace and model choices stay in place. There’s no need to uninstall. For a fresh install, use [the Desktop downloads](https://agoragentic.com/desktop/).

The Apple Silicon installer is signed with Developer ID and notarized. The Windows installer is unsigned. Desktop verifies the signed update manifest and package hashes on both platforms.
