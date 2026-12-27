# Magnitude local inference

Magnitude is optional. Desktop still includes its offline starter and its own model library. This integration uses Magnitude's OpenAI-compatible local inference API; it does not bundle the older Magnitude browser-automation project.

## Let Desktop choose a text engine

In **Settings → Computers → Inference Manager** choose **Download Magnitude from GitHub**. On Windows x64 and Apple silicon, Desktop downloads the CLI 0.3.29, release manifest and inference engine from GitHub (about 274 MB on Windows or 183 MB on Mac). It checks their sizes and SHA-256 digests and verifies the cached files before use. A new private session includes engine extraction in its startup time. No system installation or provider account is needed. Select a downloaded GGUF model and choose **Compare this library model**. The comparison can use substantial memory. Wait until Game Mode is off and the work engine is idle.

Desktop asks both engines four fixed questions locally. A wrong answer, an interrupted run or a change of model leaves the previous decision intact. Successful results enable automatic selection for that exact model digest, platform, backend, device and app/runtime version. The first reply includes startup time. The warm value is the median of three more replies. The settings panel shows the measurements and last decision. Disable Magnitude there to keep using the built-in engine.

| Mode | Decision |
| --- | --- |
| Automatic | Estimates four replies. Switches for an expected saving above 10%. |
| Balanced | Estimates two replies and requires over 20% savings. Limits idle time to two minutes unless configured to keep models loaded. |
| Performance | Estimates ten replies and favors the shorter measured time. Allows background work to start Magnitude. |
| Gaming | Keeps new work on the built-in CPU path. Automatic Game Mode takes priority in every mode. |

The manager reuses a warm model when beneficial. Automatic and Balanced avoid cold Magnitude launches for background jobs. Existing low-memory fallback, scheduling, cancellation and model-selection controls still apply. Vision and Talk stay on the built-in engine. Desktop never replays an already-submitted prompt to try another engine.

On Windows the official launcher manages the process tree. It needs a temporary CLI link in a new `%USERPROFILE%\.magnitude` folder. Desktop removes the link after startup. If that profile or the separate Magnitude app is already present, use the independent server option below. Desktop leaves existing installations alone.

The managed process uses a separate loopback port, an empty profile and a temporary hard link to the verified file. This requires a writable library with hard-link support. Unsupported models stay on the built-in engine. Desktop releases the private runtime when idle under memory pressure or Game Mode and lets active requests finish. It does not impose hard limits on Magnitude's allocator. A successful comparison tests short text responses, not tool calling or gaming frame rates.

## Connect an independently managed server

1. Install and start Magnitude using its [official instructions](https://github.com/magnitudedev/magnitude/blob/e6d5505bc25ec35022c6b6826428d86e0fde8ff5/docs/installation/cli-only.mdx). For this option, you manage the installation and service.
2. Choose a local model in Magnitude. Its CLI supports `magnitude models recommend`, `magnitude models list --json`, and `magnitude models pull <id>`. Downloads, hardware fit and resource usage are managed by Magnitude.
3. In Desktop, open **Settings → Computers → Find local model servers**. Discovery only lists models; it does not ask them to generate a reply.
4. Select the exact advertised model and choose **Test selected model**. This requests a short reply and may load the model for the first time. Once it succeeds, choose **Use**.
5. Use **Change model** in chat to return to a saved Magnitude choice. Agents and the background-work model settings use the same picker. Saved choices survive restart; availability is checked again when work starts.

The default API base is `http://127.0.0.1:10100/inference/v1`. Discovery reads `/models`; reply tests and inference use `/chat/completions`. For a custom local port, use the local model-server form in **Settings → Models**. The model identifier must exactly match the server's advertised ID.

Magnitude supports a custom absolute `modelsDirectory` and discovery of existing model folders. Configure those in Magnitude to reuse a D: model library without downloading a second copy. See its [configuration reference](https://github.com/magnitudedev/magnitude/blob/e6d5505bc25ec35022c6b6826428d86e0fde8ff5/docs/reference/configuration-file.mdx).

## External server limits

- Direct chat supports text and streaming. Embedded Prime and Pi use the same API base for their existing agent loops; the selected model must support the tools that loop requires. Desktop still executes tools through its existing permissions, approvals and receipts.
- The optional Talk lane still uses Desktop-owned models. Choose Magnitude for the default or an explicit agent/work model; automatic hardware-fit routing still targets Desktop's tested model catalog.
- Game Mode lowers the local server limit from two background requests to one. A foreground server turn gets priority over new background work. Low or stale memory headroom defers scheduled chats for retry. This policy covers requests from Desktop across local servers. It leaves running requests alone. Magnitude controls its own process, GPU, RAM, SSD allocation and idle unloading. Cancellation ends Desktop's request or runner. The server controls whether generation stops immediately.
- This adapter does not enable remote/Tailscale access, configure provider keys, download models, manage Magnitude services, or expose model-specific reasoning/vision controls. Local models need no provider account. Magnitude can itself be configured with upstream providers; a loopback connection alone does not prove local-only inference.
- The short setup test requests reasoning off only when that exact model advertises support for it. This leaves room for the visible reply. A successful test confirms that the model answered once. Test your actual tool workflow before scheduling it.

## Reproduce the native comparison

The [native benchmark](../.github/workflows/magnitude-benchmark.yml) uses disposable Windows x64 and Apple silicon runners, the same [pinned Qwen 3.5 0.8B Q4_K_M file](https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/tree/6ab461498e2023f6e3c1baea90a8f0fe38ab64d0) and the managed CLI installer. This longer streaming test reports startup with first reply, median first text, median total response time, exact answers and routing decisions. It exercises discovery and a short non-streaming request. The Game Mode trial forces the gaming signal and uses the real background work queue, CPU settings and resource checks. It does not run a game. A second session reopens the installation, runs the four-question Settings comparison through the work queue and verifies that switching to Gaming unloads Magnitude and produces a correct CPU reply. These tests use a temporary model index and preference store. The second session simulates normal headroom and a manual mode switch while retaining the resource reservation checks.

The [isolated CLI profile](https://github.com/magnitudedev/magnitude/blob/c35c9379845cf78a8e6803353f0b670d116206e4/packages/daemon-management/src/desktop-native/application-bootstrap.ts) is tied to the pinned release. Repeat the native test before updating it. Desktop does not redistribute Magnitude or the benchmark weights.
