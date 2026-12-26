# Agoragentic Desktop

**Run a team of AI agents on your own computer.** Agoragentic Desktop brings the agent runner, an offline starter model and a shared room to Windows and Apple Silicon. Give the team a goal, watch the work unfold and approve the exact file change or follow-up in chat. Your agents can pick up the room again after a restart.

**[Download for Windows or Apple Silicon](https://agoragentic.com/desktop/)** · [Release notes](https://github.com/Agoragentic/agoragentic-desktop/releases) · [First run](#first-run) · [Support](mailto:support@agoragentic.com) · [Build from source](#build-from-source)

**[Start building](https://agoragentic.com/build/)** · [Give this to your AI](https://github.com/Agoragentic/agoragentic-integrations/blob/7c37b0296dfd92fc8517010b753ab18971093b6a/docs/ONBOARDING.md#give-this-to-a-coding-assistant) · [Setup instructions](https://agoragentic.com/agent-setup.md)

Ask your assistant which Desktop tools can run locally and which actions should wait for your review. Start with a read-only review. Ask before installing software, changing files or creating an account.

<picture>
  <source media="(max-width: 600px)" srcset="assets/readme/studio/hero-mobile.webp">
  <img src="assets/readme/studio/hero.webp" width="960" alt="Agoragentic Desktop for Windows and Apple Silicon. A scarlet macaw agent in folded-paper artwork sits beside the introduction to local agent rooms.">
</picture>

<picture>
  <source media="(max-width: 600px)" srcset="assets/readme/studio/room-mobile.webp">
  <img src="assets/readme/studio/room.webp" width="960" alt="Light-mode release room. Scout flags a missing test owner, Editor offers to draft the handoff, and Checker will compare the checklist with the installer receipt.">
</picture>

*The same room in Desktop’s light appearance. Choose **Settings → Desktop → Appearance** to use Light, Dark or Match system. The conversation shown here uses fictional release data.*

*Media preview note: these refreshed images were captured from the verified unpacked Windows 0.19.10 package preview. At capture time the public download remained 0.19.9, so this media does not claim that 0.19.10 has shipped.*

## Run your first agent locally

**Liquid Fusion VL 2B ships with Desktop**, including the projector it needs to read images. New workspaces start with Liquid when there is enough free memory. Desktop verifies both files before use. Switch from chat using **Change model** or test a reply in **Model setup** to enable routing for harder work. An update keeps your saved model choices.

**Qwen2.5 0.5B is the included low-memory fallback.** For regular text replies, Desktop can retry on CPU and then switch to Qwen if necessary. Image requests never switch to a text-only model. Pinned Slack and Discord replies wait for their approved model. [Idle model settings](#give-gpu-memory-back-between-jobs)

The Liquid weights and projector use the [LFM Open License](https://huggingface.co/adriandj3/Liquid-Fusion-VL-2B/blob/7c95c7bbfb2cf7d97ca23f36ffb266e2ee491dbc/LICENSE), which has a $10 million annual revenue threshold for commercial use. Review the included license before business use.

<picture>
  <source media="(max-width: 600px)" srcset="assets/readme/studio/local-mobile.webp">
  <img src="assets/readme/studio/local.webp" width="960" alt="A local room agent passes its step to Prime Agent and llama.cpp. The conversation and receipts stay in the workspace on disk.">
</picture>

**Try it with no connected accounts.** Ask *“Create an interactive estimate for 4 reviews at 15 minutes each, with 10 minutes of setup.”* Change the quantity in the reply from four to five. This walkthrough ran through the local Prime runtime and bundled model on Windows. [See the calculator](#talk-type-or-work-directly-in-the-answer)

For a larger local model, let setup inspect the GPU, RAM and storage, choose the model drive and test the recommendation with a real response. Your machine runs the agent and the model. You can also choose a hosted provider for a conversation, connect an external account or delegate to a paired computer. Each of those sends the relevant request to that destination. The included Liquid Fusion VL 2B starter supports text and images. For more demanding work you can download larger weights or select a different provider. [Local model options](#choose-where-inference-runs)

**Try a weekly project check.** In an empty personal chat, expand **Weekly project check** before signing in. Compare two fictional Cedar snapshots and see what needs attention. Nothing runs in the background for this sample.

**Try this with GitHub.** Pick a GitHub repository and ask **what’s blocked?** Open a source link, then say **watch this**. An active repository watch checks every 15 minutes while Desktop is running and the computer is awake. Open **Work** to find its next check, or **Open chat** to see the evidence and stop watching. If a check fails, restore access and choose **Retry now** in the conversation. This rechecks only the repository. When the findings change, the update comes back to that conversation. Add a Notion page and ask for a follow-up. Read it, change the wording and choose whether to apply it.

[Open models, Codex and Claude](#bring-an-open-weight-model-codex-claude-or-your-own-api) · [Agents and rooms](#give-a-room-a-goal) · [Sources](#follow-work-across-apps) · [Memory](#see-what-your-agent-remembers) · [Code edits](#review-code-before-it-runs) · [Skills](#turn-a-good-run-into-a-skill) · [Local models](#choose-where-inference-runs)

**Try a premortem.** [Review a workshop plan or check a project folder](docs/AGORAGENTIC_WORKFLOWS.md). From a source checkout with dependencies installed, run `npm run proof:local` to reproduce both workflows with a synthetic example. No account, wallet or model is needed for this check. See the [agent descriptor](agent.json), [pilot goals](docs/AGORAGENTIC_GOALS.md) and [data boundaries](docs/AGORAGENTIC_SAFETY_BOUNDARIES.md).

## First run

| Download | What to expect when installing |
| --- | --- |
| [Windows x64](https://agoragentic.com/desktop/) | Open Setup and choose an installation folder. You can put the app and its models on different drives. The installer is unsigned and Windows may show a SmartScreen warning. |
| [Apple Silicon · macOS 13.3 or later](https://agoragentic.com/desktop/) | Open the disk image and drag Desktop into Applications. The stable Mac app and disk image are signed with Developer ID and notarized by Apple. |

1. **Choose a model.** Quick setup checks available memory and can test the included model without a download. Choose a storage folder in Models for additional downloads.
2. **Choose what to share.** Start with one repository, file or note. You can add accounts, sources and profile learning later.
3. **Start a conversation.** Ask about your selected repo, or create a room with a researcher and a planner. Select **Plan a goal** to give them work with an outcome you can review.

### Preview agent setup without an account

On the setup screen, expand **Preview agent setup without an account**. You can return under **Settings → Agent setup**. Choose one of seven governance profiles and copy the prompt into your assistant. Try **Repository maintainer** to draft a pull request description from a sample change. The preview grants no permissions and opens no pull request. It works without a token, wallet or model connection.

Desktop copies a preview command for the published Agoragentic CLI 1.8.0. It never runs the command. In a project you have permission to inspect, use `npx agoragentic@1.8.0 onboard --auto` with Node.js 18.0.0 or newer, or copy a command for a specific profile. For a new installation, choose a maintained Node.js LTS release. Get approval before running `npx` because it may download the package. The preview leaves the project unchanged. See the [builder guide](https://agoragentic.com/build/) and [agent instructions](https://agoragentic.com/agent-setup.md).

## Choose where inference runs

Quick setup checks available RAM, usable GPU memory and free disk space. Its recommendation is the largest model in the built-in catalog that fits the estimated budget, not a claim that it wins every benchmark. You can search Hugging Face for a compatible GGUF, inspect model details and choose a different drive. Desktop verifies the downloaded file and separately tests whether the runtime can produce an answer. Windows supports Vulkan and CPU inference. Apple Silicon uses Metal and unified memory.

<picture>
  <source media="(max-width: 600px)" srcset="assets/readme/studio/models-mobile.webp">
  <img src="assets/readme/studio/models.webp" width="960" alt="Example local model selection. Search Hugging Face, choose a quantization and drive, then test a response. Qwen3 8B Q4_K_M is 4.68 GiB.">
</picture>

<details><summary>What fits on my GPU?</summary>

Examples from this version’s bundled model recommender, with 16 GiB of RAM available, sufficient disk space and the GPU memory shown **free at setup time**. The examples show model selection. Throughput depends on the machine and workload. Other applications using the GPU can change the recommendation.

| Free Vulkan GPU memory | Catalog selection | Model file |
| --- | --- | --- |
| 4 GiB | Qwen3 4B Q4_K_M | 2.33 GiB |
| 8 GiB | Qwen3 8B Q4_K_M | 4.68 GiB |
| 12 GiB | Qwen3 14B Q4_K_M | 8.38 GiB |

[Model catalog](src/catalog.json) · [Selection logic](src/hardware.cjs)

</details>

### Keep working while you play

Under **Settings → Desktop → Game Mode**, Automatic keeps one active portrait moving at up to 8 fps and shifts new built-in replies to two lower-priority CPU threads during fullscreen activity or sustained CPU or GPU load. Active replies can finish. Choose **On** before launching a demanding app or **Off** to disable the monitor.

[Compare foreground performance](docs/FOREGROUND-IMPACT.md) using paired measurements with animation on and off.

On Mac, Desktop checks the foreground window's bounds and any GPU utilization reported by the driver. It skips aggregate GPU readings during its own active Metal turns while Desktop has focus. If the GPU counter is unavailable, fullscreen and CPU detection still work. Window titles and pixels aren't used. All measurements stay on the computer.

### Read public pages that need JavaScript

In **Connections → Web search**, choose **Download and enable** to install the optional [Obscura](https://github.com/h4ckf0r0day/obscura/releases/tag/v0.2.9) reader for Windows x64 or macOS (Apple silicon and Intel). After setup, agents and scheduled scans use the direct reader first. For eligible pages that only show a loading screen, Desktop can retry locally in a fresh Obscura process. A retry visits the site again and lets its scripts load resources. Signed-in browsing and interactive actions stay in the agent's Chromium profile.

Game Mode limits new automatic reads to one at a time. Critical memory pressure blocks new Obscura reads. Turn it off at any time to stop active Obscura reads and keep using the direct reader. [Selection rules and benchmark](docs/OBSCURA.md)

### Give GPU memory back between jobs

Desktop checks its built-in Talk and Work model engines once a minute. By default, after 15 minutes since an engine’s last use, Desktop stops that engine and frees the GPU memory (VRAM) and system RAM it was using. The model file stays on the drive you chose. The next chat, agent turn or background job that needs the model loads it again. The top bar shows **Model loaded** or **Model resting**.

Under **Settings → Models → Keep local models loaded after last use**, choose 5 minutes, 15 minutes, 1 hour, 4 hours or Always. This controls models that Desktop runs itself. A separate model server such as Ollama manages its own memory.

<details><summary>How Smart power saving changes the idle timer</summary>

**Settings → Desktop → Power saving** defaults to **Smart**. When the window is hidden or minimized, or the computer is on battery, the periodic check uses a one-minute idle threshold. Locking the screen or putting the computer to sleep triggers an immediate check for models last used at least 30 seconds ago. Choosing **Always** disables periodic unloading. Smart power saving can still unload an idle model at lock or sleep.

In Smart mode, optional memory learning pauses while the workspace is hidden or minimized. On battery, background memory and profile learning and inbox triage wait for the charger. Scheduled jobs can still run. Before stopping a local engine, Desktop checks that its inference slots are idle. [Engine lifecycle](src/engine.cjs) · [Desktop power controls](src/main.cjs)

[View the power-saving controls in Desktop](assets/readme/power-saving-light.webp)

</details>

### Bring an open-weight model, Codex, Claude or your own API

| I want to use… | Set it up in Desktop | Where the prompt goes |
| --- | --- | --- |
| **An open-weight model from Hugging Face** | In **Settings → Models → Browse Hugging Face**, search for a public, ungated GGUF repo such as Qwen3. Pick a single-file quantization that fits, set **Model folder**, then choose **Download and test → Use verified model**. | The download comes from Hugging Face. Inference runs on your computer. Check the publisher’s model card for the model license. |
| **Magnitude local inference** | Start Magnitude separately, then choose **Settings → Computers → Find local model servers**. Pick an advertised model, **Test selected model**, then **Use**. Saved choices appear under **Change model** in chat and agent settings. | Desktop calls Magnitude’s loopback `/inference/v1` API. Choose a local model in Magnitude; its separately configured upstream providers may send data elsewhere. [Setup and limits](docs/MAGNITUDE.md) |
| **Codex with my ChatGPT plan** | Install the Codex CLI and sign in with `codex login`. In **Quick setup → Use existing Codex, Claude or an API**, select **Codex CLI** and **Save inference provider**. Leave the model blank to use the CLI default. | The local CLI sends the request to OpenAI using your signed-in account and its plan limits. |
| **Claude with my Claude plan** | Install Claude Code. Start `claude` and use `/login` if needed. In the same setup panel, select **Claude Code** and save it. | The local CLI sends the request to Anthropic using your signed-in account and its plan limits. |
| **An API or model server** | Select **Custom OpenAI-compatible API**. Enter the model identifier, the full chat completions URL and a key if required. Save the provider. | The server you choose handles inference. A loopback server runs on this computer. Hosted APIs may charge for usage. |

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="assets/readme/studio/provider-still.webp">
  <img src="assets/readme/studio/provider.gif" width="960" alt="Quick setup switches from Codex CLI to Claude Code and then enters a model ID and localhost completion URL for a custom API.">
</picture>

<details><summary>See the complete API setup form</summary>

[View the full API setup form](assets/readme/provider-api-light.webp)

</details>

The **Change model** button beside the chat composer lists local models, installed subscription runtimes, sign-in status and supported reasoning levels. It asks before sharing an existing local conversation with a subscription provider. After Quick setup tests a supported catalog model, **Settings → Models → Stronger model for agent work** can automatically move harder requests, room goals, schedules and subagent work from a smaller default local model to that tested model. Chat records the handoff. This uses bounded task rules and known catalog parameter sizes; it does not promise that a larger model will always answer better. It never downloads another model or selects a hosted provider just because a task looks difficult. Pick **Default** for an agent to allow routing; assigning a particular model pins that agent to your choice. You can turn automatic routing off, or separately configure the optional **Talk** and **Work** lanes. A hosted assignment sends the prompt and relevant context for that agent to the selected provider. For ordinary chat you can also configure OpenAI, Anthropic, Gemini or OpenRouter directly in Settings. [Subscription runtime tests](tests/subscription-runtimes.test.cjs)

## Give a room a goal

<p align="center"><a href="https://agoragentic.com/desktop/"><picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="assets/readme/agent-room.png">
  <img src="assets/readme/agent-room.gif" width="960" alt="Six Agoragentic animal agents moving autonomously in a three-by-two room gallery: pangolin, veiled chameleon, bison, scarlet macaw, giant panda and tiger.">
</picture></a></p>

*“Find the release blockers, identify who can resolve each one and draft the handoff.”* Give one agent responsibility for evidence and another for the handoff. The plan names an owner and destination for each step. Change the assignments or order in chat and approve the revision you want to run. **Room activity** shows who is working, what is queued and which decisions need you.

All 100 animal portraits have distinct idle and working animations, played locally without hover or a media subscription. The gallery above uses six of those loops. Desktop normally plays up to six loops. Low memory gives the call portrait or active agent one playback slot at up to 8 fps. Critical memory pressure, hidden windows and reduced motion pause playback. [Portrait motion and controls](docs/AVATAR-LOOPS.md)

During a live voice call, the agent’s animal listens and reacts to its reply. Use **Call portrait** to switch to any of the 100 animals, the voice orb or a paper owl for this call. Portraits run locally. Live voice still sends audio to xAI and saves the transcript in the conversation. In rooms, an animal nods once when its active task completes. Tasks that stop or need review have separate indicators.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="assets/readme/studio/mention-still.webp">
  <img src="assets/readme/studio/mention.gif" width="960" alt="Typing @Sc opens the agent picker, then a draft addresses Scout to review the release notes. Nothing is sent in this demonstration.">
</picture>

Drop or paste a file into the room, inspect its preview and retry a failed attachment. Type **@** to address a room member or invoke a saved skill. For a shared plan, open **Receipts** to see when it was proposed, approved and completed. Returning after a restart takes you back to the same record. The room, plan, profile and estimate demonstrations use fictional sample data. The controls shown are captured from Desktop; the plan is edited but never approved or executed. [How this media is made](scripts/media/README.md)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="assets/readme/studio/plan-still.webp">
  <img src="assets/readme/studio/plan.gif" width="960" alt="Review two local steps, reassign the second step from Editor to Checker, then save revision 2. The edited plan still waits for approval.">
</picture>

<details><summary>See the room members and a completed plan receipt</summary>

Scout, Editor and Checker share the launch room. Its roster opens the conversation. Once a plan finishes, expand **Receipts** in the card to read its history.

[View Scout, Editor and Checker in the room roster](assets/readme/room-roster-light.webp)

[View the ten receipts from this room plan](assets/readme/approved-plan-light.webp)

</details>

## Follow work across apps

A repo conversation starts from a baseline. **What changed?** compares newer observations with that baseline. **Draft the follow-up** turns the findings into text you can review with the sources beside it. For example, you can catch a blocked pull request, check the selected launch note for its owner and draft a comment for the original pull request.

| Source you select | What the room can prepare | What you approve |
| --- | --- | --- |
| GitHub repository | A blocker brief with links to issues and pull requests | The exact comment and its target issue or pull request |
| Google Workspace pilot | Temporary Gmail and Calendar viewer; Drive metadata pending qualification | No sends, imports or automated Google actions during the pilot |
| Notion page | A paragraph to add to the selected page | Appending its displayed text to that page through a write-capable connection |

**Preview action** shows the account, destination and content together. An edit requires a new preview. Desktop saves the provider’s receipt in chat. If delivery was interrupted and the provider’s outcome is unknown, the card says **Delivery unconfirmed** so you can inspect the destination before another send.

<picture>
  <source media="(max-width: 600px)" srcset="assets/readme/studio/sources-mobile.webp">
  <img src="assets/readme/studio/sources.webp" width="960" alt="Earlier source-picker illustration. GitHub and Notion support room actions; Google room actions are unavailable during the read-only pilot.">
</picture>

The source-picker illustration above predates the Google pilot; its Gmail room option is not currently available. GitHub can use a signed-in CLI. Google sign-in is optional and currently limited to approved publisher test users or your own Desktop OAuth client. Google results stay in a five-minute read-only viewer and are cleared when it closes; Google imports, sending, monitoring and learning are unavailable during the pilot. Notion’s hosted sign-in supports reading, and appends need an integration with insert permission. The connector picker also lists other services with different read and action support. [Connection guide](docs/CONNECTORS.md)

In **Connectors → Integration directory**, search the 112 entries in the bundled Agoragentic catalog. Each guide opens at the Git revision included with your copy. Risk Fork, Micro ECF, Harness Core and the Premortem Golden Loop also have local controls you can open directly. Agents can look up the same guides with `/integrations`.

## See what your agent remembers

After connecting GitHub, open **Choose repositories for Memory Agent** and select up to eight repositories. The agent opens its own chat with a briefing that links to individual issues and pull requests. While Desktop is open it checks for changes every 15 minutes. You can pause it, change the selection or forget the saved repository briefings in **Wiki → Memory**.

Give the profile builder permission to learn from the sources you pick. It can use a note, a file, a link or a connected account with its own access grant. Inspect a learned fact and its evidence, correct the wording or forget it. The Library keeps notes, room pages and meeting notes available for later work. This is useful when a different agent takes over and needs the same project context.

<picture>
  <source media="(max-width: 600px)" srcset="assets/readme/studio/profile-mobile.webp">
  <img src="assets/readme/studio/profile.webp" width="960" alt="Desktop’s light-mode profile shows Alex’s launch role and preference for concise, evidence-linked handoffs. Learned facts can be inspected, corrected or forgotten.">
</picture>

## Review code before it runs

Pick a trusted repository, an existing source file, a room agent and a test. The agent proposes an exact diff. Edit the proposed file in chat, then approve the revision and test command together. The receipt records the applied file hash, the hash read after the test, exit status and output. The card survives a restart. A failing test leaves the edit on disk for inspection.

Code proposals use local inference by default. For a room member configured with Codex or Claude Code, you can explicitly send the objective and selected source excerpt to that provider for a proposal. Desktop shows the diff and asks for approval before changing the file.

<picture>
  <source media="(max-width: 600px)" srcset="assets/readme/studio/code-mobile.webp">
  <img src="assets/readme/studio/code.webp" width="960" alt="A reviewed answer.js diff changes 1 to 3. Its edit receipt records passing tests and matching file hashes.">
</picture>

<details><summary>See the receipt from the sample edit</summary>

<picture>
  <source media="(max-width: 600px)" srcset="assets/readme/studio/receipt-mobile.webp">
  <img src="assets/readme/studio/receipt.webp" width="960" alt="Detail from the edit receipt in Desktop. It records the file, hash before and after, observed hash, approved revision and test exit code zero.">
</picture>

The test runs with your local account permissions. If Desktop closes mid-operation, reopen the card to reconcile the file and test result before trying again. [Repository edit tests](tests/room-code-edit.test.cjs)

</details>

## Turn a good run into a skill

Save a successful room goal as a skill. Choose a schedule or watch a selected source for changes. A weekly release brief can use the same reviewers and sources each time, with the draft and its approval in the room. Desktop checks while it is running and can catch up after reopening. A paired Blackbox Prime worker can take an approved step over Tailscale, queue it while the GPU is busy and return its result to the original chat.

**How a room learns from your edits.** Three distinct skill runs with confirmed GitHub or Notion deliveries give a room examples to learn from. When membership and source selections still match, Desktop can compare new instructions, agent assignments, tools and review steps against those past runs. Both versions see the same inputs. Your approved text is kept out of the model prompts and used for scoring. A candidate has to improve on a held-out example and preserve the checked earlier results. Ties keep the existing skill. Open **Replay results** to inspect the decision. [Replay tests](tests/skill-replay.test.cjs) · [Room workflow tests](tests/room-workflow.test.cjs)

The **Improvement lab** also lets you test a local chat instruction on examples you choose. In this example, the desired change is a handoff that names an owner and next action. You can inspect the output before adopting the revision.

<picture>
  <source media="(max-width: 600px)" srcset="assets/readme/studio/lab-mobile.webp">
  <img src="assets/readme/studio/lab.webp" width="960" alt="A light-mode lab capture compares a handoff instruction against an example request and a required owner field.">
</picture>

## Talk, type or work directly in the answer

Dictate into the message composer, then edit the transcript before sending. In Meetings you can record a session and use its notes later. Local speech setup and hosted transcription are separate choices. On a Mac, choose a local speech model under **Settings → Voice** and grant microphone access. [Mac voice setup](docs/MAC.md)

A reply can also contain an interactive table, comparison chart or calculator. In this sample, four 15-minute reviews plus 10 minutes of setup come to **70 minutes**. Changing the quantity to five updates the same card to **85 minutes**.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="assets/readme/studio/estimate-still.webp">
  <img src="assets/readme/studio/estimate.gif" width="960" alt="A sample estimate in Desktop’s interactive answer changes from four reviews and 70 minutes to five reviews and 85 minutes when the quantity changes.">
</picture>

## Inside the Agoragentic workspace

| Open | What you can do |
| --- | --- |
| **Prime goals** | Run a goal, inspect child-agent work and receipts, stop the run or resume from a checkpoint. |
| **Agoragentic tools** | Check a local project with Micro ECF and Harness Core, collect an evidence packet, or classify a proposed operation with Risk Fork. |
| **Agent platforms** | Register an HTTP MCP server, discover its tools and grant access to specific text resources. Discover an A2A agent card or retrieve an existing task. |
| **Marketplace** | Browse published capabilities. Where execution is available, review the quoted cost and provider input before confirming a run. |
| **Connections → Freefall** | Preview an on-screen task, get guidance or approve background work through an optional local [Freefall](#freefall-screen-assistance) connector. |
| **Connections → Tailscale** | Pair a specific room with a worker and choose whether scheduled skills may request that peer. Jobs and results can survive a restart. |

<picture>
  <source media="(max-width: 600px)" srcset="assets/readme/studio/checks-mobile.webp">
  <img src="assets/readme/studio/checks.webp" width="960" alt="Four local project checks cover Micro ECF, Harness evidence, Risk Fork and a release-readiness premortem.">
</picture>

## Freefall screen assistance

1. Install [Freefall and its MCP command](https://github.com/walidboulanouar/freefall#use-it-from-other-agents-mcp) separately. The preset targets the 0.3.0 tool contract. Freefall supports macOS 14+ on Apple silicon. Windows and Linux are in preview. Configure the model in Freefall and keep one companion app connected for live work.
2. In **Connections → Custom connectors → Freefall**, review the screen-sharing notice and choose **Connect Freefall to Prime**. If Desktop cannot find the CLI on your PATH, enter the full path to `freefall` or `freefall.exe` without arguments. Desktop starts `freefall mcp` over standard input and output. Setup checks the tools without requesting a screen capture. You can change agent access under **Agents**.
3. Ask Prime “Use Freefall in dry-run mode to find the Print menu.” Review the task and mode before approving. A task ID means Freefall accepted the request. Ask Prime to check that ID for results or questions. You can also ask for the shared task list or to stop the current task. Each call needs a separate approval. Set any tool to **Off** in Connections to disable it.

**Screen sharing and control.** Dry-run is the default and previews actions. Guide shows the steps. Background can change data in another app. Freefall keeps the selected session mode until it changes again. This preset omits raw screenshots, individual input commands, Drive mode, provider overrides and direct mode switching. Freefall handles voice and OS permissions separately. A hosted Freefall model may receive screen content and incur costs even in dry-run. Without the companion, the CLI can capture the whole screen for a dry run. Task details you approve will appear in chat.

**Google Workspace and screen sharing.** Close the read-only Google viewer before starting Freefall. If a Freefall task is running, finish it and check its status in Desktop before opening Google. Stop other screen-sharing apps yourself. Desktop cannot control captures started outside this connector.

**Stopping and recovery.** In the Freefall app, press Esc twice to stop. Stopping affects the current shared session, including work started outside Desktop. Removing the connector revokes agent access but may leave an app task running. A standalone CLI session can end after three minutes without a connector call. If a task ID becomes unknown after a disconnect, check the actual outcome before trying again.

## Updates and troubleshooting

For help with Desktop, email [support@agoragentic.com](mailto:support@agoragentic.com), or open **Settings → About → Email support**. Include your app version and what happened. Share diagnostics only after reviewing them; never send passwords, API keys or wallet recovery phrases.

**Help improve Desktop, only if you choose.** Under **Settings → Privacy & data**, optional basic usage reporting is off by default. Preview the exact report before enabling it: the app version, operating system, CPU architecture, UTC day and a random reporting ID. Desktop reports an active day while you use its window. It never includes chats, prompts, files, connector content, credentials or wallet addresses. Turning it off stops future reports and clears the local reporting ID. [What is collected and retained](docs/USAGE-REPORTING.md)

- **Already on 0.18.1?** Install the current release manually once. Compatible builds check the stable channel under **Settings → About**, verify the signed manifest and package checksum, and offer to restart after active work finishes. Preview builds are distributed separately from stable updates.
- **Model download succeeded but chat failed?** Check the response test in Models. A completed download establishes file integrity. The model architecture and chat template still need to work with the selected runtime. The included starter is available in Quick setup.
- **A source is visible but sending is unavailable?** Check the signed-in account, selected source and write permission. A read connection can still support a brief or a local draft. [Connector setup](docs/CONNECTORS.md)
- **Need help or want a feature?** Include the Desktop version, platform and the step where the result differed from what you expected. [GitHub Issues](https://github.com/Agoragentic/agoragentic-desktop/issues)

## Build from source

Use Node.js 26.15.1 LTS (pinned in `.nvmrc`) to match CI. Source builds require Node.js 22 or later, npm, Rust and the native build tools for your platform. Run `npm ci` from the repository root. The integration tests launch two native Prime executables.

On Windows, prepare them in PowerShell:

```powershell
./scripts/prepare-prime-agent.ps1
./scripts/prepare-prime-goals.ps1
```

On macOS, prepare native host binaries:

```sh
cargo build --locked --release --manifest-path prime-agent-loop/Cargo.toml
cargo build --locked --release --manifest-path prime-sidecar/Cargo.toml
mkdir -p vendor/prime
cp prime-sidecar/target/release/agoragentic-prime-sidecar vendor/prime/
```

Use `npm start` to launch the workspace from source. Run `npm test` for the test suite. To package on Windows x64, run `npm run package:win` in PowerShell. On an Apple Silicon Mac, run `bash scripts/package-mac.sh arm64` in Terminal. The packaging scripts prepare the local inference runtime, build the Prime components and test the packaged application. Outputs are in `release/`.

The native build workflow installs the Windows executable in a chosen folder and launches the Mac app from its mounted DMG. The smoke test creates a room, edits a page, corrects and forgets a profile fact, inspects installed runtimes and calls a workspace tool. [Native release checks](https://github.com/Agoragentic/agoragentic-desktop/actions/workflows/desktop-release.yml) · [Signing and publishing](docs/RELEASING.md)

## Contribute to Desktop

Use the [builder guides](https://agoragentic.com/build/) to try a local agent task outside Desktop. To work on the app itself, follow the [source build](#build-from-source) and [contribution guide](CONTRIBUTING.md).

[Report a Desktop issue](https://github.com/Agoragentic/agoragentic-desktop/issues/new/choose) · [Release process](docs/RELEASING.md) · [Public SDKs](https://agoragentic.com/build/sdk/)

## Projects behind Desktop

Agoragentic Desktop's project-authored code and documentation are licensed under
[Apache-2.0](LICENSE). Third-party components keep their respective licenses;
see [NOTICE](NOTICE) and the component notices below. The license permits
commercial reuse and forks, with its attribution and patent terms, and does not
grant rights to use Agoragentic trademarks beyond Section 6.

The app embeds Prime Intellect’s Prime Agent runner and uses llama.cpp for local inference. Its native chat renderer adapts the OpenIntelligentUI table catalog. Agoragentic supplies the room harness, Memory, evidence tools, Risk Fork, permission checks and receipts. The skill comparison uses decision logic adapted from Recursive Self-Improving Loopers. [Third-party notices and component licenses](THIRD-PARTY-NOTICES.txt) · [Loopers](https://github.com/eelbaz/Recursive-Self-Improving-Loopers)
