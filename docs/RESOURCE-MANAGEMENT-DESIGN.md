# Dynamic resource management

This is an unreleased local prototype based on Desktop 0.19.9. It is not included in the public 0.19.9 installers and is not a complete multitasking guarantee.

## Approach

Keep the existing llama.cpp engine and add a Desktop coordinator. Model files remain on disk; the coordinator releases an idle model's running process and reloads it when needed. Conversation history, plans, approvals and receipts remain in the workspace.

The bundled llama.cpp version, b12818, already offers idle sleep and a router that can reserve GPU memory and unload idle models. However, that router assumes unlimited host RAM and can attempt loading a model even when it does not fit. Desktop therefore still needs host-memory checks, agent lifetimes and scheduling policy. A second inference service is unnecessary for this first implementation.

## Implemented components

- `src/resource-telemetry.cjs` supplies cheap main-process RAM samples. The existing GPU hardware probe runs separately, with a timeout and coalescing, rather than on every UI action or memory tick.
- `src/resource-manager.cjs` classifies pressure, tracks work, coordinates cancellable background admission and requests idle unloads.
- `src/resource-plan.cjs` adds host-owned immutable per-request plans and bounded reservations. Plans identify backend/device, RAM/GPU requirements, reserve, unified-memory mode and model key; remote plans bypass local memory, CPU plans use RAM only, and Vulkan plans require fresh evidence for the selected device.
- `src/engine.cjs` owns the final unload decision. Active-turn leases, generation/connection checks and llama.cpp slot checks protect ongoing work, including long tool waits between model requests.
- `src/main.cjs`, chat and room runners connect those leases to local execution. Reused runners obtain a current connection rather than retaining an endpoint that may have been unloaded.
- The Models page shows the main-process resource status. The renderer does not decide whether a job may run.

Foreground chat and setup retain access. Autonomous local-model work waits when the relevant memory evidence is constrained, critical or unknown. Waiting is checked in short slices and responds to caller cancellation and app shutdown. Existing idle preferences remain authoritative under normal conditions; `Always` disables the resource manager's idle unloads. Pressure can shorten the idle delay, but cannot terminate an active turn.

The policy uses 20%/10% available-memory thresholds, with recovery above 30% for 30 seconds. These are headroom heuristics, not a prediction of the next model's complete allocation. Pressure handling does not change other applications, fan controls, model files or provider credentials. It does not silently switch to a paid cloud model.

## Measurement limits

RAM is sampled using Node's operating-system memory APIs. RAM and GPU capture timestamps are carried separately; stale GPU evidence cannot authorize a new GPU plan merely because the RAM sample is fresh. GPU figures are best-effort driver-reported estimates from the existing hardware probe, cached separately for up to 60 seconds. They are not an authoritative system-wide VRAM counter. The pinned Vulkan backend uses the driver's memory-budget extension when available and falls back to heap capacity otherwise. Malformed free/total values are rejected locally.

The policy and UI must distinguish missing data from zero available memory. CPU-only work should use RAM evidence; GPU work must not inherit a RAM-only decision from a different runner. Mixed-device targeting and macOS unified memory need platform-specific validation before release.

Current request targeting recognizes the bundled CPU starter. Downloaded/library models use a conservative RAM-and-GPU gate before loading. A library model that would fall back to CPU can therefore remain waiting on a CPU-only machine or when GPU evidence is missing. Per-request backend planning must replace that conservative fallback before this is shipped broadly.

The plan coordinator is the intended replacement boundary: model-library planning supplies the immutable plan, callers acquire a cancellable lease, recheck it immediately before load, commit only after the host reaches the engine boundary, and release in `finally`. Reservations coordinate Desktop-owned work only; they cannot reserve memory against games, editors or other processes. Host-owned resident evidence may avoid double charging, but renderer-provided evidence is not trusted.

## What this prototype does not establish

- Full durable queue and waiting-receipt integration for scans, autopilot and connector-only side effects. Gating their eventual local-model call does not prove every earlier background action is paused.
- A memory allocation guarantee, per-process GPU quotas, live eviction during generation, or automatic migration of an in-flight model to CPU.
- Automatic fallback to a smaller model. The manager has a tested fit-policy helper, but fallback selection is not wired into the production runner path.
- Throttling Codex, Claude Code, Ollama or other externally managed runtimes.
- Windows/Mac packaged acceptance, a public release, or performance under a user's actual game, editor or video workload.

Before shipping, complete the selected persistent scheduler route, show an explicit waiting-for-memory state in chat, test restart/cancellation with the same job identity, and qualify the packaged Windows and Mac applications under representative competing load. Resource waits must never produce a false completion receipt or repeat an approved side effect.

## Evidence

Tests cover telemetry freshness/failure, malformed values, recovery, cancellation/shutdown, idle-unload serialization, active-turn protection, connection reuse and foreground/background distinction. Independent review and targeted guard mutations are required on the final source revision; passing component tests alone does not qualify a packaged product.

Private source tests on D also ran the included tiny model on CPU and Vulkan. Under synthetic pressure, the model unloaded, reconnected and produced another real reply. The NVIDIA test explicitly selected Vulkan1 on the RTX 4080 Laptop GPU and observed 25/25 offloaded layers. Global `nvidia-smi` readings moved from 569 MiB used while loaded to 44 MiB after unload and back to 569 MiB on reload. Those are whole-GPU readings during a small test, not sole-process attribution, a RAM-savings measurement or a general benchmark.

The public 0.19.9 release was independently built and accepted before this prototype. Its successful release tests do not qualify these additional changes.

## Primary sources

- [Pinned llama.cpp memory-based unloading](https://github.com/ggml-org/llama.cpp/blob/b12818/tools/server/README.md#memory-based-unloading)
- [Pinned Vulkan memory query](https://github.com/ggml-org/llama.cpp/blob/b12818/ggml/src/ggml-vulkan/ggml-vulkan.cpp)
- [Node operating-system memory APIs](https://nodejs.org/api/os.html)
- [Electron power and thermal events](https://www.electronjs.org/docs/latest/api/power-monitor)
