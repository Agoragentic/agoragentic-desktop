# Two ways to use Golden Loop

## Improve a plan

1. In Desktop, choose **Customize → Use included offline starter** for an offline exercise. In a local chat, ask for a premortem of the [bicycle workshop](../tests/fixtures/local-premortem.json). Include the plan, audience and success criterion. Ask what failed six months later, what warned you and what to change today.
2. Check that the answer addresses new riders. A full class of experienced cyclists could hide a failure to serve beginners.
3. Write down one revision. For example, reserve six places for newcomers and ask registrants which repairs they have tried. This is an example human decision. A model's wording will vary.

Each field can contain up to 8192 characters. If a field is longer, shorten it and resubmit. Keep important constraints in the text. A long web address can appear as `[link]` in the displayed failure scenario. Each plan uses an empty folder of its own.

A plan review cannot start a routine or book the workshop. Confirm any subsequent action separately.

## Check a repository

In **Agoragentic tools**, open **Check a project folder → Check release readiness**. Choose a disposable project. Read the local findings, skipped stages and suggested fixes. **Save as Markdown** exports a report for your own review. Check paths and metadata before sharing it. This check never runs the selected project's test script.

From a trusted source checkout with the Node.js version in `.nvmrc` and dependencies installed, run `npm run proof:local`. This deterministic exercise calls Desktop's plan and release-check code. It uses a temporary fixture without starting Electron or a model. Expect `desktop.local-proof.v1`, a request for missing context, a completed plan, and a sample folder that changes from blocked or needing fixes to `ready` after the exercise adds sample files. The tool verifies all six local stages, three skips and unchanged inputs. A mismatch exits nonzero.

The proof compares the installed Golden Loop version with the Desktop dependency, lockfile and both component lists. In the receipt, check `referenceScoring`. The plain and reference scores should match. Adding a payment approval requirement should change the score. The check fails if the reference alone changes the visible assessment or if the requirement leaves the score unchanged. Compare `goldenLoopCoreSha256` between receipts to distinguish local builds that share a version number. This identifies the core module bytes. Package provenance and verification of the complete distribution archive remain separate checks.

Use `npm run proof:local -- --out workshop-proof.json` for a new receipt. Existing files are protected. The example review is written by a person. The result describes the synthetic project only.

## Audit this checkout

After reviewing the source and installing the locked dependencies with `npm ci --ignore-scripts`, run the repository check separately. Choose a private, fresh output directory outside the project for each baseline. The CLI uses its preceding audit in the same directory to show changes on a rerun.

```sh
node node_modules/agoragentic-premortem-golden-loop/bin/agoragentic-premortem-golden-loop.mjs audit --repo . --skip-network --ci --out ../desktop-audit --plan "Run an offline plan review and inspect its receipt" --audience "First-time Desktop users" --success "Make a concrete revision from a warning sign"
```

Read `audit-summary.md`, `golden-loop.json`, `local-receipt.json` and `closure-loop.md`. Inspect every warning. The local proof records the installed Golden Loop version and a SHA-256 hash of its scoring code. It checks the dependency against the lockfile and component inventory. Compare otherwise identical plans with and without a reference URL. The risk ranking should stay the same. A new constraint in the plan can change the result. Keep the original report and check the implementation used for any comparison. Fix the owning source or add the missing project files after review. Rerun with the same context and compare receipts. Never automatically apply a suggestion or run a script from an untrusted checkout.

Run `npm test` separately on a trusted tree. For an Agent OS handoff, review a local Micro ECF preview first and share only the minimum approved inputs. A preview provides no execution authority. Follow the [release checklist](RELEASING.md) for platform tests and installer verification.
