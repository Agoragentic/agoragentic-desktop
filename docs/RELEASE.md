# Agoragentic Desktop 0.19.15

This candidate makes runtime support clearer, adds selected remote workspace reads and durable backup receipts, and introduces opt-in Slack and Discord replies. Release publication and native acceptance are recorded separately on the GitHub release.

- The chat model picker separates readiness from runtime capabilities. Direct model, Prime, Pi, custom inference and subscription routes describe their actual tool, progress, streaming and cancellation boundaries.
- Share selected conversations with another Desktop through an explicit access key and pinned host identity. HTTPS and SSH readers can inspect shared sessions, bounded messages, models and schedules. Sharing starts off; revocation and navigation cancel pending reads. This does not grant remote execution authority.
- Encrypted backup previews show authenticated provenance and an archive fingerprint. Preview and inert history-restore receipts survive restart; restoring history never restores active connector, wallet, schedule or agent authority.
- Optional Slack and Discord owner-channel gateways answer new `/agora` messages. The enable grant pins one model destination. Reply contexts exclude personal history, private memory and Desktop tools. Delivery receipts remain in chat, and uncertain posts pause without automatic resending. Live Slack/Discord account qualification remains pending.
- Technical connections include a searchable generated capability inventory. It distinguishes built-in tools, optional setup, authorization-only connections, catalog references and historical live-test limits, with source and test bindings.
- Required PR and package checks exercise native Windows/Mac workspace pairing, cancellation, backup recovery and messaging receipt rendering alongside existing Google and wallet fixtures.

Google remains optional and its publisher project is in Testing. The packaged Windows pilot completed bounded Gmail and Calendar reads. After explicit additional permission, the Windows source app's Drive title search returned five matching records and disconnected; this resolves the observed metadata-only HTTP 403 for that test account. Final packaged Drive and live Mac account tests remain pending, and public Google onboarding remains unqualified. The [connection guide](CONNECTORS.md) describes these limits and custom-client setup.

Wallet settings offer a Coinbase / Base account browser connection alongside WalletConnect QR pairing. The browser route packages the pinned Coinbase SDK, requires explicit signature review, and closes its temporary authority on disconnect or restart. The packaged Windows pilot completed a real Coinbase browser connection on Base Sepolia and a zero-balance observation without signing, spending or payment authorization. WalletConnect QR pairing, Mac live-account pairing and smart-wallet settlement remain unqualified. See the [wallet preview guide](WALLET_FUNDING_PREVIEW.md).

Updates preserve the existing workspace. Use **Restart to Update** when Desktop offers the update; uninstalling is unnecessary. See [reliability and recovery](RELIABILITY-AND-RECOVERY.md) before downgrading or restoring an older build.

Windows remains unsigned. Stable Mac publication requires Developer ID signing and notarization; stable updates require signed manifests and native Windows/Mac upgrade acceptance. A prepared candidate or passing local test is not a published update.
