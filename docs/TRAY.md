# Desktop tray and menu bar

Installed Desktop 0.19.4 adds a native Windows tray menu and macOS menu-bar menu.
Click the orange Agoragentic icon to open the menu, then choose **Open Agoragentic
Desktop** to return to the workspace. Double-click also opens it.

- **Running locally** reports this app's activity: Idle, Working, or Needs attention.
  It is not an assertion that external accounts or peers are connected.
- **Connections…** opens the existing connection setup and status page. Repair or
  reauthenticate the affected connection there; this does not replace saved pairings.
- **Prevent sleep until quit** holds a session-only sleep blocker, including while idle.
- **Keep awake while agents work** is a saved preference. It releases the blocker
  when work finishes, unless the session override is still on. These controls prevent
  system sleep, not display dimming; closing a laptop lid may still suspend the OS.
- **Keep working when window closes** is the existing saved background preference.
  It is not enabled automatically. On Windows it keeps the tray and agents running
  after closing the workspace. macOS retains its standard close-window behavior.
- **Show Logs** opens the local logs folder beside the workspace data. The bounded
  lifecycle log records status counts and sleep state, not chat messages or secrets.
- **Save Diagnostics…** lets you choose a local JSON file, defaulting to the workspace
  drive. It includes versions, hardware, model configuration and workspace counts.
  Raw startup errors, chats, record contents, keys and tokens are excluded. No upload
  service is configured, so this action does not transmit diagnostics.
- **Restart to Update** appears when a verified update is ready. It uses the existing
  updater, which waits for active agent work before restarting.
- **Quit Agoragentic Desktop** stops the app, removes its tray icon and releases its
  sleep blocker. The session override starts off after restarting; saved preferences remain.

Validation commands: `node --test`, `node scripts/check-tray-guards.cjs`, and
`node scripts/smoke-tray.cjs <installed executable>`. The smoke uses a separate
workspace and loopback model fixture. It exercises actual native menu callbacks,
power blocking, chat activity, close/reopen, diagnostics and restart persistence.
It does not send mail, contact a peer, or upload diagnostics.
