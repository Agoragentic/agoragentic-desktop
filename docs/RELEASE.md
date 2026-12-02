# Agoragentic Desktop 0.19.9

Model choices open immediately with local and API options while optional Codex and Claude checks finish in the background. Setup and the local-model library share one short-lived hardware check; Recheck memory and actual model loading still get fresh readings.

Quick setup now explains the local model recommended for your available GPU memory, RAM and chosen drive. **Download, test & use** verifies the model file, reuses matching files already on disk and checks a real reply before selecting it. The recommendation is the largest fitting model in the built-in catalog, not a benchmark guarantee. The included Qwen2.5 0.5B remains available for a small offline start.

The chat composer has a visible **Change model** button. After a supported larger model passes setup, harder local requests, default room agents, schedules and subagents can use that tested model automatically. Chat records the handoff, and room results retain model attribution through review and revision steps. Explicit agent choices and external provider selections are preserved. Turn automatic routing off under **Settings → Models → Stronger model for agent work**.

News monitoring requests now lead to a concrete scan setup that asks for sources and a cadence. Saved scans have durable schedules, heartbeats, last/next checks and receipts. Agents report observed activity instead of claiming they are monitoring the entire internet. Tool calls have an activity trail in the same chat. Scans require Desktop and the computer to be running. See [scans and activity](SCANS-AND-ACTIVITY.md).

Update from **Settings → About** and choose **Restart to update** when ready; active work finishes first. Install into the existing application folder to preserve your profile. Uninstalling is not necessary. Native acceptance checks upgrade unchanged older installed clients and verify relaunch and preserved chat before stable promotion.

The Windows installer remains unsigned and can trigger Windows security warnings. The stable Apple Silicon Mac build is Developer ID signed and notarized, with Gatekeeper and mounted-installer checks. Both platforms use a signed update manifest and verified downloads.

Optional basic usage reporting is available in Quick setup and Settings → Privacy & data. It is off by default for both new and existing users. Preview the report before choosing: version, operating system, CPU architecture, UTC day and a random reporting ID. Reports contain no chats, prompts, files, connector content, credentials or wallet addresses. Turning the switch off stops future reports and clears the local reporting ID. See [usage reporting and retention](USAGE-REPORTING.md).

The app counts active use only while its window is visible and focused and the computer is in use. Development and automated test launches suppress reporting. Consent and daily limits survive restart. Packaged Windows and Mac checks exercise the actual switch and restart behavior in an isolated profile.

This release also retains the 0.19.7 Windows update fix: the installer preserves your selected folder rather than nesting another application folder inside it.

Prime agents now save tool progress in personal chats and rooms. Interrupted or uncertain operations remain held across restarts; completed writes stay protected until their chat reply or room contribution is saved. Receipts let you confirm a verified outcome without automatically retrying the action. The watchdog requests cancellation of tool callbacks, and host-classified reads have one bounded recovery attempt. See [Prime recovery](PRIME-RECOVERY.md) for the scope and limits of these Blackbox-inspired improvements.

This release includes the local tray controls, clearer update status, and restart-after-work flow. Native upgrade checks require the expected installed version, one relaunch, preserved chat, and an observed successful Windows installer exit before stable promotion. Updater lab builds use separate folders, application identity and shortcuts.

Fresh installs open in light mode. Existing Light, Dark, or Match system preferences are preserved.

This note describes the release contents. Promotion is performed only after the protected native upgrade matrix and receipt checks complete.
