# Desktop capability inventory

Open **Capability inventory** for the Desktop routes in this build. Search by name, action, or access requirement, or filter by category. Expand **Details and evidence** to see the bound source and test files.

The inventory combines the assistant and personal-agent tool catalogs, hosted provider and subscription runtime registries, managed account catalog, and explicit bindings for other Desktop routes. An entry's availability describes what ships in source. Its default describes whether Desktop includes the feature, starts with it off, or requires setup. Your current configuration and any applicable agent permission, account grant, approval, or provider policy still determine what you can use.

The 112 upstream integration-directory entries are pinned discovery references. They do not represent 112 executable Desktop connectors. Google Workspace has a temporary read-only viewer during its pilot, while managed Google content routes are held. Granola, Higgsfield, and fal.ai have authorization-only entries. Direct GitHub and Notion workflows use selected sources and separate review for supported writes. Other managed entries provide the narrower actions shown in the inventory.

## How to read the evidence

- **Source files** name the implementation and registry bindings. SHA-256 values in the generated JSON cover the referenced files with LF-normalized UTF-8 text.
- **Test files** establish that a fixture is present. Generation does not execute tests, inspect a user's account, or confer a passing result.
- **Prior live observation** names the build, platform, and bounded operation recorded in a referenced document. It does not qualify other actions, accounts, platforms, or this build. Remote workspace, runtime capability display, and backup provenance rows have no current-build live qualification asserted by the inventory.

See [Optional account connections](CONNECTORS.md), [Runtime capabilities](RUNTIME-CAPABILITIES.md), and [Backup provenance](BACKUP-PROVENANCE.md) for the operating details.

## Regenerate after changes

Run `node scripts/generate-capability-inventory.cjs` after editing the catalog declarations or bound files. Run `node scripts/generate-capability-inventory.cjs --check` to verify the checked-in JSON. Missing files, invalid defaults, duplicate rows, and outdated hashes fail verification. Keep provider outcomes separate from source changes and add a historical observation only with evidence for its exact scope.
