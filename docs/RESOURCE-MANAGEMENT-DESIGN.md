# Desktop resource-management prototype

Status: isolated, source-only prototype on `codex/desktop-resource-management` at base `83e56696`. It is not wired into Desktop 0.19.9 and makes no claim about released behavior.

## What exists today

`src/hardware.cjs:66-123` already produces RAM and GPU snapshots, but Windows discovery launches PowerShell/CIM plus the Vulkan device lister (`87-103`). That is appropriate for setup/explicit hardware checks, not a five-second hot loop. `src/engine.cjs:146-167` queries llama.cpp `/slots` and treats an unknown/malformed answer as busy; `:177-204` serializes idle unload/connect operations and rechecks generation, child identity, connection identity, and age before unloading. `src/main.cjs:287-291` already requests idle unloads for the Talk and Work engines. `src/model-lanes.cjs:50` receives hardware data for routing, but it is not a global admission controller. Schedules, rooms, autopilot, and connector/tool work currently have separate lifecycles.

The prototype in `src/resource-manager.cjs` is deliberately an orchestration policy only. It requires a fresh main-process snapshot with `capturedAt`; it never reads renderer state, kills a child, cancels a tool, changes another application, changes fans, or calls a cloud provider.

## Policy

- Fresh sample age: 15 seconds; telemetry read timeout: 1.5 seconds. A timed-out or stopped read receives an `AbortSignal`; if a native reader ignores it, the reader remains tracked until it settles and no replacement probe starts meanwhile.
- Normal/constrained/critical thresholds use the lowest reported RAM/GPU ratio: 20% and 10%.
- Recovery uses a 30% ratio plus a 30-second dwell, preventing oscillation.
- Unknown/stale/failed telemetry blocks new background work. A user-requested foreground turn is not interrupted or rejected by this policy.
- Idle unload is advisory through a caller callback. It requires `activeCount() === 0`, serializes concurrent sweeps, and is one-shot until the resource is touched again. The callback must perform its own final active-work/generation check and return `false` if work began during the handoff; the controller reports no unload in that case.
- A model fallback is returned only when the caller supplies a required-memory estimate and the latest sample proves fit. CPU fallbacks may target RAM only; GPU fallbacks may target a named GPU. A user-pinned model is never changed.

This is a guard against starting more work, not a promise that a model’s true allocation will fit. Measurements can be incomplete, shared memory is platform-specific, and the controller must fail closed when evidence is stale.

## Recommended wiring (not implemented here)

1. **Main process telemetry.** Add a main-owned reader that samples `os.freemem()`/`os.totalmem()` cheaply every five seconds and tags each sample with a monotonic/absolute capture time. Keep the existing full `inspectHardware()` path for setup and explicit refresh. Refresh GPU data only on startup, model change, or a slower pressure-triggered cadence; Windows `AdapterRAM` is capacity metadata, not free VRAM.
2. **Engine adapter.** Register the Talk and Work engines as resources. Their `activeCount` should use the existing `/slots` guard and current request ownership. Call `touch` at real request start/completion. Delegate idle unload to the existing serialized `engine.unloadIfIdle`, never to a raw process kill. That engine callback currently has its own child/connection/generation freshness guards; the resource policy cannot make an arbitrary callback atomic, so integration must preserve and rely on those guards.
3. **Model lanes.** Before starting a background lane, call `begin(id, "background")`; finish with `end(id)`. A user-selected foreground chat remains admitted. Apply `fallback()` only at a new model-selection boundary, with catalog memory requirements and an explicit user-pinned flag.
4. **Rooms, schedules, autopilot, and connectors.** Treat scheduled scans, room work, autopilot, and connector reads as background admissions. Preserve their existing approval, receipt, cancellation, and restart semantics; a denied admission should remain queued/paused with a truthful reason, not become a success or cancellation receipt.
5. **UI.** Render the main-process level and timestamp as a status hint only. Do not let cached UI hardware data make admission decisions. Expose a default-off setting for “pause background work under pressure”; keep model-pinned choices explicit.

## Existing upstream facilities and limits

Electron’s main-process `powerMonitor` exposes battery, thermal-state, and CPU speed-limit events and explicitly suggests reducing expensive computation on thermal pressure. It does not provide a cross-platform free-VRAM API. Node’s stable `os.freemem()`/`os.totalmem()` are suitable for cheap host-memory sampling.

The upstream llama.cpp server documents `--sleep-idle-seconds`, `--models-max`, and `--models-memory-margin`, including LRU unloading of idle models and per-device memory margins. Its README also says host CPU memory is assumed unlimited and that memory limits have no effect on builds without GPU devices. Those facilities are useful only after verifying the bundled engine’s actual version and supported flags; this prototype does not assume the shipped binary has the current upstream feature set.

## Qualification and gaps

`tests/resource-manager.test.cjs` covers fresh/stale/failed/hung telemetry, strict null handling, hysteresis, background admission, foreground preservation, serialized/one-shot idle unload, RAM-only CPU fallback, GPU-sensitive fit, and pinned-model preservation. Nine tests pass with `node --test`; `node --check` and `git diff --check` pass.

Not yet covered: integration with `main.cjs`, actual bundled llama.cpp `/slots`, real GPU telemetry, queue persistence, renderer display, Windows/macOS packaging, or a full-room/schedule/autopilot rehearsal. No performance claim is made for production; only the controller’s bounded synthetic tests were run.

Primary references:

- https://www.electronjs.org/docs/latest/api/power-monitor
- https://nodejs.org/api/os.html
- https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md
