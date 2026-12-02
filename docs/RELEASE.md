# Agoragentic Desktop 0.19.8

Agoragentic Desktop 0.19.8 adds optional basic usage reporting in Quick setup and Settings → Privacy & data. It is off by default for both new and existing users. Preview the report before choosing: version, operating system, CPU architecture, UTC day and a random reporting ID. Reports contain no chats, prompts, files, connector content, credentials or wallet addresses. Turning the switch off stops future reports and clears the local reporting ID. See [usage reporting and retention](USAGE-REPORTING.md).

The app counts active use only while its window is visible and focused and the computer is in use. Development and automated test launches suppress reporting. Consent and daily limits survive restart. Packaged Windows and Mac checks exercise the actual switch and restart behavior in an isolated profile.

This release also retains the 0.19.7 Windows update fix: the installer preserves your selected folder rather than nesting another application folder inside it.

Prime agents now save tool progress in personal chats and rooms. Interrupted or uncertain operations remain held across restarts; completed writes stay protected until their chat reply or room contribution is saved. Receipts let you confirm a verified outcome without automatically retrying the action. The watchdog requests cancellation of tool callbacks, and host-classified reads have one bounded recovery attempt. See [Prime recovery](PRIME-RECOVERY.md) for the scope and limits of these Blackbox-inspired improvements.

This release includes the local tray controls, clearer update status, and restart-after-work flow. Native upgrade checks require the expected installed version, one relaunch, preserved chat, and an observed successful Windows installer exit before stable promotion. Updater lab builds use separate folders, application identity and shortcuts.

Fresh installs open in light mode. Existing Light, Dark, or Match system preferences are preserved.

This note describes the release contents. Promotion is performed only after the protected native upgrade matrix and receipt checks complete.
