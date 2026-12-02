# Prime progress and interrupted work

Desktop applies the portable recovery principles from the owner's Blackbox Prime harness to its local Prime tool loop. Personal chats and tool-enabled room agents use the same durable operation journal.

- Tool requests are saved before execution, with a canonical argument fingerprint and a bounded result digest. Raw tool arguments are not copied into the journal.
- A monotonic progress watchdog cancels the native runner and passes cancellation to tool callbacks. A callback that ignores cancellation is treated as an unconfirmed outcome; a late result cannot overwrite it.
- An unfinished write is reserved across restarts and across conversations. Changing the model's tool-call identifier does not authorize the same operation again. Completed writes remain reserved until the enclosing chat reply or room contribution is atomically saved.
- Prime failures do not automatically fall back to another model. Receipts in chat distinguish completed, failed, requested and unknown outcomes.
- If a later room member fails, earlier members' saved results and held receipts appear in chat immediately. Restarting does not duplicate those receipts.
- Repeated identical reads may receive one bounded recovery prompt only for host-classified read-only tools with a matching completed receipt and result digest. Another repeated loop stops. Custom MCP `readOnlyHint` metadata alone is insufficient.

The journal is a conservative replay guard, not a distributed transaction with a connector. It cannot determine whether an external write succeeded when its connection is lost. Such operations remain blocked pending source verification. The receipt lets the user confirm that the operation completed or did not happen; either confirmation clears the hold and records the user's decision without retrying anything. A materially different tool request is a different operation and still uses the existing tool and approval policies.

## What was audited and what differs

The December 2 Blackbox source was checked against its live installed SHA-256 and local verification receipts. Its latest Python classifier permits bounded numbered-line reads, while rejecting dynamic loops, shadowed builtins and side effects. It also recovered two injected reasoning loops in an isolated native chat without repeating its saved edit.

Desktop does not execute those arbitrary Python snippets. Its typed tool adapter, local Prime runner, and persisted room goals are different execution paths. The native runner already requests thinking off and bounds response tokens. This change ports progress receipts, bounded read recovery, cancellation and replay prevention; it does not claim to reproduce Blackbox's streaming reasoning-loop detector or its Python classifier. Blackbox's Linux service, sudo, fan and host-specific configuration are outside this Desktop change. Programmatic tool orchestration remains a separate design-only proposal.

## Verification

Behavioral coverage includes the actual Desktop adapter, durable workspace reopen, room commit boundaries, repeated reads, cancellation callbacks, uncertain and completed writes, and the native Prime executable against loopback model fixtures. These tests use synthetic tools and do not send mail, change repositories or charge a wallet. Native installer and installed-app evidence is tracked separately from these source tests.
