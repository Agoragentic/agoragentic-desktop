# Agoragentic Desktop 0.19.20

## Game Mode

Settings → Desktop → Game Mode defaults to Automatic. Windows checks for another fullscreen app and sustained 3D, compute or CPU load. On Mac the automatic trigger uses CPU load. Choose On to reserve graphics capacity before starting a game, or Off to disable this feature. The Windows monitor keeps its measurements on this computer.

Active replies finish normally. New built-in local turns use two lower-priority CPU threads. With smaller models allowed, text models over 3 GiB can temporarily use the offline starter. Vision keeps its selected model. Work can take longer and background tasks still wait when memory is tight. External servers and hosted providers keep their own resource policies.

Minimizing pauses portraits immediately. Restoring resumes them when motion is enabled, Game Mode is inactive and power and memory conditions allow.

## Portraits from 0.19.19

All 100 agent portraits now move on their own, with 200 separate idle and working loops. The silent clips are bundled with Desktop and play locally; they do not contact a media service or require a subscription. The original artwork remains available whenever motion is paused or a clip cannot play.

Playback shares decoders between matching portraits and allows at most six active streams, prioritizing working agents. Offscreen portraits and hidden windows stop playback. Reduced motion, the Off preference, Smart power saving and constrained memory restore the still artwork. The refreshed GitHub gallery demonstrates the motion while preserving the parrot hero.

## Models and existing workflows

Quick Setup now recommends **Liquid Fusion VL 2B** when the computer has enough available memory and storage. It verifies the pinned model and vision files, checks a real response, and selects the model only after that check passes. The recommendation leaves memory available for other applications. Existing verified files are reused.

**Qwen2.5 0.5B stays included as the offline, low-memory fallback.** Liquid is a separate setup download, not an addition to the installer. Review its linked LFM license before downloading. Existing users keep their model settings and can choose **Try Liquid Fusion** in chat or open **Settings → Models**. Explicit model choices and approved Slack/Discord model selections are preserved.

## Reliability and qualification

- Setup now rejects responses that fail its instruction check instead of treating any nonempty answer as success. Settings such as UI scale are preserved when setup finishes.
- A suitable, verified local model can handle harder agent work through the existing work-routing controls. Under memory pressure, ordinary text chat can fall back through CPU execution to Qwen. Image requests cannot fall back to a text-only model; pinned Slack and Discord replies wait for their approved model.
- Native release checks exercise Liquid setup, an exact chat reply, model and chat persistence after restart, and the included Qwen fallback on Windows and Apple Silicon. The Mac check requires actual Metal inference.
- A basic reply check is not a general accuracy guarantee. Review agent results and their tool receipts. This release does not claim that a larger model can perform actions without tools, sources, schedules or the necessary approvals.

Google remains optional and in Testing. The existing connection and wallet qualification limits are documented in the [connection guide](CONNECTORS.md) and [wallet preview guide](WALLET_FUNDING_PREVIEW.md).

## Updating

Use **Restart to Update** when Desktop offers this version. Updates preserve the existing workspace; uninstalling is unnecessary. See [reliability and recovery](RELIABILITY-AND-RECOVERY.md) before downgrading or restoring an older build.

Windows remains unsigned. Stable Mac installers use Developer ID signing and notarization. The candidate is not offered as the stable update until native Windows and Mac upgrade acceptance passes.
