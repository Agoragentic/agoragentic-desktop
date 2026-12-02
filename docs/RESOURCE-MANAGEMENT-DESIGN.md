# Desktop resource-management prototype

Status: isolated first integration slice on `codex/desktop-resource-management` at base `83e56696`. It is not part of Desktop 0.19.9 and makes no claim about released behavior. The slice wires main-process telemetry, local-engine idle observation, and a Models-page status hint only; background admission remains unshipped.

## What exists today

`src/hardware.cjs:66-123` already produces RAM and GPU snapshots, but Windows discovery launches PowerShell/CIM plus the Vulkan device lister (`87-103`). That is appropriate for setup/explicit hardware checks, not a five-second hot loop. `src/engine.cjs:146-167` queries llama.cpp `/slots` and treats an unknown/malformed answer as busy; `:177-204` serializes idle unload/connect operations and rechecks generation, child identity, connection identity, and age before unloading. `src/main.cjs:287-291` already requests idle unloads for the Talk and Work engines. `src/model-lanes.cjs:50` receives hardware data for routing, but it is not a global admission controller. Schedules, rooms, autopilot, and connector/tool work currently have separate lifecycles.

The policy in `src/resource-manager.cjs` is deliberately an orchestration policy. The first slice now supplies it from `src/resource-telemetry.cjs` in the main process and registers the existing Work and Talk engines for advisory idle sweeps. It still never reads renderer state for admission, kills a child, cancels a tool, changes another application, changes fans, or calls a cloud provider.

## Policy

- Fresh sample age: 15 seconds; telemetry read timeout: 1.5 seconds. A timed-out or stopped read receives an `AbortSignal`; if a native reader ignores it, the reader remains tracked until it settles and no replacement probe starts meanwhile.
- Normal/constrained/critical thresholds use the lowest reported RAM/GPU ratio: 20% and 10%.
- Recovery uses a 30% ratio plus a 30-second dwell, preventing oscillation.
- Unknown/stale/failed telemetry blocks new background work. A user-requested foreground turn is not interrupted or rejected by this policy.
- Idle unload is advisory through a caller callback. It requires `activeCount() === 0`, serializes concurrent sweeps, and is one-shot until the resource is touched again. Under constrained/critical telemetry the first slice requests a 1-second idle threshold, but the engine callback still performs its own final active-work/generation check. The existing `modelIdleMinutes=0` (“Always”) setting disables that pressure-triggered unload request.
- A model fallback is returned only when the caller supplies a required-memory estimate and the latest sample proves fit. CPU fallbacks may target RAM only; GPU fallbacks may target a named GPU. A user-pinned model is never changed.

This is a guard against starting more work, not a promise that a model’s true allocation will fit. Measurements can be incomplete, shared memory is platform-specific, and the controller must fail closed when evidence is stale.

## First slice and next wiring

1. **Main process telemetry (implemented).** `src/resource-telemetry.cjs` samples `os.freemem()`/`os.totalmem()` cheaply on the manager cadence and refreshes the existing platform GPU probe at a slower bounded cadence. Windows Vulkan free-memory rows and Apple unified-memory estimates are retained only when actually reported; failed/unknown probes do not become zero VRAM. `AdapterRAM` remains capacity metadata, not free VRAM.
2. **Engine adapter (implemented for the local Work/Talk lanes).** The existing engines are registered as resources, touched at local request/connect boundaries, and unloaded only through serialized `engine.unloadIfIdle`; no raw process kill is introduced. The engine's own `/slots`, child, connection, generation, and age guards remain authoritative.
3. **Model lanes.** Before starting a background lane, call `begin(id, "background")`; finish with `end(id)`. A user-selected foreground chat remains admitted. Apply `fallback()` only at a new model-selection boundary, with catalog memory requirements and an explicit user-pinned flag.
4. **Rooms, schedules, autopilot, and connectors.** Treat scheduled scans, room work, autopilot, and connector reads as background admissions. Preserve their existing approval, receipt, cancellation, and restart semantics; a denied admission should remain queued/paused with a truthful reason, not become a success or cancellation receipt.
5. **UI.** Render the main-process level and timestamp as a status hint only. Do not let cached UI hardware data make admission decisions. Expose a default-off setting for “pause background work under pressure”; keep model-pinned choices explicit.

## Existing upstream facilities and limits

Electron’s main-process `powerMonitor` exposes battery, thermal-state, and CPU speed-limit events and explicitly suggests reducing expensive computation on thermal pressure. It does not provide a cross-platform free-VRAM API. Node’s stable `os.freemem()`/`os.totalmem()` are suitable for cheap host-memory sampling.

The upstream llama.cpp server documents `--sleep-idle-seconds`, `--models-max`, and `--models-memory-margin`, including LRU unloading of idle models and per-device memory margins. Its README also says host CPU memory is assumed unlimited and that memory limits have no effect on builds without GPU devices. Those facilities are useful only after verifying the bundled engine’s actual version and supported flags; this prototype does not assume the shipped binary has the current upstream feature set.

## Qualification and gaps

`tests/resource-manager.test.cjs` covers fresh/stale/failed/hung telemetry, strict null handling, hysteresis, background admission, foreground preservation, serialized/one-shot/pressure idle unload, RAM-only CPU fallback, GPU-sensitive fit, pinned-model preservation, and observer-failure isolation. `tests/resource-telemetry.test.cjs` covers the main-process bridge, cached real GPU fields, unknown/timed-out GPU probes, in-flight fencing, and coalesced stop behavior. The focused resource, telemetry, and model-lane suites pass 29 tests; `node --check` and `git diff --check` pass.

