# Component provenance

`src/component-manifest.json` is deterministic metadata generated from the
production closure in `package-lock.json`, direct dependency declarations in
`package.json`, the selected vendored source trees, `src/upstream-integrations.json`,
and `THIRD-PARTY-NOTICES.txt`.

Run `node scripts/generate-component-manifest.cjs --check` to fail on lock,
vendored-source, catalog, or notice-reference drift. Run the same script without
`--check` only when an intentional local manifest refresh is authorized.

The script exports `verify(repoRoot)`, which performs the same normalized-LF
comparison for package verification callers. It throws on missing or drifted
manifest bytes and on a package/package-lock root identity mismatch.

Package entries include optional platform packages even when the current host
does not install or ship that platform variant. The manifest records exact lock
version, integrity, and license metadata; it does not promise that every entry
ships in every installer.

Vendored source hashes use UTF-8 text with CRLF/CR normalized to LF and ordinal
path ordering so Windows and macOS checkouts produce the same digest. Symlinks
and unsupported directory entries fail closed. Upstream commit or tag references
extracted from `THIRD-PARTY-NOTICES.txt` are marked `declared-not-source-verified`;
the manifest does not claim byte equality with an upstream checkout. The
integration catalog is pinned by repository, commit, version, and normalized
digest for discovery only. Catalog entries do not grant executable authority.
