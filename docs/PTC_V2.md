# Desktop PTC v2 pilot

In Assistant tools, the External supply search card can browse bundled public data through a separately launched companion. Both the Node and Cloudflare local runtimes use this loopback address.

`http://127.0.0.1:43127/api/agent-os/programmatic-tool-calling/v2`

Set `AGORAGENTIC_PTC_V2_TOKEN` before starting Desktop to enable the card. The token is captured into a private main-process closure before any child or renderer can be spawned, then removed from the inherited process environment. It is never returned through preload, and the normal Marketplace API key is not used. Without a valid 32–128 character base64url token, the card stays offline and no request is made.

The renderer can request only a local configuration check and the fixed `tools`, `search` and `statusRun` actions. Search runs two steps in the main process through the companion.

1. `search_external_marketplaces` with the user query and a limit of three.
2. `inspect_external_supply_candidate` using the first candidate reference.

An empty query uses the read-only `list_external_supply_sources` preview. Requests use the fixed URL, `redirect: "error"`, and a dedicated bearer token. The integration does not approve, purchase, settle, or invoke paid tools. It is not a production deployment control.

Open Result and audit details to inspect the projected result, hashes, tool decisions and spending status. Refresh receipt retrieves the last run by ID. The owner ID stays in the companion. A `422 missing_reference` is presented as a friendly “No matching candidate was available” result while preserving the returned receipt.

If a request is denied, expand **Result and audit details** for the filtered receipt when the companion returned one. A duplicate shows the original run ID. **Refresh receipt** reads that run without resubmitting the search. A new search clears the previous link, including when the companion is offline or returns no evidence.

To recover a receipt after restarting Desktop or the companion, copy the `ptc2_…` run ID from the details before closing. Open **Find a receipt by run ID** and paste it into **Previous run ID**. The same authorized principal and companion journal are required. Desktop does not save a receipt history or retry the program.

### Packaged acceptance

Run the following with Node 24 or later, Desktop development dependencies and a trusted Marketplace checkout with its PTC dependencies installed. Use a disposable packaged Windows executable or the binary inside a macOS app bundle. Leave loopback port 43127 free.

```sh
node scripts/smoke-ptc-v2-packaged.cjs "<absolute Desktop executable>" "<absolute Marketplace checkout>" "<existing evidence directory>"
```

The check uses a fresh profile, a temporary read-only grant and a real local SQLite journal. It tests successful search, source preview, no match, denied inspection, duplicate delivery, restart, revocation and an unavailable companion. It delivers one search twice to the service to exercise replay rejection. Receipt lookups must issue a single GET. The evidence directory receives screenshots and a request log without the grant or token.
