# SignPath Foundation release audit

Audit date: 2026-12-02  
Reviewed baseline: `c0abe8eec776f0dbac552b47182660c4903e4239` (`main`, Desktop 0.19.8), plus the local Apache-2.0 candidate  
Scope: read-only eligibility and pipeline design review. No SignPath account, credential, CI run, or signing request was created.

## Decision

The baseline was not ready to apply. The current candidate adds the owner-approved Apache-2.0 `LICENSE`/`NOTICE` files and packages them. This does not relicense third-party dependencies: WalletConnect's Community License still blocks the current bundle. Public policy, installer disclosure and remaining dependency provenance also require resolution before applying.

The concrete remaining blockers are:

1. The public home/download/release surfaces do not contain the required **Code signing policy**. SignPath requires that policy to identify SignPath Foundation/SignPath, team roles, approvers, and the privacy policy (or the explicit no-unrequested-network-transfer statement).

There is a further installation-privacy gap: the app has an opt-in usage-reporting policy and disable control (`docs/USAGE-REPORTING.md`, README, and Settings), but the installer does not display that privacy policy or an installation option to disable the reporting feature. SignPath’s terms require both when software transfers user data to systems not specified by the user. This needs an explicit installer notice/choice or a documented decision that the first-party endpoint is user-specified before applying.

The component audit also identifies a separate eligibility blocker: the pinned production dependency `@walletconnect/sign-client@2.26.1` is recorded under a proprietary/non-OSI WalletConnect Community License, not Apache/MIT. SignPath’s free OSS conditions require an OSI-approved license without commercial dual licensing for all components. The dependency must be replaced, removed from the signed product, or legally/SignPath-reviewed under a different route before claiming Foundation eligibility. The exact pinned package license and redistribution terms remain part of that review.

These are eligibility findings, not a rejection prediction. SignPath retains project-specific acceptance discretion.

## Current release route

- Windows output is an NSIS installer plus ZIP through electron-builder (`package.json` `win.target`); `signExecutable` is false by default. The installer includes the packaged app and additional native/CLI resources.
- Stable GitHub Actions builds run on `windows-2022`, package, install and smoke-test the unsigned installer, then upload that installer as `desktop-windows`. The candidate job downloads those artifacts and publishes them; the later native-upgrade job qualifies the published candidate before stable promotion.
- macOS already has a separate Developer ID/notarization route. SignPath should be considered for the Windows Authenticode path only; do not send Apple artifacts or upstream binaries to it.
- The current workflow’s `contents: read`, tag ancestry/version checks, protected environments, exact candidate feed, native matrix, and promotion receipts are useful controls, but they do not themselves provide SignPath origin verification or signing approval.

## Feasible bounded route if eligibility is repaired

SignPath documents GitHub.com as a trusted build system. Its GitHub connector verifies that the build was performed by a GitHub workflow, obtains origin metadata from GitHub, requires the artifact to exist as a GitHub Actions artifact before signing, and for OSS projects requires preceding jobs to run on GitHub-hosted agents. The documented action is `signpath/github-action-submit-signing-request@v3` with a project/policy/API token, artifact ID, and `wait-for-completion`.

The Windows pipeline requirements, pending nested-file signing qualification, are:

1. Keep checkout, `npm ci`, native preparation, and Windows packaging in the existing hosted Windows job.
2. Upload the unsigned artifacts to GitHub Actions and submit the returned artifact ID to SignPath, using the archive layout approved for the selected artifact configuration. Do not assume an upload option or nested NSIS layout until the provider has qualified it. The signing action must wait for completion; every release still has a manual SignPath approval, so stable publishing cannot remain fully unattended.
3. Download the signed artifact into a clean path, verify Authenticode publisher and expected version, and run the existing install/smoke checks against the signed file. Upload only the signed artifact under the existing `desktop-windows` artifact name so candidate publication and native-upgrade receipts remain bound to the signed bytes.
4. Configure a SignPath artifact configuration from a real NSIS sample and manually review it. SignPath supports deep signing of nested composite files, but the configuration must explicitly exclude third-party/upstream components that should not be signed with the project certificate and may instead verify their existing signatures. Do not sign bundled upstream executables, model/runtime binaries, GitHub CLI, or other third-party artifacts as if they were Agoragentic-owned code.
5. Enable origin verification for `main`/release tags, include CI/build scripts in review scope, and require the signing approver to be distinct from routine authors where policy requires it. Preserve the existing candidate-before-promotion and native-upgrade gates.

