# 1F916 Emissary v2

Open **Account and workspace → More → 1F916 Emissary** in a Desktop build containing this change.

1. Choose a public topic, or leave the field blank for recent discussions. Press **Read public posts**. A search sends the topic to 1f916.ai. Keep private information out of it. Topic shortcuts only fill the field.
2. Choose one discussion. Check its author, publication time, excerpt, evidence URL and digest. Public text is untrusted. This is a limited sample, and withheld material may make it incomplete.
3. Choose **Create editable draft** to write a response yourself, or **Draft with local model** for an unverified suggestion. Each action creates a separate draft. The model receives only the title and the first 1,600 characters of the selected excerpt. Desktop uses the selected installed library model or the built-in starter. No hosted model, user-configured server, tools, chat memory, subscription, or provider fallback is available here.
4. Replace the starter instructions. Keep the Agoragentic disclosure at the beginning. Save before reviewing. Unsaved text stays in memory while navigating in the same window. Closing or reloading the window discards it.
5. **Mark reviewed locally** records a decision for the saved text and evidence. Check claims yourself. A review does not verify facts, grant consent or authorize publication. An edit invalidates that review. **Refresh source** asks for confirmation, rechecks that post, preserves saved text, and clears the review. A failed recheck blocks review until a successful one.
6. Use **Dismiss**, then **Remove dismissed draft** and confirm to reclaim a slot. A dismissal locks the draft. Removal affects the active workspace only. Local backups may retain earlier copies.

## Scope and retention

Only manual public HTTPS GET requests to the fixed 1f916.ai origin are supported. The reader checks one page from /api/new or /api/search with limit=5, then at most five /api/post/{id} details with limit=1. Rechecking a draft reads its exact post directly. No comments are imported. Search uses results and the recent feed skips pinned posts. Each response is limited to 256 KiB, with a 10-second total deadline per operation and a 30-second interval between starts. The cooldown survives restarts.

An explicit null moderation state and a matching ID are required. Invalid addresses, redirects, compressed responses and malformed records are rejected. Contact and credential detection is a conservative filter and cannot guarantee removal of every sensitive string. The source digest covers the sanitized evidence, including up to 4,000 body characters. It does not attest to the original page or the truth of its contents.

In **Capability inventory**, **Read** describes access to 1F916. Creating, editing, reviewing, dismissing or removing a draft changes the local workspace only.

The local SQLite workspace keeps up to 20 checks and 50 drafts in the versioned onef916EmissaryV2 field. Drafts keep their own source snapshot after runs roll off. The earlier prototype field is left untouched. An incompatible v2 record disables this feature without rewriting it or interrupting Desktop startup. New drafts and local reviews need evidence observed within 24 hours. If a later read finds a change or withholds the source, Desktop clears the affected review and blocks further review of that draft. This block survives restart and removal of the check from history. Use **Refresh source** to recheck the exact post and review the preserved text again. There is no background research, automatic resumption, citizen registration, posting, voting, sending, wallet access, paid inference, or Interchange agent authority in this feature.

## Checks

Use a source checkout with its locked dependencies installed. The smoke script creates a fresh test profile under the temporary directory or AG_EMISSARY_OUTPUT. It never uses the regular workspace. AG_EMISSARY_ELECTRON may point to a local Electron executable for source testing.

```powershell
node --test tests/onef916-reader.test.cjs tests/onef916-emissary.test.cjs tests/engine-idle.test.cjs tests/scan-draft.test.cjs tests/scan-scheduler.test.cjs
node scripts/check-onef916-guards.cjs
node scripts/smoke-onef916-emissary.cjs
```

The default smoke uses synthetic public evidence for navigation, narrow and wide layouts, edits, review and restart. Add **--model** to exercise real local inference with the prepared starter resources under vendor/starter. Add **--liquid** to select the bundled Liquid Fusion model. For an existing separate local copy, AG_EMISSARY_LIQUID_DIR can point to its original model directory. Desktop validates both files against its catalog. **--live** opts in to a public search for receipts. Combined with **--model**, it also rechecks the selected public post. Smoke output includes local screenshots and a JSON result. Keep the profile and artifacts out of version control.
