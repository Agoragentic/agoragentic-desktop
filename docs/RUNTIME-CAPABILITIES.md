# Runtime capabilities

The model picker shows what each reply route supports and what Desktop currently knows about its readiness. You can select a configured route while its readiness is unknown. Selecting a model or runtime grants no tool, account, or payment permissions.

The current source-grounded boundaries are:

- **Direct model** is the local conversation mode that sends text directly through the selected model or model server. The route can stream replies and cancel the request. The direct completion does not expose an agent tool loop, tool progress, or approval handling. Configured model servers and downloaded models can still require a connection or load check.
- **Prime Agent** and **Pi** have separate tool loops. Desktop reports installed runner features separately from inference readiness, and leaves features unknown if the runner is missing or has no observation. Prime supports tool progress and approval handling for applicable tools and cancels its runner process. Pi exposes bounded read tools and their progress and cancels the current request.
- **Desktop inference** is the separate custom API or signed-in CLI provider. Its OpenAI-compatible chat-completions route can stream text and cancel the request. With Codex or Claude Code, the Desktop inference route cancels the CLI process. The picker reports whether Desktop has observed CLI sign-in, and a configured API key or endpoint does not establish connectivity.
- **Hosted providers** expose text inference. OpenAI and OpenRouter have a streaming response path. Anthropic and Gemini use their completion paths. A saved key makes a provider selectable while connectivity remains unknown.
- **Codex and Claude subscription inference** use their local CLI for text replies. Desktop exposes neither CLI tools nor streaming in this picker. Codex runs in read-only mode, where its CLI tools and user configuration can still apply. Claude Code runs with built-in tools disabled and an empty MCP configuration. Cancellation targets the CLI process. Sign-in, compatible CLI version, and model discovery have separate checks. External Slack/Discord replies do not use either CLI route.

Main supplies the observations through the existing `chatModels` response. The capability module performs no probing, sign-in, downloads, or authorization. Request and process cancellation describe where Desktop sends the cancellation signal. Providers and descendant processes can have separate lifecycles.
