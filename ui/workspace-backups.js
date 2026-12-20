export function mountWorkspaceBackups(host, { app }) {
  const el = (tag, text) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  };
  const card = el("section");
  card.className = "settings-card";
  const title = el("h3", "Backups & recovery");
  const note = el("p", "Desktop keeps three recent local snapshots. New snapshots and encrypted exports omit the Google connection. Older copies may still contain it. Other connections and wallet records can be sensitive. Models, attached files and browser profiles are separate.");
  note.className = "muted";
  const guide = el("details");
  const checklist = el("ol");
  for (const step of [
    "Keep a separate copy of attached files and models. Store your passphrase separately.",
    "Export the encrypted backup before changing computers or installing an older build.",
    "Use a current Desktop build to preview the backup. Compare the source, date and history counts.",
    "Restore once, open the imported conversations and check receipts before reconnecting accounts.",
  ]) checklist.append(el("li", step));
  guide.append(el("summary", "How to recover your history"), checklist);
  const label = el("label", "Backup passphrase");
  const pass = el("input");
  pass.type = "password";
  pass.autocomplete = "new-password";
  pass.minLength = 12;
  pass.placeholder = "At least 12 characters";
  label.append(pass);

  const status = el("p");
  status.setAttribute("role", "status");
  const snapshot = el("p");
  snapshot.className = "muted";
  const row = el("div");
  row.className = "row";
  const preview = el("div");
  const history = el("details");
  const receipts = el("ol");
  history.append(el("summary", "Recent backup receipts"), receipts);
  history.hidden = true;
  let refreshVersion = 0;

  const action = (text, run) => {
    const button = el("button", text);
    button.type = "button";
    button.className = "btn";
    button.onclick = async () => {
      button.disabled = true;
      try { await run(); }
      catch (error) { status.textContent = error.message; }
      finally { button.disabled = false; }
    };
    return button;
  };
  const counts = record => record.conversations + " conversations · " + record.messages + " messages · " + record.actionReceipts + " historical action receipts";
  function provenanceDetails(record) {
    const proof = record.provenance;
    const detail = el("div");
    const digest = el("p", "Archive SHA-256: ");
    const code = el("code");
    for (const [index, part] of proof.sha256.match(/.{1,16}/g).entries()) {
      if (index) code.append(el("wbr"));
      code.append(part);
    }
    digest.append(code);
    detail.append(
      el("p", "Created " + new Date(record.created).toLocaleString() + " · " + counts(record)),
      el("p", "Archive format " + proof.format + " · Desktop " + (proof.appVersion || "version unavailable") + " · Source profile: " + (proof.sourceProfile || "unavailable")),
      digest,
    );
    return detail;
  }
  async function refreshReceipts() {
    const version = ++refreshVersion;
    try {
      const current = await app.settings("backupStatus");
      if (version !== refreshVersion) return;
      if (current.lastError) snapshot.textContent = "Local snapshot needs attention: " + current.lastError;
      else if (current.lastBackup) snapshot.textContent = "Latest verified local snapshot: revision " + current.lastBackup.revision + ". " + current.scope;
      const rows = current.receipts || [];
      receipts.replaceChildren();
      history.hidden = rows.length === 0;
      for (const record of rows) {
        const item = el("li");
        const summary = record.outcome === "restored" ? "History restored" : "Backup verified and previewed";
        item.append(el("strong", summary + " · " + new Date(record.at).toLocaleString()), provenanceDetails(record));
        receipts.append(item);
      }
    } catch (error) {
      if (version === refreshVersion) snapshot.textContent = "Could not read backup status: " + error.message;
    }
  }
  row.append(action("Export encrypted backup…", async () => {
    if (pass.value.length < 12) throw Error("Enter a passphrase with at least 12 characters and keep it somewhere safe.");
    try {
      const result = await app.settings("exportBackup", { passphrase: pass.value });
      status.textContent = result.saved ? "Encrypted backup saved to " + result.path : "Export cancelled.";
    } finally { pass.value = ""; }
  }), action("Preview a backup…", async () => {
    preview.replaceChildren();
    status.textContent = "";
    try {
      const result = await app.settings("previewBackup", { passphrase: pass.value });
      if (!result) return;
      preview.append(provenanceDetails(result), el("p", result.explanation));
      if (result.restoreScope) {
        const { skipped, compatibility } = result.restoreScope;
        preview.append(el("p", "Left inactive · " + skipped.chatSchedules + " chat schedules · " +
          skipped.sourceScans + " source scans · " + skipped.roomGoals + " room goals"), el("p", compatibility));
      }
      preview.append(action("Restore history as new conversations", async () => {
        const restored = await app.settings("restoreBackupHistory", { token: result.token });
        preview.replaceChildren();
        status.textContent = "Restored " + restored.restored + " conversations. Existing work was preserved. No past action was replayed.";
        void refreshReceipts();
      }));
      void refreshReceipts();
    } finally { pass.value = ""; }
  }));

  card.append(title, note, guide, label, row, preview, status, snapshot, history);
  host.append(card);
  void refreshReceipts();
}
