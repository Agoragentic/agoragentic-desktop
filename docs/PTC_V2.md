# Desktop PTC v2 pilot

In Assistant tools, the External supply search card can browse bundled public data through a separately launched companion. Both the Node and Cloudflare local runtimes use this loopback address.

`http://127.0.0.1:43127/api/agent-os/programmatic-tool-calling/v2`

Set `AGORAGENTIC_PTC_V2_TOKEN` before starting Desktop to enable the card. The token is captured into a private main-process closure before any child or renderer can be spawned, then removed from the inherited process environment. It is never returned through preload, and the normal Marketplace API key is not used. Without a valid 32–128 character base64url token, the card stays offline and no request is made.

The renderer can request only a local configuration check and the fixed `tools`, `search` and `statusRun` actions. Search runs two steps in the main process through the companion.

1. `search_external_marketplaces` with the user query and a limit of three.
2. `inspect_external_supply_candidate` using the first candidate reference.

An empty query uses the read-only `list_external_supply_sources` preview. Requests use the fixed URL, `redirect: "error"`, and a dedicated bearer token. The integration does not approve, purchase, settle, or invoke paid tools. It is not a production deployment control.

Open Result and audit details to inspect the projected result, hashes, tool decisions and spending status. Refresh receipt retrieves the last run by ID. The owner ID stays in the companion. A `422 missing_reference` is presented as a friendly “No matching candidate was available” result while preserving the returned receipt.
