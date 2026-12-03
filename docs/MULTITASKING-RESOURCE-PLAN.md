# Multitasking resource control: design review

December 2, 2026. This is a plan and independent review of the unshipped prototype at `5c00b323681e104a779febe87518d2ddea415bb5`, not a claim that the public 0.19.9 release contains these changes.

## Decision

Retain the process-local coordinator around the existing llama.cpp engine. A second inference daemon does not solve Desktop's agent priority, approval, persistence, host-RAM or model-choice problems. The current prototype is useful but incomplete. Dynamic monitoring alone is not the best complete design: combine predictive fit checks, bounded reservations, priority scheduling, explicit fallback and safe release of idle allocations.

No design can guarantee uninterrupted local inference while unrelated applications consume all physical RAM/VRAM. The correct behavior is a visible reduction in model size/speed or a persistent wait, not a fabricated completion or terminating another application. Remote inference is an option only when the user has already configured and permitted it.

## Fix the current gaps first

1. **Separate sensor timestamps.** The current combined snapshot receives a new RAM timestamp while GPU observations can be up to 60 seconds old. Carry RAM/GPU capture times independently; require fresh selected-device evidence at admission and immediately before load. Never reinterpret unknown memory as zero or as fresh capacity.
2. **Use the selected backend and device.** Feed the immutable result of model planning into admission: backend, device identity, model/projector/context requirements, reserve and sensor age. Do not gate an unused Intel GPU when NVIDIA was selected. CPU-only work needs RAM evidence; remote-server inference must not wait for local GPU memory.
3. **Reserve expected allocations before load.** Replace provider-level `ram`/`all` classifications with the actual model plan. Account for weights, KV/context, projector and runtime overhead, with configurable application headroom. Treat Apple unified memory as one physical pool. Reservations coordinate Desktop's own workers; they cannot reserve memory against arbitrary external applications.
4. **Keep a durable waiting state.** Bind the queue to existing room/scan job identities. Display waiting reason, selected model, last sample and next retry in chat. Restart and cancellation must preserve the same job and receipts without replaying completed writes.
5. **Provide bounded fallback.** After fresh planning, try an already installed and tested smaller model or CPU placement only when that route fits and is allowed. CPU fallback uses RAM and can worsen RAM pressure. Report the actual model/backend used. Never silently select a paid account or send local data externally.

## Stronger operating policy

- Prioritize interactive work over background scans without bypassing hard fit limits. A foreground request that cannot fit should show choices instead of immediately loading an oversized model.
- Bound concurrent local model work and CPU threads. Keep unrelated agents queued rather than loading several competing models or repeatedly swapping between them.
- Maintain enough spare capacity for ordinary multitasking. Use driver/OS memory budgets as estimates, combine them with observed allocation peaks, and tighten reserves after an allocation failure.
- Unload idle models under pressure; load the vision component on demand if measured reload costs are acceptable. Preserve conversation history on disk.
- Never evict during generation or an uncheckpointed critical step. Future release during a long tool wait requires a checkpoint and fresh model connection at the next inference boundary; the current prototype deliberately keeps its full-turn lease as the simpler safety rule.
- Use hysteresis and minimum residency so fluctuating memory readings do not cause repeated unload/reload cycles.
- Show the policy and actual waiting/fallback state to the user. Offer a simple multitasking mode rather than exposing backend flags.

## Qualification before shipping

Test the real plan → admission → connection → inference/tool boundary → receipt path. Cover competing CPU/GPU load, stale/missing telemetry, CPU-only hosts, selected-device identity, unified-memory Macs, external inference, OOM, cancellation, restart, and already-approved writes. Use bounded synthetic load first, then representative native Windows/Mac workloads. Confirm actual model process exit and real RAM/VRAM recovery; do not equate an idle flag with released memory.

The independent review passed 30 focused existing component tests but identified the gaps above. Passing those tests is not product qualification. The Liquid evaluation separately showed real process unload returning NVIDIA-wide usage to its initial level; it did not exercise this resource coordinator or a demanding competing game/editor workload.

## Primary references

- [Pinned llama.cpp router and unloading behavior](https://github.com/ggml-org/llama.cpp/blob/b12818/tools/server/README.md#memory-based-unloading): useful engine primitives, but the router treats host RAM as unlimited.
- [Khronos memory budget guidance](https://registry.khronos.org/vulkan/specs/latest/man/html/VkPhysicalDeviceMemoryBudgetPropertiesEXT.html): budgets vary with system load and are guidelines.
- [Windows video-memory budget](https://learn.microsoft.com/en-us/windows/win32/api/dxgi1_4/ns-dxgi1_4-dxgi_query_video_memory_info).
- [Apple recommended working set](https://developer.apple.com/documentation/metal/mtldevice/recommendedmaxworkingsetsize): an approximation, not a reservation against other applications.
