# One-click sign-in for connectors

People connect Gmail, Google Calendar, Google Drive, GitHub and Notion by pressing **Connect** and signing in in their browser. Nobody pastes a key. Two of these need a one-time step from you, the publisher, before you build.

| App | How it connects | What you set up once |
|---|---|---|
| Gmail, Google Calendar, Google Drive | Google sign-in (OAuth with PKCE and a loopback address on the user's PC) | A Google OAuth client of type **Desktop app** |
| GitHub | The GitHub CLI that ships with Desktop, or GitHub's device sign-in | Optional: a GitHub OAuth app, for people without the CLI |
| Notion | Notion's own hosted sign-in | Nothing |
| Other apps (Outlook, Teams, Slack, Linear, …) | Composio | A Composio project key, which people add themselves under Advanced |

## Google (once)

1. In Google Cloud Console, create a project, enable the **Gmail API**, **Google Drive API** and **Google Calendar API**, and fill in the OAuth consent screen. Desktop asks for: Gmail read and send, Drive file names, and Calendar read.
2. Under **Credentials → Create credentials → OAuth client ID**, choose **Desktop app**.
3. Put its ID and secret in `package.json`:

   ```json
   "agoragentic": { "oauth": { "googleClientId": "…apps.googleusercontent.com", "googleClientSecret": "…", "githubClientId": "" } }
   ```

   A Desktop app client's secret isn't confidential (Google treats installed-app clients as public), so it can ship inside the app.
4. While the consent screen is in **Testing**, only the test users you list can sign in. To open it to everyone, submit the app for Google's verification. Gmail and Calendar access counts as a sensitive or restricted scope.

## GitHub (optional)

Create an OAuth app on GitHub, enable **Device flow**, and put its client ID in `githubClientId`. People who already have the GitHub CLI signed in don't need it.

Anyone can still bring their own client, under Connectors → Technical → Direct account connections.