The exact NSIS nested-file configuration, whether all own executables are signable after packaging, and the final SignPath policy slug must be qualified with a disposable sample and SignPath review. This audit does not claim that qualification was performed.

## NSIS and electron-builder qualification

The current repository disables electron-builder signing with `win.signExecutable: false`. electron-builder’s documented Windows route signs every executable and installer it produces; its `signExts` option can include additional `.dll`/`.node` files, and its NSIS lifecycle is generate → compile → sign installer → emit artifact. This is the cleanest route if SignPath’s signing request is integrated into the build before the installer is emitted, but SignPath’s GitHub action is artifact-based and runs after an artifact upload.

SignPath’s artifact configuration documentation explicitly supports deep signing of nested composite files, but the reviewed official documentation does not explicitly enumerate NSIS as a supported composite type. Therefore NSIS support and exact nested-file behavior remain unknown until SignPath accepts a representative sample or confirms it. The expected qualification shape is installer plus the project-owned executable(s), while upstream/third-party executables and libraries are excluded or checked for their existing signatures. Do not assume that signing only the outer NSIS `.exe` signs the installed `Agoragentic Desktop.exe`, uninstaller, or nested native helpers; verify each required file with Authenticode after download and install.

Two possible routes need investigation with SignPath:

- **Staged signing:** upload project-owned binaries during packaging, retrieve their signed versions, package the installer, and sign the installer. Integrating this with electron-builder's signing hooks, the generated uninstaller, GitHub artifact origin verification and manual approvals needs an end-to-end qualification; it is not an implemented or verified route.
- **Artifact route, conditional on confirmed NSIS support:** package unsigned, upload the exact artifact, have SignPath sign the outer and selected nested files, download the signed output, then run Authenticode verification, installation, smoke tests, and native-upgrade checks against that output. This is an unqualified design option, not a ready-to-run NSIS recipe; validate the action version, archive layout and nested artifact support with SignPath first. The candidate artifact must be replaced with the signed output; publishing the pre-signing artifact would invalidate the route.

The SignPath docs establish generic deep-signing capability but do not establish that NSIS or every Electron nested file is supported automatically. A disposable sample and SignPath confirmation are required to determine whether the uninstaller and packaged own binaries can be signed in one request. Upstream binaries must not be signed with the project certificate.

## Minimal installer disclosure proposal

The source behavior is currently suitable for a consent-gated disclosure: `src/usage-reporting.cjs` defaults to no consent, creates no reporting ID before opt-in, validates the exact seven-field payload, sends only after production/active checks, throttles one record per UTC day, and clears the ID/pending state on opt-out. `ui/usage-reporting.js` shows the endpoint, fields, exclusions, retention and opt-out behavior in Settings/Quick setup.

Before SignPath application, add a short NSIS installer page or a clearly visible pre-install notice that links to `docs/USAGE-REPORTING.md`/the public privacy URL and states: “Optional basic usage reporting is off by default; no reporting ID or report is created unless enabled in Desktop; it can be disabled later in Privacy & data.” The installer should not enable reporting, generate an ID, collect device/account identifiers, or make a telemetry request. If SignPath requires an installation-time checkbox rather than a notice for this data flow, make that checkbox default-off and map it to the same persisted consent setting; do not create a second consent state.

## Privacy and metadata

The current usage-reporting design is materially helpful: it is off by default, requires explicit consent, exposes a preview, uses a random consent-scoped ID, sends only version/platform/architecture/day/event fields, and provides opt-out clearing. The policy is documented at `docs/USAGE-REPORTING.md` and the release notes disclose the feature. Before application, make the installer disclosure/control satisfy the SignPath installation condition and ensure the code-signing policy links the privacy policy.

The Windows workflow already checks the expected publisher when a certificate is configured. A SignPath certificate would make SignPath Foundation the publisher, so `DESKTOP_WINDOWS_PUBLISHER` and the release verification must be set to the exact certificate subject selected by SignPath; do not retain a placeholder or silently accept any valid signer. Product name/version metadata must remain consistent across the installer and signed nested own binaries.

