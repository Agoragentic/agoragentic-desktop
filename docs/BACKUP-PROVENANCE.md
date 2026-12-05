# Backup provenance

Open **Settings → Backups & recovery → Preview a backup** and enter the archive passphrase. Desktop verifies the encrypted archive before showing its creation time, archive format, exporting app version, source profile label, SHA-256 digest, and the number of conversations, messages, and historical action receipts.

The source label is derived from the source workspace's local identifier. It stays the same across exports from that workspace and exposes no profile path or account name. Older archives can still be opened. Their app version and source label display as unavailable. The digest covers the exact encrypted file bytes, so you can compare it with a digest you already trust. Metadata is authenticated with the archive passphrase. It does not establish the identity of the person who exported it.

**Restore history as new conversations** adds inert chat history and historical receipts to the current workspace. It does not activate connections, wallets, approvals, schedules, or running jobs. The export is a full encrypted workspace snapshot and can include sensitive records. Store the archive and its passphrase securely. Models, attached files, and browser profiles are separate from the archive.

**Recent backup receipts** retains the last 32 verified previews and successful restores in the current workspace. Each receipt records the outcome, time, archive provenance, and counts. A restore receipt commits in the same transaction as the imported history. If that transaction fails, the history and receipt both roll back and you can retry the open preview until it expires. A preview expires after ten minutes and must be reopened after restarting Desktop. A saved preview receipt cannot authorize a restore.
