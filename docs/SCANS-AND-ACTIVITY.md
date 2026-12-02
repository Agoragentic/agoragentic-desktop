# Source scans, schedules and activity

Ask an agent to **monitor the news**, **watch a website**, or **check news every hour**. Desktop opens a scan proposal in that chat before any background work starts.

1. Choose public HTTPS pages or specific web search queries, one per line (up to eight).
2. Choose an interval between 15 minutes and 24 hours. The default hour is a suggestion, not an automatically enabled schedule.
3. Select **Save & start**. Desktop saves the job and performs the first check. Its receipt becomes the baseline for later comparisons.

Scans read only the chosen pages and bounded search results. Page comparisons detect changes to readable page text; search comparisons detect new URLs and changed result titles/snippets. They do not scan the entire internet or independently verify that a news claim is true. Search uses the configured Web search provider, whose charges and rate limits may apply. A deterministic scan does not need to wake a local language model.

The chat shows which source is being checked, its result or failure, and the next check. A partial or failed scan is never presented as a successful check. **Run now**, **Pause**, and **Settings → Schedules** control saved scans. Ask “Are you doing anything right now?” for the host's recorded scan status instead of a model's guess.

Jobs, baselines, receipts and pause choices survive restart. Missed intervals coalesce into one check when Desktop resumes, rather than a burst of old checks. A scan interrupted by restart is marked interrupted and waits for its next interval or a manual retry. An already-issued web request may finish or reach its provider timeout after Pause; no further sources run and its result is not counted as a completed scan.

The scheduler pulses every 30 seconds. Agent scan heartbeats show its last pulse, current scan state, last successful scan and next check. A heartbeat proves the local scheduler is responsive; it does not prove an external source was reached. A pulse older than 90 seconds is stale. This is separate from model inference and other agent tasks.

**Desktop must remain running and the computer awake.** On Windows, enable **Keep working when the window closes** if you want scans to continue in the tray. Sleep, shutdown and quitting Desktop stop checks. No cloud execution is implied.

Existing chat schedules also accept “every 15 minutes”, “every hour” and daily/weekday/weekly calendar schedules. A generic scheduled model response is labelled responded or unverified; a response alone does not prove the requested task happened. Approval rules still apply to scheduled tool actions.

## Tool activity in chat

Prime and Pi calls and Prime room agents report host-observed tool activity before execution and after completion, failure or an approval request. The live panel shows tool names, status, time, elapsed time and bounded web-source information. Room entries include the responsible agent. Recent activity persists after restart; interrupted calls are labelled interrupted and are not automatically replayed.

The trail excludes arbitrary arguments, credentials and raw tool outputs. Detailed source-scan receipts remain in the chat. Tool completion means that operation returned; it is not proof that the overall goal succeeded. External connectors retain their existing approvals. Subscription inference without Desktop tool execution does not manufacture a tool trail.
