# Agoragentic Prime goal sidecar

This is a local JSONL process, not a shell runner. The desktop owns model/tool
callbacks and sends typed turn and child receipts; the sidecar owns the bounded
goal lifecycle and durable-in-host status contract.

Build on D: (the default Cargo target is under this directory):

```powershell
cargo build --manifest-path .\prime-sidecar\Cargo.toml
```

Commands are one JSON object per line:

- `start {goal,max_steps?,max_tokens?,timeout_ms?}` → `started`
- `turn {run_id,token_delta,terminal}` → `turn_recorded`; terminal evidence completes, otherwise the strict step/token/time caps stop the run
- `checkpoint {run_id,summary}` → `checkpointed`
- `child_result {run_id,id,status,exit_code?,summary}` → `child_recorded`
- `status {run_id}` → `status`
- `stop {run_id}` → `stopped` with exit code 130

The sidecar does not call an LLM, execute arbitrary commands, read secrets, or
spawn child processes. That is deliberate: those capabilities remain typed,
audited desktop operations. See `audit/SOURCE.json` for the upstream pin and
the exact boundary between embedded Prime accounting and the desktop host.
