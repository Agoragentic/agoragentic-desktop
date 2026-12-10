# Magnitude local inference

Magnitude is optional. Desktop still includes its offline starter and its own model library. This integration uses Magnitude's OpenAI-compatible local inference API; it does not bundle the older Magnitude browser-automation project.

## Connect a model

1. Install and start Magnitude using its [official instructions](https://github.com/magnitudedev/magnitude/blob/e6d5505bc25ec35022c6b6826428d86e0fde8ff5/docs/installation/cli-only.mdx). Desktop does not install it or create a background service.
2. Choose a local model in Magnitude. Its CLI supports `magnitude models recommend`, `magnitude models list --json`, and `magnitude models pull <id>`. Downloads, hardware fit and resource usage are managed by Magnitude.
3. In Desktop, open **Settings → Runtimes → Find local model servers**. Discovery only lists models; it does not ask them to generate a reply.
4. Select the exact advertised model and choose **Test selected model**. This requests a short reply and may load the model for the first time. Once it succeeds, choose **Use**.
5. Use **Change model** in chat to return to a saved Magnitude choice. Agents and the background-work model settings use the same picker. Saved choices survive restart; availability is checked again when work starts.

The default API base is `http://127.0.0.1:10100/inference/v1`. Discovery reads `/models`; reply tests and inference use `/chat/completions`. For a custom local port, use the local model-server form in **Settings → Models**. The model identifier must exactly match the server's advertised ID.

Magnitude supports a custom absolute `modelsDirectory` and discovery of existing model folders. Configure those in Magnitude to reuse a D: model library without downloading a second copy. See its [configuration reference](https://github.com/magnitudedev/magnitude/blob/e6d5505bc25ec35022c6b6826428d86e0fde8ff5/docs/reference/configuration-file.mdx).

## Scope and limits

- Direct chat supports text and streaming. Embedded Prime and Pi use the same API base for their existing agent loops; the selected model must support the tools that loop requires. Desktop still executes tools through its existing permissions, approvals and receipts.
- The optional Talk lane still uses Desktop-owned models. Choose Magnitude for the default or an explicit agent/work model; automatic hardware-fit routing still targets Desktop's tested model catalog.
- Desktop's memory-pressure and idle controls manage its own engines. Magnitude manages its process, GPU/RAM/SSD allocation and idle unloading. Desktop does not stop it when closing or canceling a reply. Cancellation ends Desktop's request or runner; the server controls whether generation stops immediately.
- This adapter does not enable remote/Tailscale access, configure provider keys, download models, manage Magnitude services, or expose model-specific reasoning/vision controls. Local models need no provider account. Magnitude can itself be configured with upstream providers; a loopback connection alone does not prove local-only inference.
- A successful short reply test establishes connectivity for that model at that time, not tool quality, resource efficiency, or continued availability. Windows/macOS behavior with an actual Magnitude binary and model requires separate qualification.

The API contract was checked against Magnitude commit `e6d5505bc25ec35022c6b6826428d86e0fde8ff5`. See [API endpoints](https://github.com/magnitudedev/magnitude/blob/e6d5505bc25ec35022c6b6826428d86e0fde8ff5/docs/api/endpoints.mdx). No Magnitude code or model weights are redistributed by this adapter.
