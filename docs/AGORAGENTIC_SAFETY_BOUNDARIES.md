# Where data goes

| Operation | Reads and writes | Approval and cost |
| --- | --- | --- |
| `npm run proof:local` after setup | Reads the committed synthetic exercise and license. Creates and removes its own temporary project. Prints JSON and optionally creates a new receipt. | No account, network requests, model download, signing or payment. |
| Local plan tool | Uses the plan, audience and success criterion to return questions. The chat and its history belong to the selected workspace. | The plan tool uses no service. A hosted chat model can still receive conversation content and charge for inference. Select the offline starter for a private exercise. |
| Project readiness in Desktop | Reads selected project files. Stores a local summary with the folder path and keeps the five latest checks. Markdown export writes to the chosen location. | No project writes, automatic fixes, project tests, upload or payment. A skipped check provides no evidence. |
| Repository CLI with `--skip-network` | Reads project files and writes reports, including paths and the supplied context. | Keep target URLs unset and omit `--run-tests` and `--apply-safe-fixes` for the read-only inspection. Dependency installation is a separate step that may use the network. |

The desktop application can check for updates, download models and use services configured by the user. The offline exercise describes a specific code path. It does not place the entire application in airplane mode.

## Before external work

Check the active model and destination before attaching content. Review connector permissions, recipient, proposed operation and any price. Pairing a wallet grants no automatic spending authority. A budget limits what can be proposed and does not replace payment approval. If an outcome is uncertain, inspect the prior receipt and provider history before retrying.

## When a check fails

Keep the original receipt private. Check the stage name and source revision. A static scan covers selected text files with size and count limits. It cannot certify every file or prove installation, live service availability or payment behavior. Investigate suspected credentials privately with the owner. Do not paste their values into logs or public issues.

Stop the rollout if the local exercise fails or a platform check is missing. Keep the last verified build and workspace backup. Contact [Desktop support](mailto:support@agoragentic.com) with the platform, version, failed stage and redacted steps. Never attach a full workspace, token, wallet data or unreviewed report.
