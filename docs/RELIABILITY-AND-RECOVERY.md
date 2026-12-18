# Reliability and recovery

This describes the reliability changes prepared for Desktop 0.19.12. Publication and qualification status are recorded separately on the [release page](https://github.com/Agoragentic/agoragentic-desktop/releases).

## Optional connections and privacy

Google OAuth is optional. Local models, agents, rooms and local files do not require a Google account. Connecting Gmail, Drive or Calendar requires a separate explicit grant; creating a publisher client does not authorize access to user data.

Profile learning and proactive triage use embedded starter or downloaded models only. Hosted Background or backup settings do not change that destination. If an eligible local model cannot run, these paths fail rather than sending inputs to a hosted fallback. Other work can still use models selected for it.

Public Google onboarding remains unqualified. The client is prepared separately and credentials are not committed. Google MCP transport, provider confirmations, retention/revocation, verification and real packaged account tests remain required. The credential injection helper alone does not establish a working connector.

## Work and replies

Work groups attention items, running work and schedules, showing available owner, recorded model, actual activity and next-check evidence. A worker heartbeat indicates liveness, not successful task completion or an internet-wide scan.

Supported local and OpenAI-compatible transports show incremental replies. Other adapters can still deliver terminal text. Cancellation propagates through execution and blocks late successful reply publication. Arbitrary CLI descendant process-tree termination on every platform remains unqualified.

Scheduled slots have durable identities. Completed slots are not dispatched again after restart. Interrupted or uncertain work waits for reconciliation. A job waiting for model resources does not monopolize unrelated schedules.

MCP, browser and marketplace action records distinguish pre-dispatch failure from uncertain post-dispatch outcomes. Approvals remain bound to the exact operation. An uncertain outcome is not permission to retry; inspect the provider and record the verified result first. Paid POST requests do not get speculative pre-approval dispatch.

## Storage and backups

The first successful open migrates workspace JSON to transactional SQLite, preserving the original JSON and migration backup. Later changes write SQLite; old JSON is not a live mirror. Downgrading to a JSON-only build will not show later work. Keep a backup and use a compatible build for recovery.

Chat reads are paginated and state updates replace frequent polling. Transactions and committed revisions prevent stale independent writers from silently overwriting the workspace. Reduced repeated writes do not make all inference or UI operations instantaneous.

Settings → Privacy & data → Backups & recovery provides encrypted export and preview before import. Use a passphrase of at least 12 characters and keep it separately; this feature cannot recover a forgotten passphrase.

Three recent local database snapshots are retained. Portable exports contain encrypted workspace state. Models, attachments and Chromium browser profiles are separate and are not included. This is not a full-machine backup.

Import creates new read-only historical conversations and receipts. It does not recreate accounts, wallets, approval grants, schedules or active jobs. Existing conversations remain intact. Start a new conversation for new work; archived owner text is not live authorization.

If the database cannot open, recovery can select a verified SQLite snapshot, create an isolated child profile and restart before selecting it. Original damaged files are preserved. The fresh profile does not inherit old cookies, connections or executable work. This does not prove provider-side data deletion or Google retention compliance.

## Qualification

Windows packaged tests cover startup, streaming, cancellation, preference preservation, SQLite/restart continuity, Work rendering and encrypted history import. Synthetic wallets and loopback inference are used; these tests do not spend funds or establish real Google/wallet behavior.

The package verifier checks integrity, source parity, direct versions, unchanged dependency declarations and required transitive/peer package manifests resolved within the archive. Actual startup remains required: manifest closure cannot prove every dynamic entry point or optional native capability. Dictation is not qualified by this check.

Before release, complete native Mac and Unix permission checks, exact-candidate review, installed-version upgrade/recovery and required CI. Prepared PR checks use the Node.js version in `.nvmrc` on Windows, macOS and Linux. Local passes are not CI, signing, publication or installed-user results.
