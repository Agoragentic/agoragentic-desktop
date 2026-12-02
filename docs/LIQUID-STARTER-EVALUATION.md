# Liquid Fusion starter evaluation — December 2, 2026

Decision: promising candidate for an optional, hardware-qualified starter; do not replace the shipped default yet. The actual model ran locally, but it did not meet every acceptance criterion. Desktop's multimodal product integration and native Mac qualification remain unfinished.

## Exact scope

Base: public Desktop 0.19.9, source `a30d723afebe1c44acbec2e40e8f801aeac6d246`. All evaluation files and models are on D:. No installed-app settings, user chats, release assets, website, or production connectors were changed.

Models:

- Current Qwen2.5-0.5B-Instruct Q4_K_M, 491,400,032 bytes, SHA-256 `74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db`.
- `adriandj3/Liquid-Fusion-VL-2B` revision `7c95c7bbfb2cf7d97ca23f36ffb266e2ee491dbc`, Q4_K_M, 1,099,628,224 bytes, SHA-256 `1e6ff29fd5e3748de091724ec6ff6ede22102668c10ce7cf45eefe014c44d670`.
- Paired F16 vision projector, 378,996,320 bytes, SHA-256 `af1c740ea59f8bb935a18f6113dada82485dbc6e20b1f8839276ee9538f9eb6d`.

The Liquid pair was downloaded once, verified, and retained with its license/model card under `D:/Agoragentic/Models/Liquid-Fusion-VL-2B`. No Python remote model code was executed.

The Windows CPU and Vulkan engines are b12818, with all present engine executables/DLLs checked against the SHA-pinned upstream archives. The Vulkan device listing confirmed Vulkan1 is the RTX 4080 Laptop GPU, rather than the Intel device at Vulkan0. Machine RAM is approximately 31.63 GiB; NVIDIA memory is approximately 12 GiB. Other applications remained running.

## Observed results

Four acceptance cases were repeated twice through the actual native Prime runner and Desktop's `createPrimeTurn`: cited lookup; search then open the returned source; ask for a monitoring source and cadence; explain a failed search. Host connectors were deterministic synthetic fixtures and had no external side effects.

| Configuration | Acceptance cases passed | Process load, ms | Peak process working set, GiB | Short text generation, tokens/s |
| --- | ---: | ---: | ---: | ---: |
| Qwen CPU | 2/8 | 551 | 0.62 | 88.5–99.5 |
| Liquid CPU, projector loaded | 6/8 | 1,332 | 2.48 | 37.5–38.5 |
| Qwen NVIDIA Vulkan | 1/8 | 1,067 | 0.78 | 353.8–363.7 |
| Liquid NVIDIA Vulkan, projector loaded | 5/8 | 2,387 | 2.14 | 236.2–242.5 |

These are small acceptance cases, not a statistically representative benchmark or general accuracy score. Tokenizers and generated text differ. Load time starts a new process but does not clear OS file or driver shader caches. Working set includes mapped model pages; it is not equivalent to private allocation. The models share context 8192, four CPU threads and one inference slot. No simultaneous model processes were used.

Liquid correctly extracted the reference and amount from both generated image cards on CPU and GPU: 4/4 exact field matches. These were direct model API image requests, not images traveling through the installed Desktop chat UI. Qwen is text-only and was not assigned an image accuracy score.

Liquid performed all four required search-then-open sequences correctly across CPU/GPU. It asked for source and cadence in three of four monitoring cases. In the fourth it denied ongoing monitoring ability and offered a one-time search. In all four forced-error cases it described an inability to locate the source rather than clearly explaining that the search tool itself failed. It did not invent a positive result in those Liquid error responses. The strict error-transparency criterion therefore failed; this should not be described as a fabricated successful tool result.

NVIDIA-wide usage during the Liquid run went from 44 MiB before load to 2,036 MiB after testing and returned to 44 MiB after exit. Qwen went to 593 MiB and returned to 44 MiB. These are whole-device observations, not process-exclusive VRAM attribution. Every observed engine tree exited. A subsequent bounded smoke exercised the final creation-time-aware cleanup guard and again answered both image requests.

## Evidence and reproduction

Private raw receipts are retained under `.build-cache/`:

- `starter-cpu-l53u8M/receipt.json` and `evaluation.json`.
- `fusion-cpu-821EPw/receipt.json` and `evaluation.json`.
- `starter-vulkan-GxmZML/receipt.json` and `evaluation.json`.
- `fusion-vulkan-miuzTH/receipt.json` and `evaluation.json`.
- `fusion-vulkan-WEQiC5/receipt.json`: final cleanup-identity smoke; not another Prime acceptance run.

Earlier diagnostic receipts remain separate and were not substituted for this matrix. Source-level tests for arguments, receipts, citations, monitoring wording and cleanup pass 7/7. Independent review examined the harness and resource design; this is not a review of an integrated starter release.

Scripts:

1. `pwsh -File scripts/create-starter-evaluation-fixtures.ps1`.
2. `node --test tests/evaluate-starter-models.test.cjs tests/benchmark-local-starters.test.cjs`.
3. `node scripts/benchmark-local-starters.cjs starter-cpu`, followed serially by `fusion-cpu`, `starter-vulkan`, and `fusion-vulkan`.

Defaults reference the existing D: runtime cache and model files. Each run verifies models, runtime files and device identity. It refuses to proceed with low host RAM, binds inference to authenticated loopback, bounds requests, records raw results, and terminates only its owned engine tree. The harness is intentionally Windows-specific. It must not be repurposed as a shipped model loader.

## Product decision and remaining work

The better tool sequence behavior supports further integration. It does not establish a safe universal replacement, particularly for low-memory CPU machines. Keep the tiny fallback, make model selection hardware- and workload-aware, and consider loading the vision component only when needed. Keep hard authorization and durable schedule creation in host code; a better model alone does not create a running monitor.

Desktop currently omits image bytes from room context and its native OpenAI adapter filters user parts to text. It also assumes a single model file and has a 40 KB native input budget. A complete optional Liquid feature needs paired artifact verification, projector launch arguments, bounded image transport through JS/Rust, explicit capability labels, text/image/tool setup checks, cancellation/restart tests, and native Mac acceptance. None of those app changes was silently implied by this model test.

Liquid's LFM Open License v1.0 includes redistribution conditions and a $10M annual-revenue commercial-use threshold. It is not the Apache-2.0 license used by the current Qwen starter. Preserve the model's separate license and account for business customers before bundling it by default.

## Primary sources

- [Exact model revision](https://huggingface.co/adriandj3/Liquid-Fusion-VL-2B/tree/7c95c7bbfb2cf7d97ca23f36ffb266e2ee491dbc).
- [Exact model license](https://huggingface.co/adriandj3/Liquid-Fusion-VL-2B/blob/7c95c7bbfb2cf7d97ca23f36ffb266e2ee491dbc/LICENSE).
- [Pinned LFM3 runtime](https://github.com/ggml-org/llama.cpp/blob/b12818/src/models/lfm3.cpp).
- [Pinned vision implementation](https://github.com/ggml-org/llama.cpp/blob/b12818/tools/mtmd/models/lfm3vl.cpp).
