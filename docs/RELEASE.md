# Agoragentic Desktop 0.19.32

## Choose which Google services to connect

In **Connect an app**, choose Gmail, Google Calendar or Google Drive. Desktop asks for the read access needed by that service. When adding another service, review the permissions you want to keep. You can connect Gmail without giving Desktop access to your Drive files or calendar.

The app now shows which services Google actually authorized. If you decline a permission, the corresponding service stays disconnected. New Calendar connections request event access only. Existing read-only Calendar connections continue to work.

## Look up information on demand

Choose **Open read-only Workspace** on a connected service to start a five-minute session. Calendar starts with an editable one-hour range. You choose when to run a search. Closing the viewer clears its results. **Disconnect Google** removes the linked services together and requests revocation at Google.

Google sign-in is optional and remains limited to eligible pilot accounts while verification is pending. The viewer cannot send mail, edit events, download Drive file contents or pass results to agents. Local chat works without signing in.

## Updating

Choose **Restart to Update** when Desktop offers the update. Your workspace and model choices stay in place. For a fresh install, use [Desktop downloads](https://agoragentic.com/desktop/).

The Windows installer is unsigned. The stable Apple Silicon release requires Developer ID signing and notarization. Desktop verifies the signed update manifest and package hashes on both platforms.
