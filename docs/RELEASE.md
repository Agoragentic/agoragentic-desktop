# Agoragentic Desktop 0.19.16

This update fixes a browser compatibility failure during Coinbase / Base connection setup. Coinbase checks the connection page with an HTTP HEAD request before opening its sign-in popup. Desktop now answers that probe successfully with the same browser policy headers as the page itself.

- The connection page retains its host checks and existing browser isolation policy. The probe cannot connect an account, change a wallet session, request a signature or authorize a payment.
- Regression tests cover successful HEAD requests, matching page headers, rejected hosts and rejected non-page routes. The real Coinbase SDK also completed the corrected policy probe. This is connection-page evidence, not a successful new account-pairing claim.
- The generated capability inventory has been refreshed to match the repaired source and tests. Release publication, native package tests and upgrade acceptance are recorded separately by the release workflow.

Optional Slack and Discord owner-channel gateways remain available, with live Slack/Discord account qualification still pending. Their reply contexts exclude personal history, private memory and Desktop tools; uncertain posts pause without automatic resending.

Google remains optional and its publisher project is in Testing. The packaged Windows pilot completed bounded Gmail and Calendar reads. After explicit additional permission, the Windows source app's Drive title search returned five matching records and disconnected; this resolves the observed metadata-only HTTP 403 for that test account. Final packaged Drive and live Mac account tests remain pending, and public Google onboarding remains unqualified. The [connection guide](CONNECTORS.md) describes these limits and custom-client setup.

Wallet settings offer a Coinbase / Base account browser connection alongside WalletConnect QR pairing. The browser route packages the pinned Coinbase SDK, requires explicit signature review, and closes its temporary authority on disconnect or restart. The packaged Windows pilot completed a real Coinbase browser connection on Base Sepolia and a zero-balance observation without signing, spending or payment authorization. WalletConnect QR pairing, Mac live-account pairing and smart-wallet settlement remain unqualified. See the [wallet preview guide](WALLET_FUNDING_PREVIEW.md).

Updates preserve the existing workspace. Use **Restart to Update** when Desktop offers the update; uninstalling is unnecessary. See [reliability and recovery](RELIABILITY-AND-RECOVERY.md) before downgrading or restoring an older build.

Windows remains unsigned. Stable Mac publication requires Developer ID signing and notarization; stable updates require signed manifests and native Windows/Mac upgrade acceptance. A prepared candidate or passing local test is not a published update.
