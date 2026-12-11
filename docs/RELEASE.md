# Agoragentic Desktop 0.19.17

Slack and Discord activity now updates in open chats and connector panels as work progresses. You can see whether a reply is waiting for resources, preparing a model, or being delivered, without losing unsaved settings or your cursor position. Completed replies retain their delivery receipts after restart.

Wallet connection panels now refresh when the connection changes, show refresh failures, and release their listeners when you navigate away. A closed Coinbase / Base browser connection says **Connection ended**. Google sign-in failures identify the failed stage without exposing credentials or provider response details.

## Qualification and limits

- Native Windows and Apple Silicon package, recovery, and wallet fixture checks passed for the application changes. Stable publication additionally requires the release workflow's signed manifests, Mac notarization, and native upgrade acceptance.
- Live Google read-only Gmail, Drive metadata, and Calendar tests passed on the AWS Mac. After a GUI restart, the connection persisted and another bounded Drive title lookup succeeded. The test account was then disconnected. Earlier Windows Google receipts remain separate evidence. Google stays optional and in **Testing**; public onboarding is not yet qualified, and the temporary viewer does not import data into agent memory or automation.
- Live Coinbase / Base pairing and disconnect passed on Windows and Mac with the preceding candidate, without signatures or transactions. These results do not qualify WalletConnect QR pairing or wallet settlement.
- Private Slack and Discord reply delivery and restart receipts were exercised on Windows and Mac. The Mac Discord gateway remained enabled across restart without duplicating its completed reply. Test gateways were stopped afterward.
- **Known model limitation:** both Mac replies from the included Qwen starter returned `DOKOKOK` instead of the requested exact phrase. Delivery and persistence passed; response fidelity failed. The cause is not established, and this release does not claim to fix model response quality. Review generated replies before relying on them and choose a suitable model for your work.

See the [connection guide](CONNECTORS.md) and [wallet preview guide](WALLET_FUNDING_PREVIEW.md) for the supported paths and remaining qualification gaps.

## Updating

Use **Restart to Update** when Desktop offers this version. Updates preserve the existing workspace; uninstalling is unnecessary. See [reliability and recovery](RELIABILITY-AND-RECOVERY.md) before downgrading or restoring an older build.

Windows remains unsigned. The stable Mac installer requires Developer ID signing and notarization. Candidate builds are not offered as the stable update until native Windows and Mac upgrade acceptance passes.
