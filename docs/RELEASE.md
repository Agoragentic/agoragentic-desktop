# Agoragentic Desktop 0.19.7

Agoragentic Desktop 0.19.7 preserves your selected Windows installation folder when an older installed copy updates and restarts. The installer no longer adds another application folder inside an existing custom location.

Prime agents now save tool progress in personal chats and rooms. Interrupted or uncertain operations remain held across restarts; completed writes stay protected until their chat reply or room contribution is saved. Receipts let you confirm a verified outcome without automatically retrying the action. The watchdog requests cancellation of tool callbacks, and host-classified reads have one bounded recovery attempt. See [Prime recovery](PRIME-RECOVERY.md) for the scope and limits of these Blackbox-inspired improvements.

This release includes the local tray controls, clearer update status, and restart-after-work flow. Native upgrade checks require the expected installed version, one relaunch, preserved chat, and an observed successful Windows installer exit before stable promotion. Updater lab builds use separate folders, application identity and shortcuts.

Fresh installs open in light mode. Existing Light, Dark, or Match system preferences are preserved.

This note describes the release contents. Promotion is performed only after the protected native upgrade matrix and receipt checks complete.
