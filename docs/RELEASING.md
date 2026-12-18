# Desktop releases

Agoragentic Desktop is built from [the public Desktop repository](https://github.com/Agoragentic/agoragentic-desktop). The Agoragentic site serves the download page at `/desktop/`. Release files belong on GitHub Releases. Keep working profiles, test data and private keys out of Git.

## Build and test

Use the Node.js version in `.nvmrc` to match the release workflows, along with npm and Rust. Run `npm ci` and `node --test tests/*.test.cjs`. On Windows run `npm run package:win`. On an Apple Silicon Mac run `bash scripts/package-mac.sh arm64`. Each packaging command verifies the archive against the source and launches the app with disposable profiles for chat, cancellation, storage, backup and isolated recovery checks. The Mac build also mounts the DMG and launches its app. Detailed Mac requirements are in [MAC.md](MAC.md).

Push a feature branch matching `codex/desktop-distribution-*`, push to `main`, or dispatch **Desktop release** to run both native builds. A branch build saves the verified files as workflow artifacts. It does not publish them to the update feed.

## Local evidence before a release

Before tagging a stable build, check the [Google Desktop publisher settings](CONNECTORS.md#publisher-configuration). Windows and Mac packaging require the matching Desktop client pair and check both Google sign-in buttons on a fresh profile. The packaged checks use simulated data. Record live account qualification separately.

The Windows and Mac builds include Liquid Fusion VL 2B, its paired F16 projector and license, plus the smaller Qwen fallback. Reuse the pinned Liquid cache by setting `AG_LIQUID_MODEL_DIR` to the absolute directory containing the two files. Verify each packaged model through the native setup checks. Check all final assets against the existing updater limit of 2,147,483,647 bytes before promotion.

1. Run the [synthetic proof and checkout audit](AGORAGENTIC_WORKFLOWS.md) on the release revision. Record tool version, source revision, test counts, skipped stages and one reviewed change. Resolve blockers before promotion.
2. The prepare job retains the synthetic proof as a workflow artifact. Confirm the version matches the tag. Only the fixture summary belongs there. Keep raw reports, user transcripts and absolute paths private.
3. Check the Windows and Mac jobs separately. A passing fixture cannot attest an installer, an update or a connected account. If results disagree, hold promotion and preserve the last verified version.

## Publish a stable version

1. Update the version in `package.json` and its lockfile. Commit and merge the tested source into the public repository's `main`.
2. For Windows Authenticode signing, configure `WINDOWS_CSC_LINK` and `WINDOWS_CSC_KEY_PASSWORD`, and set repository variable `DESKTOP_WINDOWS_PUBLISHER` to the certificate's common name. Leave both the certificate and publisher unset for an unsigned Windows installer and disclose that status in the release notes.
3. Restrict the GitHub Actions environment `desktop-macos-signing` to deployment tags matching `desktop-v*`. Store the base64-encoded Developer ID Application PKCS#12 file and its password as environment secrets `MACOS_CSC_LINK` and `MACOS_CSC_KEY_PASSWORD`. Set `DESKTOP_APPLE_SIGNING_IDENTITY` in that environment to the exact certificate name. Store `APPLE_ID` and `APPLE_APP_SPECIFIC_PASSWORD` as environment secrets and set the repository variable `DESKTOP_APPLE_TEAM` to your team ID. The stable Mac job checks the bundle signature, team, notarization and mounted disk image. Branch and preview builds use the unprivileged `desktop-build` environment.
4. Store the Ed25519 private key matching `src/update-public-key.pem` in the protected `desktop-production` environment secret `DESKTOP_UPDATE_KEY_PEM`. Configure environment protection and restrict release tags to maintainers. An SSH key used to sign Git commits serves a different purpose. Keep the original update key in protected offline storage.
5. Push the tag `desktop-v<version>` at the tested commit. The workflow checks its ancestry and version, builds both platforms, and publishes the versioned installer, DMG, Mac update archive, signed manifest and detached signature. Release versions are immutable. The publisher requires an existing remote tag and checks the signed manifest with the public key in that tag. For a local rehearsal, omit `--publish`.

Before promoting a stable release, publish the exact signed asset set as a non-latest prerelease and run the native upgrade acceptance matrix against unchanged published 0.19.1 and 0.19.2 clients. Set the clients' update feed through the supported Settings → Updates feed field to `https://github.com/Agoragentic/agoragentic-desktop/releases/download/desktop-v<version>`; do not patch `app.asar`, replace the public key, or use a loopback/test-key overlay. The candidate manifest may retain immutable website package URLs, while GitHub hosts the candidate manifest and signature. Acceptance receipts must bind source version, candidate version, exact candidate feed, platform, automatic relaunch and chat/receipt preservation. Promotion is the single GitHub release edit from prerelease to latest using the same tag and assets; never overwrite or retag a candidate.

The browser starts a download from `https://agoragentic.com/desktop/releases/<version>/<filename>`. The website redirects that request to the release asset. The signed manifest binds a size and SHA-256 digest to each immutable URL. Preview artifacts are identified in their release notes. The automatic update feed selects stable releases.

## Publish a public preview

Choose a new version and update [the preview release notes](PREVIEW.md). Create an annotated tag named `desktop-v<version>` whose first line begins with `[preview] `, then push the tag. For example, use `git tag -s desktop-v0.19.0 -m "[preview] Agoragentic Desktop 0.19.0"` followed by `git push origin desktop-v0.19.0`. The workflow builds both platforms, tests the installed Windows executable and the mounted Mac disk image, and signs the manifest in the protected environment. It publishes the result as a GitHub prerelease. The Mac bundle uses an ad-hoc signature. Neither a Developer ID certificate nor notarization is part of this preview route. Advance the version for the subsequent stable release.

## Verify the public download buttons

After promotion and cache refresh, run `node scripts/check-site-downloads.cjs` from the released checkout on a machine with Chrome. It checks the rendered Windows and Mac buttons and their versioned redirects with paced HEAD requests. It respects server cooldowns and stops after two retries. Verify the signed manifest and the three full package hashes separately.

## Existing installations

The packaged app checks `https://agoragentic.com/desktop/releases/manifest.json` one minute after launch and hourly thereafter while automatic checks are enabled. After HTTP 429 it respects Retry-After, retries brief waits at most twice and delays additional checks during a cooldown. For public verification, space requests, honor server cooldowns and reuse the downloaded manifest and hashes. Verify website links with HEAD before downloading each distinct file once. It verifies the detached manifest signature and the download, then offers **Restart to update**. Active work finishes first. Users can also check under **Settings → About**.

Installations that predate the updater or its public key need a one-time manual upgrade into their existing application folder. Keep the same app identity and data location when upgrading. Subsequent compatible installs can use the update feed. Portable or unwritable installations can follow the download link.
