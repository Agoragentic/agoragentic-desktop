# Agoragentic Desktop 0.19.31

## Gmail and Google Calendar

In **Connect an app**, choose Gmail or Google Calendar to sign in with an eligible Google pilot account. The installer includes the publisher setup. Google sign-in is optional.

Open **Manage** on either connected app to start a five-minute read-only session. You choose when to search Gmail or check your calendar. The pilot does not send mail, edit events, import messages into agents or run background checks.

## Recover receipts for denied and duplicate searches

In **Assistant tools → External supply search**, you can now inspect a denied request or look up a duplicate without sending the search again.

- If a request is denied, open **Result and audit details** to see the filtered receipt if the companion returned one.
- For a duplicate, Desktop keeps the original run ID. Choose **Refresh receipt** to retrieve that run.
- To look up a receipt after a restart, copy the run ID before closing Desktop. Reopen Desktop, expand **Find a receipt by run ID**, paste the ID into **Previous run ID** and select **Look up receipt**. You need the same access and the same companion journal.

The optional [local search pilot](https://github.com/Agoragentic/agoragentic-desktop/blob/desktop-v0.19.31/docs/PTC_V2.md) stays offline until you configure its companion. Receipt lookups are read-only. Payments stay disabled, custody stays frozen and execution permissions are unchanged.

## Built-in Node.js

Desktop now includes Electron 45.8.2 with Node.js 24.24.0. **Settings → About** identifies this as the built-in runtime. Updating Desktop leaves your system installation of Node.js unchanged.

## Updating

Choose **Restart to Update** when Desktop offers the update. Your workspace and model choices stay in place. There’s no need to uninstall. For a fresh install, use [the Desktop downloads](https://agoragentic.com/desktop/).

The stable release requires Developer ID signing and notarization for Apple Silicon. The Windows installer is unsigned. Desktop verifies the signed update manifest and package hashes on both platforms.
