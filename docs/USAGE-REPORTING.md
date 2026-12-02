# Optional basic usage reporting

Basic usage reporting is **off by default**, for new and existing installations. The choice is independent of connected accounts, local models, diagnostics, and permission to learn from your selected sources. You can use Desktop without enabling it.

Open **Settings → Privacy & data → Help improve Agoragentic**, or the same card in Quick setup. **Preview the report** shows the fields before you choose. No reporting ID is created until you enable **Share basic app usage**.

## The report

The app sends only these fields to `https://agoragentic.com/api/v1/desktop-analytics/activity`:

| Field | Purpose |
| --- | --- |
| `consentVersion` | The disclosure version you agreed to. |
| `installationId` | A random ID created for this reporting choice; separate from your account and hardware. |
| `day` | The UTC day of active use. |
| `version` | The Desktop version. |
| `platform` | Windows (`win32`) or macOS (`darwin`). |
| `arch` | CPU architecture (`x64` or `arm64`). |
| `event` | Always `active_day`. |

There are no chats, prompts, filenames, file paths, connector content, account names, credentials, wallet addresses, model selections or hardware serial numbers in the report. This option does not enable model training on your content.

Desktop attempts a report while its window is visible and focused, the screen is unlocked, and the computer has been used in the last minute. It sends at most one accepted report per UTC day for the current reporting ID. A transient failure has a bounded retry delay. Background agent activity alone does not count as active use. Development and automated test launches suppress reporting.

## Turning reporting off

Turning the switch off cancels an in-flight request where possible, stops future reports, and clears the local reporting ID and pending state. It cannot recall a request that the server has already received. Enabling it again creates a new ID; earlier activity is not replayed.

The server stores a hash of the reporting ID with the daily record for up to 30 days and aggregate counts for up to 365 days. The reporting database does not store IP addresses, user-agent strings or the raw ID. Normal network infrastructure can still observe connection information; these reports are pseudonymous, not a promise of anonymity.

## What the counts mean

The owner report distinguishes website **downloads started** from **opted-in active installations**. A website redirect does not prove a completed download, installation or new customer. The count excludes known bot, test, prefetch, range and HEAD requests, but cannot prove every other request came from a human.

Active-installation counts cover only people who opted in. Reinstalling or re-enabling reporting can create a new ID, while several people sharing one profile can share an ID. These counts are not total users, paid customers or verified retention for the entire user base. Installer updates use a separate route and do not inflate website download starts.

The server, migration, retention handling and owner dashboard are maintained in Agent Marketplace. The Desktop code is in `src/usage-reporting.cjs`; local verification uses an isolated profile and a test collector, never production telemetry.
