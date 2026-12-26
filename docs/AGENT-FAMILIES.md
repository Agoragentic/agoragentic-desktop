# Desktop governed agent families

Desktop can supervise Triptych OS families through the private owner loopback
service. The existing external mode remains available: set
`AGORAGENTIC_FAMILY_TOKEN` before starting Desktop and keep the compatible
service on `http://127.0.0.1:47831`.

For opt-in local supervision, set `AGORAGENTIC_FAMILY_RUNTIME` at Desktop
startup to an absolute path ending in `agent-os-local-runtime.mjs`. Desktop
captures and removes this variable before any renderer or helper starts. The
service is not started automatically. The Agent families page offers Start and
Stop controls; the main process starts Electron's Node runtime with a fresh
ephemeral bearer token, an isolated owner directory under the Desktop profile,
stdio IPC, and the arguments `family supervise <directory>`.

Deployment is owner-confirmed in a native dialog. Desktop sends the exact
mandate to the service preview route, binds the returned digest into the
confirmation summary, and only then posts the mandate and digest to create the
family. The dialog displays the complete bounded mandate and digest. Mandates
include `approved: true`, a unique `requestId`, local model, goal, source
values, budget, depth, child, TTL, and spawn-review settings. Child
`spawn`/`manage` authority is opt-in; approval for child spawns defaults on.
The optional `objective: "sum"` mode is offered by the form for verified
integer source totals when supported by the installed runtime.

After native confirmation, Desktop saves one pending deployment in the
private profile's `agent-families/deployment-pending.json` before sending it.
This record contains a version, a unique attempt ID, a hashed request
reference, the supervisor mode, worker pool and writer epoch. It contains
no goals, source text, tokens or approval. A failed save blocks sending.
The record normally clears after the renderer receives the matching reply.

If a reply is lost or Desktop exits, reopen the same profile and select
**Agent families**. **Deployment unconfirmed** prevents another deployment,
including after restarting the app. The warning can appear even if the
request never reached the service. No request is replayed automatically.

1. Check the original supervisor. Only restart a managed supervisor when it
   is safe to resume eligible work. Keep a separate copy of the request
   reference. Emergency revoke and inspection remain available.
2. Select **Inspect** and compare the request reference, owner, root and
   original deployment receipt. Check the pool and writer for shared workers.
3. Choose **I checked the owner receipts**. Desktop reads the family again.
   It clears the matching attempt only when the original accepted deployment
   receipt matches the owner, root and mandate on that service. This grants
   no approval and sends no deployment.

An empty list cannot rule out a late commit. An unreadable record, a
different supervisor mode or writer, or missing evidence keeps deployment
blocked. The service shows only the last 100 receipts. If the first receipt
is no longer visible or the request never committed, preserve the profile
and have the owner reconcile the full authoritative ledger. Confirm that
the request has finished, including any work still in flight. If the outcome
remains uncertain, leave deployment blocked.

After independently resolving that exact incident, the owner can select
**Review a missing receipt…**. A separate native dialog defaults to **Keep
blocked**. Desktop checks the service and root list before and after this
confirmation. It preserves the record as `deployment-owner-reviewed-<attempt>.json`.
This is an owner decision. It does not certify absence, replay a mandate,
approve a deployment or stop any existing family. A different profile or
an older build may lack the warning. Do not use either to retry an uncertain
request.

### Recovering history after workspace damage

When Desktop recovers chat history into a fresh profile, it carries forward
the current profile's pending deployment warning before selecting the new
profile. A snapshot taken before the incident cannot clear the warning.
Desktop ignores family files beside the chosen snapshot. An unreadable
warning keeps deployment blocked without copying the damaged contents.
If saving the warning fails, recovery leaves the original profile selected.

Recovery leaves the original files in place. It does not move the managed
supervisor's ledger, credentials, approvals, scheduled work or jobs. A new
local supervisor can have an empty registry while earlier work still
exists. Check the original owner ledger and any outstanding revocations
with the operator before starting work. An external supervisor may still
be running. Reconnect to that same supervisor to inspect or revoke.
If you already recovered history using a version that lost the warning,
preserve the original folder and reconcile there before attempting any
deployment. Updating Desktop cannot reconstruct a missing warning.

The renderer receives only the bounded `agentFamilies` RPC. It never receives
the owner token, runtime path, child process, or filesystem path used by the
supervisor. All family controls remain loopback-only and bearer-authenticated.

Existing external SQLite supervisors remain supported. Desktop binds the session
to the first reported backend and rejects an unexpected change. Restart Desktop
to deliberately change supervisors.

When the owner service reports PostgreSQL authority, Desktop requires `authority: "postgresql"`,
`transport: "mtls"`, a lowercase 32-hex `workerPool`,
`workerPlacement: "attached"`, bounded worker counts, `accepting`, and an ISO
`observedAt`. The mTLS value describes the service's worker transport. The Desktop
owner connection remains the existing authenticated loopback HTTP connection.
PG detail responses must include the same identity, `observedAt`, and a positive
`revision`. Non-emergency controls carry that revision to prevent acting on a
stale snapshot. Emergency `revoke` remains available during churn.