Not yet covered: actual bundled llama.cpp `/slots` behavior under the new manager, queue persistence, background admission integration, Windows/macOS packaging, or a full-room/schedule/autopilot rehearsal. The GPU path uses the existing bounded hardware probe and cached evidence; no continuous full hardware inventory is performed. No performance claim is made for production; only the controller/bridge’s bounded synthetic tests were run.

Primary references:

- https://www.electronjs.org/docs/latest/api/power-monitor
- https://nodejs.org/api/os.html
- https://github.com/ggml-org/llama.cpp/blob/b12818/tools/server/README.md#memory-based-unloading (the packaged release pin)

## Concrete integration map (source-preparation only)

The first integration should be an admission wrapper in the main process, not a
new renderer queue. `main.cjs:220-291` owns both `engine` and `talkEngine`, and
`engine.cjs:146-200` already supplies the two required safety hooks: `/slots`
active-work detection and a serialized `unloadIfIdle()` with child,
connection, generation, and age checks. Register each engine as a resource;
call `touchResource()` immediately before a real model request and in the
completion/failure path. The wrapper must call `engine.unloadIfIdle()` rather
than killing the child. The resource callback remains advisory because the
policy cannot make an arbitrary caller callback atomic; the engine's existing
last-moment guards remain authoritative.

### Admission boundaries

Use one stable work identifier per persisted run and pair every successful
admission with `end()` in `finally`. The existing source has distinct owners:

- Room goals enter through `room-agents.cjs:123-139`, carry an
  `AbortController`, and recover through `resumeGoal()` at `:384`. A denied
  background admission should leave the goal queued/paused with an explicit
  resource reason; it must not become `stopped`, `failed`, or a completed
  receipt. A running foreground/user goal is never revoked by this policy.
- Scans already have a bounded scheduler at `scan-scheduler.cjs:46-50,137-203`:
  at most two active runs, per-run cancellation, persisted `activeRun` and
  `interrupted` restart receipts, and source-permission checks. The admission
  call belongs immediately before `activeRun` is published, with `end()` in the
  existing `finally`; denied work remains waiting for the next tick or explicit
  Run now.
- Chat schedules call their `send` callback through `usage.run("routines", …)`
  (`main.cjs:550-560` and `chat-schedules.cjs:161-196`). The resource gate
  belongs inside that callback before `chat("send", …)`, preserving the existing
  due-time/catch-up receipt. A pressure denial is a retryable/paused outcome,
  not a synthetic assistant response.
- Autopilot has its own single `active` controller and stop semantics
  (`autopilot.cjs:118-257,301-345`). Gate before `runNow` starts model work;
  never abort an already active run. `backgroundAllowed()` at `main.cjs:265-272`
  is only the existing battery/away policy and must not be treated as fresh
  memory evidence.
- Other background callers (`ownerMemory`, proactive upkeep, skills, and
  self-started workflows) currently obtain runners via `runnerForKind()` or
  `runnerForKind("background")` (`main.cjs:423-430,527-533,584-588,1267-1297`).
  Their separate receipts and approval gates must remain intact. Add a small
  admission helper at the caller boundary rather than silently changing
  `runnerForKind()` to reject foreground work or cloud/subscription runners.

### Model selection and fallback

`model-lanes.cjs` and `work-routing.cjs` choose models; the resource manager
should not mutate those selections globally. At a new background-start/model
selection boundary, pass the catalog's required-memory estimate and target kind
to `fallback()`. Preserve an explicit user pin and reject fallback when the
sample is stale, failed, missing capture time, or lacks the relevant RAM/GPU
evidence. CPU fallback checks RAM only; GPU fallback must identify the named
device. Do not switch a cloud/subscription selection into a local model merely
because local headroom is available.

### Freshness, restart, and UI contract

Telemetry must be read in the main process and published as `{level, reason,
capturedAt, checking}`. The renderer may display that snapshot but may not make
admission decisions from cached hardware data. Add a main IPC snapshot action
alongside the existing model-state/status surface; expose only level, bounded
reason, capture time, active foreground/background counts, and whether a probe
is in flight. Do not expose raw CIM output, paths, connector data, or process
environment.

Persisted scans and room goals must retain their current interrupted/queued
restart behavior. A process restart cannot turn an unfinished background run
into success: the scheduler's `activeRun` recovery and the room goal's existing
status checks remain the source of truth. Resource state itself is ephemeral;
restart begins at `unknown`, so no background work is admitted until a fresh
main-process sample succeeds. A foreground request can proceed and can create
the first fresh sample without being rejected by the resource policy.

### Required qualification before wiring

The next source-only implementation should add integration tests with injected
manager/engine adapters, not real model downloads: (1) queued scan/room/
autopilot work is held under stale/critical telemetry and resumes with the
same persisted identity; (2) foreground chat proceeds; (3) cancellation and
restart preserve existing receipts; (4) an engine unload callback observes
newly started work and vetoes; (5) a user-pinned model never changes; and (6)
CPU fallback does not require GPU telemetry. Critical mutants must remove the
freshness gate, bypass the engine's final active check, and convert a denied
run into a success receipt; each mutation must fail the test. Then qualify the
assembled main-process route with synthetic telemetry and mocked model/server
effects. Real GPU telemetry, packaged binaries, queue persistence, renderer
display, and end-to-end room/schedule runs remain separate gates; this document
does not claim any of them are integrated or shipped.
