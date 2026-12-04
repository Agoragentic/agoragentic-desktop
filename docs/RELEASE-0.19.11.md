# Agoragentic Desktop 0.19.11

This update focuses on dependable execution, local privacy and workspace recovery.

- Scheduled work keeps a durable run identity across restart. Interrupted, uncertain and approval-waiting actions pause for review. Generic chat schedules pause if a chat becomes a repository conversation or room; use repository watches or room scheduled skills there.
- Cancel stops reply publication, including answers that arrive late. Supported local and OpenAI-compatible models show incremental text while they work.
- The Work view brings running jobs, schedules and attention items together with their owner, recorded model, last activity and next check.
- Profile learning and proactive triage stay on embedded models, including fallback. General hosted model settings cannot silently change their destination.
- Model changes preserve unrelated preferences, such as UI scale and idle timeout.
- Transactional SQLite replaces repeated full-workspace JSON writes. Long chat history loads in pages and the UI listens for state changes.
- Encrypted backup export, preview and history import are available in Privacy & data. Corruption recovery opens historical chats and receipts in a fresh profile without reactivating old approvals, jobs or accounts.
- Action receipts preserve uncertain outcomes. Required package dependencies are verified before launch, and native packaging includes chat, cancellation, restart and recovery checks.

Google and other account connections remain optional. The Google publisher setup is still undergoing transport, retention and account verification work; this release does not promise new public Google access. Local use does not require Google sign-in.

Backups cover workspace data; models, attachments and browser profiles are separate. After migration, older JSON-only builds do not see later SQLite work. See [reliability and recovery](RELIABILITY-AND-RECOVERY.md) before downgrading or restoring.

Windows remains unsigned unless a verified publisher certificate is configured. Stable Mac publication requires Developer ID signing and notarization. Signed update manifests and native upgrade acceptance remain required before stable promotion. Scheduled work runs while Desktop and the computer are running.
