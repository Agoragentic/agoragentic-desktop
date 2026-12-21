# Optional account connections

Desktop works without connecting an account. Local chat, agents and files do not require Google sign-in. Connect only the accounts you want to use; each service has its own permissions and available actions.

| App | Connection | Current access |
|---|---|---|
| Google Workspace pilot | Desktop OAuth with PKCE and a loopback callback | Optional five-minute read-only viewer with individual service grants. Production verification is pending. |
| GitHub | Signed-in GitHub CLI or device sign-in | Selected repositories; separately reviewed actions |
| Notion | Hosted sign-in or an integration token | Reads; appends need insert permission and action approval |
| Outlook, Slack, Linear and other catalog apps | Composio | Depends on the connector and its grant; a user-provided Composio key is configured under Advanced |

## Google Workspace pilot

New automatic recovery checkpoints and encrypted workspace exports omit the Google connection. After recovering from one of these backups, reconnect Google if needed. Earlier backups can still contain account records. Disconnecting Google leaves those backups intact.

Desktop blocks Freefall screen tasks while the viewer is opening or displaying data. The block stays until the viewer clears the display. A running task can outlive its approval or a restart. Finish or stop it, then approve a status check for that task. A stop acknowledgement alone does not establish completion. When Desktop cannot identify the task after an interrupted submission or connector removal, it asks you to verify independently that Freefall has stopped. Cancel if you are unsure. Stop any other screen sharing before opening Google, including sessions started directly in another app.

The publisher project is in Google's **Testing** mode. Only its listed test users can use that client. Users may instead configure their own Desktop OAuth client under **Connections → Technical → Direct account connections**. Public Google verification is not complete. Earlier Windows pilot evidence returned bounded Gmail and Calendar results; a subsequent source-app Drive test returned matching file-title records after explicit additional consent. The packaged Mac successor then completed read-only Gmail, Drive-title and Calendar reads, survived one restart, closed its viewer, and disconnected. On Windows 0.19.31 the isolated test user disconnected and the Agoragentic Desktop entry disappeared from Google Account connections. The new per-service consent flow still needs separate live qualification. These observations do not establish unrestricted or general account access.

Choose **Connect** on the service you want. When you add another service, check all the read permissions Google shows for that account. Declining a service keeps its viewer controls hidden. In Prime's setup, only authorized Gmail and Google Calendar services show **Connected · viewer only**. Use **Open read-only Workspace** from a connected Gmail, Google Calendar or Drive card. **Disconnect Google** removes all services on that account and closes the viewer. Local chat works without Google.

Select **Start read-only Workspace view**, then explicitly search the chosen service. The viewer bounds each result page, keeps pagination inside its five-minute task, and clears results on close, expiry or navigation. Results are not passed to an agent/model, imported into the workspace, or used for background learning. Provider-requested confirmation is presented in the viewer, bound to that task, and usable once.

Drive uses the Google Drive API to match the start of file titles in My Drive and files shared with you outside shared drives. The viewer excludes trashed files and requests titles, file IDs, types, modification times and available browser links. The standard metadata-only Google grant supports this search. The viewer displays incomplete pages as reported by Google and lets you load another page when available. The viewer does not request content snippets or download files. The historical Windows source test covered the earlier search route; the packaged Mac test below exercised the current title-prefix route with metadata-only permission.

During this pilot, Google sending, imports, monitoring, schedules and profile learning are unavailable. New learning and profile context exclude historical Google source records too. No migration erases saved source records; ordinary profile refresh can replace derived profile entries using the remaining eligible sources. These controls are specific to the Google pilot, not a blanket guarantee about every connector or historical workspace data.

Disconnect removes the local grant and attempts revocation at Google. If revocation cannot be confirmed, the UI reports that separately; users can also remove Desktop in their Google Account permissions. An access grant or a successful sign-in does not prove an individual provider request succeeded.

### Slack and Discord bot evidence

In **Messaging replies**, a setup read checks the selected channel and skips existing messages. The last successful channel check advances only after Desktop collects the complete history range. A failed attempt or a partial page leaves that time unchanged. An older setup may have no recorded read time until its next successful check. The displayed time is local to the computer.

Bot replies are configured separately from managed account connections. A read does not establish permission to post. Each receipt identifies the source message and channel when known. Earlier setups remain labeled even if the same channel is enabled again. Slack posts in the source thread and Discord posts in the configured channel. **Delivered · answer unverified** means the provider returned a message ID. Review the answer in the channel before relying on it. Acknowledging an uncertain result never retries the post.

### Live qualification notes

