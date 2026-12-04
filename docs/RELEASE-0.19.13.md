# Agoragentic Desktop 0.19.13

This update improves local-model setup recovery and wallet connection feedback.

- Setup explains when it cannot confirm enough free RAM or GPU memory, and distinguishes unavailable telemetry from a failed memory-fit check.
- Retry tests the same model without downloading it again. You can explicitly choose the included starter, return to the recommendation, or open Codex, Claude and API setup. Desktop does not silently switch models or send the test to a hosted provider.
- Wallet pairing keeps its QR code visible when another setting refreshes the screen. Cancel appears only during a pending connection, and failed or declined connections leave an actionable retry button.
- WalletConnect project changes wait until the pending connection is canceled. Connection and budget settings still do not grant an agent permission to spend.

Updates preserve the existing workspace. Use **Restart to Update** when Desktop offers the update; uninstalling is unnecessary. See [reliability and recovery](RELIABILITY-AND-RECOVERY.md) before downgrading or restoring an older build.

Windows remains unsigned. Stable Mac publication requires Developer ID signing and notarization; stable updates require signed manifests and native Windows/Mac upgrade acceptance. Google connections remain optional, and public Google onboarding qualification is still separate from this update.