When the service reports a writer epoch, Desktop shows that identifier alongside
the pool. Check it against the approved deployment. Desktop pins the epoch on
first contact and verifies it on list, inspection, preview and acknowledgements.
For ordinary controls the main process requires the reviewed epoch and sends
`expectedWriter` together with `expectedRevision`. Emergency revoke omits both.
The owner service enforces the writer fence. Desktop cannot independently
verify a database or stop disconnected machines.

A changed or missing epoch in a pinned session stops normal operation. Verify
the new controller with its operator and restart Desktop to review it. Inspect
any interrupted deployment or action before retrying. A lost or malformed
emergency revoke response shows **Revoke outcome unresolved**.
Desktop writes a bounded recovery record in the private profile before sending
the revoke. The record contains only the root, target, owner and backend
identity, writer epoch, pool and known descendant IDs. It contains no bearer
token, goal, source or task data. The warning is restored after an app restart
with confirmation readiness cleared. It makes no automatic second POST and disables ordinary controls
for that family. Use **Read-only reconcile** to inspect the pinned branch
before another explicit confirmation for that target. Other branches retain
emergency revoke. After a verified change of writer, an old warning stays
pinned to the prior identity. It cannot certify the new writer's response
or block a separately confirmed emergency stop under the new identity.
Reconcile the original incident with the operator.
Desktop can track up to 128 unresolved branches across all owners in one
profile, with up to 512 known IDs each. With a writable profile all 128
survive restart. Older versions can read only 64. Reconcile pending targets
before switching to an older build. Never discard a profile to clear a warning.

### Recovering an emergency stop

Desktop also saves pending stop identities in the active profile's private
`family-revoke-pending.json`. This file holds up to 128 warnings and a
tracking status. It contains no instructions, approvals, credentials or
worker data. When a readable older workspace is opened, Desktop copies its
pending stops into this file. It combines both records on restart. If one
still contains a warning, the branch needs another check.

History recovery carries pending stops from this local file before switching
profiles. The selected archive cannot add or clear them. Changing owner or
writer, checking only the root, or resolving a deployment warning does not
resolve an interrupted stop. Use **Read-only reconcile** on the original
service and check every known descendant. An incomplete or damaged stop
record blocks ordinary controls across families. Inspection and emergency
stops remain available. Preserve the original profile and have the operator
reconcile the full ledger before returning to normal use.

If only one copy was saved, protect it before closing Desktop. A history
restore cannot reconstruct a warning stored only in a damaged database.
This includes incidents predating the first successful copy.

If saving fails, new warnings can be memory-only. Record the targets and
check the owner service before closing Desktop. On reaching 128, record
additional stops separately. If tracking overflows, Desktop preserves the
prior records, displays a session warning and blocks ordinary controls.
Explicitly confirmed emergency stops still go through. Reconcile all owner
receipts before restarting and reinspect the restored warnings.

The warning clears only when the returned detail has the same root, backend
identity and pinned writer epoch (where present), and every agent in the exact
target branch is `revoked`. Known descendants must still be present with unique
IDs. This includes checks on newly observed descendants. Every member must report a stopped deployment, no assigned worker
and zero remaining turns. Otherwise inspect owner receipts and stop affected workers manually if
needed. Separate unresolved branches remain visible together. Existing
PostgreSQL controllers without an epoch remain usable and display a notice that
no independent writer fence is reported.

PG deployment is restricted to the verified `extract` model (with optional
integer `sum`). The operator must explicitly consent to sharing submitted source
data, goals, history and child reports with the selected remote workers, in addition to the native exact-mandate
confirmation. Consent is Desktop review metadata and is validated then removed
before sending the mandate. Desktop checks the preview digest format, worker pool
and 120-second expiry before displaying the confirmation. If new deployments
are on hold, the owner can still inspect and revoke healthy families.

### Installed Windows acceptance with a local runtime

This optional maintainer check uses the installed build matching this checkout,
a trusted compatible runtime supplied by the operator, and the repository's
Playwright dependency. Run in a disposable Windows session with no Desktop
process open. Use a short, private scratch path whose parent already exists.
The final directory must be new. Never point it at a regular workspace.

```powershell
$env:AGORAGENTIC_FAMILY_RUNTIME = $trustedRuntimePath
$env:AG_FAMILY_SMOKE_DIR = Join-Path $privateScratch ([guid]::NewGuid().ToString('N').Substring(0, 10))
node scripts/smoke-family-managed.cjs $installedDesktopExe
```

Supply absolute paths for all three variables in a fresh shell. The test starts
the managed supervisor, cancels a mandate, checks the preview again and then
accepts only the matching synthetic inventory task. It allows automatic
delegation for that task. It checks the verified sum of 44 across five agents,
child permissions and worker receipts. It revokes the family, restarts the
supervisor, compares the saved receipts and stops the supervisor.

A successful run leaves `receipt.json` and the disposable profile under
`AG_FAMILY_SMOKE_DIR`. Protect the full profile as local data. The decision
in the native dialog is supplied by the test. The check covers local extract
workers. It does not qualify attended approval, model inference, remote
workers or production deployment. CI exercises the receipt and decision
checks with fixtures and requires no private runtime.
