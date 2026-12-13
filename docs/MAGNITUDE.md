# Magnitude local inference

Magnitude is optional. Desktop still includes its offline starter and its own model library. This integration uses Magnitude's OpenAI-compatible local inference API; it does not bundle the older Magnitude browser-automation project.

## Connect a model

1. Install and start Magnitude using its [official instructions](https://github.com/magnitudedev/magnitude/blob/e6d5505bc25ec35022c6b6826428d86e0fde8ff5/docs/installation/cli-only.mdx). Desktop does not install it or create a background service.
2. Choose a local model in Magnitude. Its CLI supports `magnitude models recommend`, `magnitude models list --json`, and `magnitude models pull <id>`. Downloads, hardware fit and resource usage are managed by Magnitude.
3. In Desktop, open **Settings → Computers → Find local model servers**. Discovery only lists models; it does not ask them to generate a reply.
4. Select the exact advertised model and choose **Test selected model**. This requests a short reply and may load the model for the first time. Once it succeeds, choose **Use**.
5. Use **Change model** in chat to return to a saved Magnitude choice. Agents and the background-work model settings use the same picker. Saved choices survive restart; availability is checked again when work starts.

The default API base is `http://127.0.0.1:10100/inference/v1`. Discovery reads `/models`; reply tests and inference use `/chat/completions`. For a custom local port, use the local model-server form in **Settings → Models**. The model identifier must exactly match the server's advertised ID.

Magnitude supports a custom absolute `modelsDirectory` and discovery of existing model folders. Configure those in Magnitude to reuse a D: model library without downloading a second copy. See its [configuration reference](https://github.com/magnitudedev/magnitude/blob/e6d5505bc25ec35022c6b6826428d86e0fde8ff5/docs/reference/configuration-file.mdx).

## Scope and limits

- Direct chat supports text and streaming. Embedded Prime and Pi use the same API base for their existing agent loops; the selected model must support the tools that loop requires. Desktop still executes tools through its existing permissions, approvals and receipts.
- The optional Talk lane still uses Desktop-owned models. Choose Magnitude for the default or an explicit agent/work model; automatic hardware-fit routing still targets Desktop's tested model catalog.
- Game Mode lowers the local server limit from two background requests to one. A foreground server turn gets priority over new background work. Low or stale memory headroom defers scheduled chats for retry. This policy covers requests from Desktop across local servers. It leaves running requests alone. Magnitude controls its own process, GPU, RAM, SSD allocation and idle unloading. Cancellation ends Desktop's request or runner. The server controls whether generation stops immediately.
- This adapter does not enable remote/Tailscale access, configure provider keys, download models, manage Magnitude services, or expose model-specific reasoning/vision controls. Local models need no provider account. Magnitude can itself be configured with upstream providers; a loopback connection alone does not prove local-only inference.
- The short setup test requests reasoning off only when that exact model advertises support for it. This leaves room for the visible reply. A successful test confirms that the model answered once. Test your actual tool workflow before scheduling it.

## Compare the two engines

The [native benchmark](../.github/workflows/magnitude-benchmark.yml) runs on a disposable Apple Silicon runner. For Windows, start an isolated Magnitude 0.3.29 instance with only the [pinned Qwen 3.5 0.8B Q4_K_M file](https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/tree/6ab461498e2023f6e3c1baea90a8f0fe38ab64d0) visible and unloaded. Run `node scripts/benchmark-magnitude.cjs <starter-directory> <gguf-file> vulkan <report.json> Vulkan0` from a checkout with dependencies installed. Substitute the actual Vulkan device or use `cpu` and omit the device.

Both engines use the same model file, temperature zero, reasoning off and Desktop’s streaming reader. The initial request includes model loading with Magnitude already serving. The next five short tasks measure visible first text, total latency and exact answers. Device selection, model caches and engine defaults can affect the results. This small test cannot predict long-context agent throughput or memory use while gaming.

The API contract was checked against Magnitude commit `e6d5505bc25ec35022c6b6826428d86e0fde8ff5`. See [API endpoints](https://github.com/magnitudedev/magnitude/blob/e6d5505bc25ec35022c6b6826428d86e0fde8ff5/docs/api/endpoints.mdx). No Magnitude code or model weights are redistributed by this adapter.