## Required pre-application checklist

- Choose and publish an OSI-approved license for the project; verify the intended license applies to all project-owned source/build scripts and there is no commercial dual license.
- Add a public **Code signing policy** section/link to the README, download page, and release notes/page with SignPath Foundation wording, committers/reviewers, approvers, and privacy-policy link.
- Add the installer privacy disclosure/disable path for opt-in reporting, then qualify it on a clean Windows profile.
- Produce one representative NSIS artifact and configure/review deep-signing rules; record which files are project-owned, third-party, or excluded/verified.
- Add the SignPath GitHub trusted-build system, project, signing policy, artifact configuration, API secret, and manual approver in SignPath; protect the signing environment and keep the token out of logs.
- Rework the Windows job so signed bytes—not the pre-signing artifact—feed install, smoke, candidate publication, and the native-upgrade matrix.
- Run a non-publishing rehearsal with a disposable sample, then request SignPath’s project-specific eligibility decision. Do not infer eligibility from a green local build.

## Evidence and sources

Repository evidence: `package.json` (Windows `nsis`, `signExecutable: false`, candidate `license: Apache-2.0` and packaged `LICENSE`/`NOTICE`), `.github/workflows/desktop-release.yml` (Windows build/upload and candidate/promotion ordering), `scripts/package-win.ps1`, `scripts/package-mac.sh`, `scripts/verify-package.cjs`, `tests/package-license.test.cjs`, `docs/RELEASING.md`, `README.md`, `docs/USAGE-REPORTING.md`, `src/usage-reporting.cjs`, and `ui/usage-reporting.js`.

## Local candidate verification

The owner selected Apache-2.0 on 2026-12-02. The candidate preserves third-party license terms, declares the project license in both package manifests, stages LICENSE/NOTICE on Windows and macOS, and requires the archived bytes to match their sources.

34 targeted tests passed: `package-license.test.cjs`, `mac-platform.test.cjs` and `tailnet-coordination.test.cjs`. The archive tests use inert fixtures for both platform layouts and reject missing or changed LICENSE and NOTICE files, including changed files with otherwise-valid ASAR integrity. PowerShell/Bash parsing, JavaScript syntax and `git diff --check` passed. An independent review found no remaining issue with the license packaging change.

These are local source and fixture checks, not a rebuilt installer, native Mac test, SignPath approval, signature or published release. The application form was inspected in Chrome; no application, account, credentials, permission grant or signing request was submitted. The form requires agreement to the Foundation Code of Conduct and personal-data processing, plus project reputation evidence.

Official SignPath sources reviewed 2026-12-02:

- [SignPath Foundation conditions and terms](https://signpath.org/terms): OSS license, maintenance/release/documentation, own-source/own-binary, privacy/install disclosure, roles, metadata, verifiable builds, and manual approval requirements.
- [SignPath trusted build systems](https://docs.signpath.io/trusted-build-systems/): trusted-build-system and origin-verification requirements.
- [SignPath GitHub connector](https://docs.signpath.io/trusted-build-systems/github/): GitHub-hosted build checks, artifact-before-signing flow, action inputs, and approval/wait behavior.
- [SignPath artifact configuration](https://docs.signpath.io/artifact-configuration/): nested/deep signing, third-party exclusions, metadata constraints, and sample review.
- [SignPath origin verification](https://docs.signpath.io/origin-verification/): repository/branch/commit/build-job/reproducibility checks and build-script review scope.
- [electron-builder Windows signing](https://www.electron.build/v26/docs/features/code-signing/code-signing-win/): NSIS/app signing and publisher verification.
- [electron-builder Windows configuration](https://www.electron.build/v26/docs/api/app-builder-lib.interface.windowsconfiguration/): `signExecutable` and `signExts` behavior.

## Workflow trace

Single-agent multi-lens Fable deep review; no subagents or external mutations. Lenses: eligibility/license, privacy/installer disclosure, NSIS/composite artifact routing, GitHub trusted-build/origin verification, release ordering, metadata, and third-party binary boundaries. This is a source-and-official-documents audit, not a SignPath account qualification, signing run, or CI qualification.
