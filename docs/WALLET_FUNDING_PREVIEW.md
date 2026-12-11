# Connected-wallet agent budgets — development preview

Desktop offers WalletConnect and a Coinbase / Base account browser route. Funds stay in
the user's wallet. A budget is a local limit on Desktop's x402 payment route, not
an agent deposit, escrow, on-chain reservation, or permission to spend.

## Setup

1. Open Settings → Wallet & agent funding. For **Coinbase / Base account**, choose
   Base or Base Sepolia and continue in the browser with your account/passkey.
   Keep that page open; Desktop does not collect a recovery phrase or private key.
   **Other wallets · QR** uses the publishable Agoragentic Reown project ID also
   used by the website; Advanced accepts your own project ID. Use a wallet
   supporting Base or Base Sepolia typed signing. The current Base app is not
   claimed to support the older WalletConnect QR flow.
2. Use receive instructions to fund that wallet with Circle-issued USDC on the
   exact displayed network. The token contract is not the receiving address.
   Sepolia tokens are test tokens. No transfer is initiated by Desktop here.
3. Refresh the balance explicitly if desired. The selected public Base RPC
   receives the wallet's public address. The result includes its block/time and
   is an observation, not proof of a particular deposit.
4. Set an agent's per-payment and UTC-month limits. Zero pauses spending. Save
   the budget again if you change wallet/network. This does not enable wallet.pay.
5. Enable the agent payment tool separately. Desktop applies the global and
   agent limits together, checks authorization, and requests a signature from
   the connected wallet. Marketplace account purchases use a separate route and
   are not covered by these wallet budgets.

## Outcome and recovery rules

- A pending reservation is persisted before signing. Parallel work cannot spend
  beyond the shared local cap. One-micro-USDC precision is preserved.
- Current agent permission, account, network and limits are checked again before
  delivery. Account changes and session revocation invalidate the connection.
- Explicit pre-delivery signature refusal releases the reservation. Ambiguous
  signing/delivery failures remain held. HTTP success alone is not settlement.
- A valid provider-reported settlement includes the selected payer/network and
  transaction hash. It is not independent chain confirmation. A paid request can
  still have a failed resource response; those outcomes are separate.
- Held exact request fingerprints survive restart and block automatic duplicate
  signing. This is not semantic idempotency for arbitrarily rewritten requests.
- Receipts include payer, recipient, network, amount, request, agent and outcome.
  The Wallet screen includes held reservations as well as completed requests.
  Budget changes leave a record in an existing agent chat.
- WalletConnect session keys use Electron OS encryption. Other workspace files
  are not represented as entirely encrypted. Disconnecting cannot undo transfers
  or revoke already-signed authorizations on-chain.
- Browser connections are temporary: they expire after ten minutes, a missing
  heartbeat, disconnect or app restart. Reconnect to authorize further signatures;
  budgets and receipts remain. A browser signing error can represent an uncertain
  outcome, so Desktop keeps the reservation held. Only the local pre-signing
  Reject request button establishes an explicit refusal before wallet invocation.
- Coinbase smart-wallet settlement depends on the facilitator's ERC-1271 or
  ERC-6492 support and any deployment or Permit2 allowance requirements. Loading
  the SDK or obtaining an address does not establish payment compatibility.

## Local qualification and release gates

The synthetic Node and native Electron tests run without a real wallet,
relay, provider request or funds. `scripts/smoke-wallet-funding.cjs` uses an
isolated directory selected by AG_FUNDING_SMOKE_DIR and OS encryption; it verifies
UI setup, receive QR, balance, budget, restart, chat record and disconnect.
`scripts/verify-wallet-guards.cjs` requires AG_WALLET_MUTATION_DIR and verifies
four deliberately broken payment boundaries fail behavioral assertions.

The opt-in `scripts/smoke-wallet-relay.cjs` uses the actual Desktop adapter and
two real SDK clients over the WalletConnect relay. Its disposable peer approves
a synthetic Base Sepolia account and rejects signing with code 4001. This checks
the transport boundary; it is not a MetaMask/Coinbase wallet UI test or a payment.
The synthetic Windows run passed. A packaged Coinbase/Base browser connection on
Base Sepolia also completed on the Windows candidate, and the isolated Mac
predecessor source `816c94cbc87890e850b21cf9df66b0ebe5426cbc` completed a real
Coinbase browser connection and disconnect on Base Sepolia. In the latest Mac
pairing test, no balance query, signing, transfer, spending grant or paid request
was made; the receipt recorded only the public wallet suffix and did not verify
provider-side revocation. Native CI repeats the synthetic route on Windows and
Apple Silicon, alongside the synthetic funding UI and actual packaged main/preload
onboarding and configuration-restart checks (`scripts/smoke-wallet-installed.cjs`).
These results do not qualify Coinbase settlement, WalletConnect QR interoperability,
or real-money use.

`scripts/smoke-wallet-browser.cjs` loads the actual pinned Coinbase SDK in native
Electron without invoking a wallet method, then exercises a separate synthetic
provider with external network blocked. It verifies explicit signing, rejection,
disconnect and restart. This is not a real Coinbase account or popup test.

Native Mac CI exercised the synthetic route for candidate source `29237f8`, and
the isolated Mac predecessor qualifies pairing/disconnect only. Release 0.19.17 acceptance still requires exact packaged Windows
and macOS dependencies/OS encryption, upgrade migration and recovery. Real-money
use additionally needs consumer-wallet settlement qualification and a production-suitable RPC service. Base's public RPC
is rate-limited/best effort. No real-money payment has been qualified by these
tests. WalletConnect 2.26.1 uses its Community License; review exact dependency
notices and signing-program eligibility separately from Desktop's Apache license.

The cross-repository audit and exact test/source receipts are prepared on D: in
the desktop-unification-20261203 evidence folder. This document does not claim a
published release or that these changes are in stable 0.19.9.
