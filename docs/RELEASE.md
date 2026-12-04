# Agoragentic Desktop 0.19.14

This candidate improves connection feedback, optional Google pilot isolation, and responsiveness with large conversations. Release publication and native acceptance are recorded separately on the GitHub release.

- Prime setup updates each connection button after sign-in, failure, cancellation and disconnect. Google connections are labeled viewer-only; they do not enable agent learning or scheduled work.
- An opt-in Google Workspace pilot offers a temporary read-only viewer. Results clear on close, expiry and navigation. Revocation and account changes invalidate unfinished work. Google imports, sending, monitoring and profile learning are unavailable during the pilot.
- Drive title searches use Google's structured query format. An insufficient-scope error offers a separate, disclosed Drive read-access opt-in; normal Google sign-in keeps the narrower permissions.
- Chat submission and scan heartbeats read the state they need instead of copying entire conversations. Mounted chat views reuse accepted activity state and avoid redundant polling.
- Settings → About includes Email support at support@agoragentic.com, with only the app version in the prepared subject.
- Required PR checks cover behavioral tests on Windows, macOS and Linux, plus native Windows/Mac recovery fixtures. Package checks also exercise support IPC and the synthetic Google viewer.

Google remains optional and its publisher project is in Testing. The packaged Windows pilot completed a bounded Gmail read with populated notification rows and a bounded empty Calendar read. Drive's metadata-only grant returned HTTP 403; a source diagnostic identified insufficient scopes. The new Drive read-access opt-in has native synthetic coverage; live account qualification is recorded separately. Live packaged Mac account tests remain pending, and public Google onboarding remains unqualified. The [connection guide](CONNECTORS.md) describes these limits and custom-client setup.

Wallet settings offer a Coinbase / Base account browser connection alongside WalletConnect QR pairing. The browser route packages the pinned Coinbase SDK, requires explicit signature review, and closes its temporary authority on disconnect or restart. The packaged Windows pilot completed a real Coinbase browser connection on Base Sepolia and a zero-balance observation without signing, spending or payment authorization. WalletConnect QR pairing, Mac live-account pairing and smart-wallet settlement remain unqualified. See the [wallet preview guide](WALLET_FUNDING_PREVIEW.md).

Updates preserve the existing workspace. Use **Restart to Update** when Desktop offers the update; uninstalling is unnecessary. See [reliability and recovery](RELIABILITY-AND-RECOVERY.md) before downgrading or restoring an older build.

Windows remains unsigned. Stable Mac publication requires Developer ID signing and notarization; stable updates require signed manifests and native Windows/Mac upgrade acceptance. A prepared candidate or passing local test is not a published update.