The packaged Mac qualification used source `29237f8e0061b3442b7b951764e5a87c3a0e227f`, an isolated profile and a GUI login session. Google remained read-only: bounded Gmail, Drive-title and Calendar reads succeeded before restart; after restart, the recorded live read was Drive-title, while Gmail and Calendar were confirmed only by their connected viewer state. The viewer was closed before disconnect. Google provider revocation was not independently verified. Slack and Discord each delivered one private-channel reply, preserved their receipts through restart, and were stopped with no duplicate observed. The bundled Qwen starter returned `DOKOKOK` instead of the requested exact phrase in the live reply checks; transport and receipt delivery passed, but model-output fidelity failed and the cause is unverified. Do not treat that result as proof of stronger-model reliability.

### Publisher configuration

1. Configure a Google project and consent screen; enable the Gmail, Drive and Calendar APIs and the Gmail and Calendar Workspace MCP services. Accept the applicable terms through the project owner.
2. Create an OAuth client of type **Desktop app**, marked for AI-agent use. Desktop requests identity (openid and email), the selected service and previously granted services for the same client. Gmail uses gmail.readonly, Drive uses drive.metadata.readonly and Calendar uses calendar.events.readonly. Earlier calendar.readonly grants still work. New consent requests the narrower events scope. Desktop requests no send, modify or file-content permission.
3. Supply `AGORAGENTIC_GOOGLE_CLIENT_ID` and `AGORAGENTIC_GOOGLE_DESKTOP_CLIENT_SECRET` for an isolated publisher test. The installed-app client is public by design, but access/refresh tokens and test credentials must never enter Git or release evidence. Stable release builds require the repository variable `DESKTOP_GOOGLE_CLIENT_ID` and Actions secret `DESKTOP_GOOGLE_CLIENT_SECRET` from the same **Desktop app** client. The release configurator embeds this public native client pair in the app manifest. Never use a web client, service account key or user token here. Windows and macOS packaging compare the staged pair with the app archive and verify that a fresh profile offers sign-in without local overrides. Source and preview builds can run without these values, and account sign-in remains optional.
4. In Testing, list the approved test accounts. Public rollout requires Google's applicable verification and accurate privacy disclosures; configuring a client alone is not public approval.
5. Qualify the actual packaged Windows and Mac sign-in, bounded reads, denial, cancellation, expiry and disconnect. Synthetic tests and API discovery alone do not prove authenticated provider access. For messaging gateways, also verify private-channel delivery, restart receipts and no duplicate dispatch; exact response wording depends on the selected model.

## GitHub publisher configuration

Optionally create a GitHub OAuth app with Device flow enabled and configure `agoragentic.oauth.githubClientId`. Users with an already signed-in GitHub CLI can use that route. A connection still requires selecting which repository the agent should use.

## What a connected account enables

Search for an app, an action, or **approval** in Connections. Labels describe each action and its required connection. For example, hosted Notion sign-in is read-only. Appending to a selected page requires a separate integration with insert permission and your approval. The labels do not grant account permissions or give agents access.

| Label | Meaning |
|---|---|
| Supported | The action is available with the required account access. For Google, open the temporary viewer yourself. |
| Supported with approval | Review the proposed action. For example, a GitHub comment also requires write permission on the selected repository. |
| Access required | Connect this Google service before opening its viewer. Access to one service does not enable another. |
| Status unknown | Desktop could not check the connection. Use **Refresh connections** to try again. |
| Sign-in only | You can link the account. Desktop has no data or action tool for this connection. |
| Unavailable | This route cannot perform the action, or a custom tool is off or disconnected. |

The app list shows the last local account check. If Gmail, Calendar or Drive loses access, Desktop removes its viewer shortcut and clears any open Workspace view. A failed connection check keeps unverified actions disabled. It does not establish that access was revoked at the provider. Declining an additional service can leave an earlier permission valid. In that case, only the services confirmed by the current local grant stay available.

For custom MCP tools, the label follows the saved policy. Under **Ask first**, a matching explicit request in chat may already authorize an action. Freefall requires a separate approval every time. You can change the tool policy without changing which agents have access.

A successful sign-in does not expose every upstream service operation to agents. Desktop currently has selected-repository and reviewed-comment workflows for GitHub, and selected-page and reviewed-append workflows for Notion. Managed Outlook, Slack, Discord, Linear, Figma, Canva and Calendly provide narrower previews or metadata reads depending on the provider. Granola, Higgsfield and fal.ai currently support authorization without a general read or generation workflow.

Custom MCP servers have their own tool discovery, permissions and receipts. Their capabilities depend on the server and do not qualify the managed catalog's tools. Provider account types, scopes and revoked permissions can also affect availability. Test connection, selected-source read, approved action and recovery separately before relying on an unattended workflow.

## Help

Use **Settings → About → Email support** or [support@agoragentic.com](mailto:support@agoragentic.com). Include the app version and a description of the failure. Do not email access tokens, passwords or wallet recovery phrases.
