# Optional account connections

Desktop works without connecting an account. Local chat, agents and files do not require Google sign-in. Connect only the accounts you want to use; each service has its own permissions and available actions.

| App | Connection | Current access |
|---|---|---|
| Google Workspace pilot | Desktop OAuth with PKCE and a loopback callback | Temporary viewer; bounded Gmail/Calendar reads passed on packaged Windows; Drive search has a separate read-access opt-in |
| GitHub | Signed-in GitHub CLI or device sign-in | Selected repositories; separately reviewed actions |
| Notion | Hosted sign-in or an integration token | Reads; appends need insert permission and action approval |
| Outlook, Slack, Linear and other catalog apps | Composio | Depends on the connector and its grant; a user-provided Composio key is configured under Advanced |

## Google Workspace pilot

The publisher project is in Google's **Testing** mode. Only its listed test users can use that client. Users may instead configure their own Desktop OAuth client under **Connections → Technical → Direct account connections**. Public Google verification is not complete. The December 4 packaged Windows pilot returned populated bounded Gmail results and an empty bounded Calendar result. Drive rejected metadata-only authorization with HTTP 403; a source diagnostic identified insufficient scopes. After explicit additional consent, the Windows source app returned five matching file-title records, then cleared the view and disconnected. This is live provider evidence, not final packaged Drive qualification. Live packaged Mac account tests remain pending. These observations do not establish general account access.

After successful sign-in, Gmail and Google Calendar in Prime's setup card show **Connected · viewer only**. The Gmail card's menu offers **Open read-only Workspace**. An account connection acknowledges sign-in; it does not enable profile learning. Disconnecting updates the cards and closes an active viewer.

Select **Start read-only Workspace view**, then explicitly search the chosen service. The viewer bounds each result page, keeps pagination inside its five-minute task, and clears results on close, expiry or navigation. Results are not passed to an agent/model, imported into the workspace, or used for background learning. Provider-requested confirmation is presented in the viewer, bound to that task, and usable once.

Drive searches use file titles. If Google rejects the metadata-only grant, the viewer offers **Enable Drive search in Google** with a separate acknowledgement. This requests `drive.readonly`, which permits seeing and downloading Drive files; Google must grant that additional permission. Normal sign-in never requests it automatically. The viewer continues to request metadata without content snippets and does not download files. Cancelling leaves the previous narrower grant intact. A successful grant is distinct from a successful search; native CI uses synthetic providers, and real-account search qualification is recorded separately.

During this pilot, Google sending, imports, monitoring, schedules and profile learning are unavailable. New learning and profile context exclude historical Google source records too. No migration erases saved source records; ordinary profile refresh can replace derived profile entries using the remaining eligible sources. These controls are specific to the Google pilot, not a blanket guarantee about every connector or historical workspace data.

Disconnect removes the local grant and attempts revocation at Google. If revocation cannot be confirmed, the UI reports that separately; users can also remove Desktop in their Google Account permissions. An access grant or a successful sign-in does not prove an individual provider request succeeded.

### Publisher configuration

1. Configure a Google project and consent screen; enable the Gmail, Drive and Calendar APIs and their Workspace MCP services. Accept the applicable terms through the project owner.
2. Create an OAuth client of type **Desktop app**, marked for AI-agent use. Normal sign-in requests Gmail read-only (`gmail.readonly`), Drive file metadata (`drive.metadata.readonly`) and Calendar read-only (`calendar.readonly`). Configure `drive.readonly` if offering the separate Drive opt-in. No send scope is requested.
3. Supply `AGORAGENTIC_GOOGLE_CLIENT_ID` and `AGORAGENTIC_GOOGLE_DESKTOP_CLIENT_SECRET` for an isolated publisher test. The installed-app client is public by design, but access/refresh tokens and test credentials must never enter Git or release evidence. Packaged defaults, if supplied, use `agoragentic.oauth.googleClientId` and `googleClientSecret` in the package manifest.
4. In Testing, list the approved test accounts. Public rollout requires Google's applicable verification and accurate privacy disclosures; configuring a client alone is not public approval.
5. Qualify the actual packaged Windows and Mac sign-in, bounded reads, denial, cancellation, expiry and disconnect. Synthetic tests and API discovery alone do not prove authenticated provider access.

## GitHub publisher configuration

Optionally create a GitHub OAuth app with Device flow enabled and configure `agoragentic.oauth.githubClientId`. Users with an already signed-in GitHub CLI can use that route. A connection still requires selecting which repository the agent should use.

## What a connected account enables

A successful sign-in does not expose every upstream service operation to agents. Desktop currently has selected-repository and reviewed-comment workflows for GitHub, and selected-page and reviewed-append workflows for Notion. Managed Outlook, Slack, Discord, Linear, Figma, Canva and Calendly provide narrower previews or metadata reads depending on the provider. Granola, Higgsfield and fal.ai currently support authorization without a general read or generation workflow.

Custom MCP servers have their own tool discovery, permissions and receipts. Their capabilities depend on the server and do not qualify the managed catalog's tools. Provider account types, scopes and revoked permissions can also affect availability. Test connection, selected-source read, approved action and recovery separately before relying on an unattended workflow.

## Help

Use **Settings → About → Email support** or [support@agoragentic.com](mailto:support@agoragentic.com). Include the app version and a description of the failure. Do not email access tokens, passwords or wallet recovery phrases.
