# Installed Risk Fork enforcement acceptance (owner approval required)

This is the one remaining Desktop qualification step. It is **not** performed by
source, PR or packaged-build tests. Do not run it against the owner's normal
profile without an explicit approval that names the exact build and profile.

## What is already proven

- Source: the enforcement and wiring test suites, including four critical-guard
  mutations and tests proving denied effects never dispatch.
- Packaged: both Windows and macOS installers built from the merge commit enforce
  by default; packaged acceptance receipts are retained in the release workflow
  (`risk-fork/receipt.json`) and record five covered routes, a gated tool receipt
  and false spend/remote/payment claims.

Installed acceptance additionally proves that the owner's actual installed copy
enforces, shows truthful status, and writes receipts without changing their data.

## Approval request (exact-action)

The owner must approve all of:

1. The exact build: version, platform, installer SHA-256 and source merge commit.
2. The exact profile: the data directory the installed app uses.
3. A verified backup of that data directory before launch, with the backup path
   recorded.

No provider, wallet, payment, deployment or publication action is part of this
check. Launching the app may still perform its configured update check and any
consented usage reporting; record those in the acceptance notes and, where
practical, disable them in the acceptance profile. They are outside the Risk Fork
enforcement claim.

## Procedure

1. Record the candidate: `version`, platform, installer SHA-256, merge commit,
   and `sha256sum` of the packaged app's `resources/app.asar` if extractable.
2. Quit the installed app. Copy the data directory to a fresh backup path,
   verify the copy (file count and hash), and record the path.
3. Install the exact approved installer (or run the approved unpacked build) and
   record the installed executable path and SHA-256.
4. Launch the installed app. Do not connect providers, wallets or connectors.
5. Open Settings → Risk Fork. Record: enforcing/observe state, policy revision,
   covered route list, receipt count, and the redacted receipts shown.
6. Run one harmless gated action through the normal UI (for example an assistant
   knowledge search over local data). Confirm a new receipt appears with route
   `assistant.tool`, outcome `allowed`, and no argument text.
7. Switch to observe and back to enforce; confirm the state label and receipt
   count behave truthfully, then leave the policy at enforce.
8. Quit and relaunch. Confirm the receipt count and policy revision persist.
9. Restore the verified backup if any acceptance step needs to be discarded, or
   keep the new state only with explicit owner approval.

## Pass criteria

- Installed build reports enforcing with the expected policy revision and covered
  routes.
- A harmless gated action appends a redacted receipt; no arguments or
  credentials appear in receipts.
- Restart preserves policy and receipts.
- No provider, wallet, purchase, payment, deployment or publication effect
  occurred. Background update checks and consented analytics, if observed, are
  recorded separately and are not part of the enforcement claim.

## Rollback

Before step 3, record the currently installed version and, where available, keep
its installer. To roll back, reinstall that recorded version and restore the
verified data backup. Keep the acceptance receipt and backup hashes in the
program record.
