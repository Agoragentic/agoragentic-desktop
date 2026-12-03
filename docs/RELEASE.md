# Agoragentic Desktop 0.19.10

Your workspace now opens with animated animal-agent portraits, including motion on hover, light and dark styling, and reduced-motion support. Chat responses have clearer spacing and presentation.

Connect a compatible wallet through WalletConnect to see its Base USDC balance and receive address, and set a budget for each agent. Funds stay in your connected wallet. Connecting, receiving funds or setting a budget does not authorize an agent to spend: payment actions still require the applicable approval. Wallet sessions use the operating system's encryption and recover after restart. Payment receipts preserve completed and uncertain outcomes; uncertain payments stay held instead of being retried automatically. Scheduled work pauses when review is needed.

Local execution now checks available RAM and GPU memory before admitting model work, reserves headroom for other applications, and coordinates active work and model loading. On macOS, admission includes memory the operating system can reclaim instead of counting only completely free pages. Setup verifies the exact selected local model through the same managed path used by agent work. Resource controls cannot guarantee that every combination of applications and models will fit; when memory is insufficient, Desktop reports that limitation.

Liquid Fusion VL 2B is an optional local vision model in the catalog, with a separately verified vision projector. The included Qwen2.5 starter remains available for a small offline start. Optional models have their own license terms and require a download; they are not bundled into the installer. Model selection remains available from chat, and explicit agent or external-provider choices are preserved.

Source scans now report their file, size and depth limits and any omitted coverage. Shared validation and packaged component records make integration results easier to trace. Tool errors, approval waits and recovery receipts remain visible in chat. Saved schedules and scans require Desktop and the computer to be running.

Update from **Settings → About** and choose **Restart to update** when ready; active work finishes first. Uninstalling is not necessary. If installing manually, select the existing application folder to preserve the installation and profile. Fresh installs open in light mode; existing appearance preferences are preserved.

The Windows installer remains unsigned and can trigger Windows security warnings. The stable Apple Silicon Mac installer is Developer ID signed and notarized. Both platforms use an Ed25519-signed update manifest and verified downloads. Stable promotion requires native upgrades from the supported older releases, with the expected version, one relaunch and preserved chat.

Basic usage reporting remains optional and off by default. It excludes chats, prompts, files, connector content, credentials and wallet addresses. Preview or change consent in **Settings → Privacy & data**. See [usage reporting and retention](USAGE-REPORTING.md), [scans and activity](SCANS-AND-ACTIVITY.md), and [Prime recovery](PRIME-RECOVERY.md).

Release qualification uses isolated profiles and synthetic wallet peers, including pairing through the real relay and rejection of signing requests. It does not move real funds or establish a successful retail-wallet payment.
