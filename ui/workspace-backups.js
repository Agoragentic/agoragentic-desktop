export function mountWorkspaceBackups(host, { app }) {
  const el = (tag, text) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  };
  const card = el("section");
  card.className = "settings-card backup-card";
  const title = el("h3", "Backups & recovery");
  const note = el("p", "Desktop keeps up to three recent local snapshots. New snapshots and encrypted exports omit the Google connection. Older copies may still contain it. Other connections and wallet records can be sensitive. Models, attached files and browser profiles are separate.");
  note.className = "muted";
  const compatibility = el("p", "Use a current Desktop build. Older JSON-only versions cannot read newer SQLite workspaces.");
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
  pass.placeholder = "12 to 1024 characters";
  label.append(pass);

  const status = el("p");
  status.setAttribute("role", "status");
  const snapshot = el("p");
  snapshot.className = "muted";
  const row = el("div");
  row.className = "row";
  const preview = el("div");
  preview.className = "backup-preview";
  const history = el("details");
  const receipts = el("ol");
  history.append(el("summary", "Recent backup receipts"), receipts);
  history.hidden = true;
  let refreshVersion = 0;

  let busy = false;
  let restoreAction = null;
  const actions = [];
  function lock(value) {
    busy = value;
    pass.disabled = value;
    for (const b of actions) b.disabled = value;
    if (restoreAction) restoreAction.disabled = value;
  }
  function clearPreview() {
    restoreAction = null;
    preview.replaceChildren();
  }
  function takePassphrase() {
    const value = pass.value;
    pass.value = "";
    if (value.length < 12 || value.length > 1024) throw Error("Enter a passphrase of 12 to 1024 characters.");
    return value;
  }
  const action = (text, run) => {
    const button = el("button", text);
    button.type = "button";
    button.className = "btn";
    button.onclick = async () => {
      if (busy) return;
      lock(true);
      try { await run(); }
      catch (error) { status.textContent = error.message; }
      finally { lock(false); }
    };
    return button;
  };
  const total = (n, unit) => n + " " + unit + (n === 1 ? "" : "s");
  const counts = record => [total(record.conversations, "conversation"), total(record.messages, "message"),
    total(record.actionReceipts, "historical action receipt")].join(" · ");
  const inactive = skipped => "Left inactive · " + [
    total(skipped.chatSchedules, "chat schedule"), total(skipped.sourceScans, "source scan"), total(skipped.roomGoals, "room goal"),
  ].join(" · ");
  const preserved = "Settings, accounts, wallets and approvals on this computer stay as they are.";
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
    const source = el("details");
    source.append(
      el("summary", "Source profile: " + (proof.sourceProfile || "unavailable") + " · Archive details"),
      el("p", "Archive format " + proof.format + " · Desktop " + (proof.appVersion || "version unavailable")),
      digest,
    );
    detail.append(el("strong", counts(record)), el("p", "Created " + new Date(record.created).toLocaleString()), source);
    if (record.skipped) detail.append(el("p", inactive(record.skipped)));
    if (record.outcome === "restored") detail.append(el("p", preserved));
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
  actions.push(action("Export encrypted backup…", async () => {
    const passphrase = takePassphrase();
    status.textContent = "Choose where to save your backup.";
    const result = await app.settings("exportBackup", { passphrase });
    status.textContent = result.saved ? "Encrypted backup saved to " + result.path : "Export cancelled.";
  }), action("Preview a backup…", async () => {
    clearPreview();
    const passphrase = takePassphrase();
    status.textContent = "Choose a backup to preview.";
    const result = await app.settings("previewBackup", { passphrase });
    if (!result) {
      status.textContent = "Preview cancelled. No history was imported.";
      return;
    }
    status.textContent = "";
    const previous = result.previousRestoreAt;
    preview.append(provenanceDetails(result), el("p", result.explanation));
    if (result.restoreScope) preview.append(el("p", inactive(result.restoreScope.skipped)));
    if (previous) {
      preview.append(el("p", "This backup was already restored here on " + new Date(previous).toLocaleString() +
        ". Restoring again creates duplicate conversations."));
    }
    restoreAction = action(previous ? "Restore another copy as new conversations" : "Restore history as new conversations", async () => {
      pass.value = "";
      let restored;
      try {
        restored = await app.settings("restoreBackupHistory", { token: result.token });
      } finally {
        clearPreview();
      }
      const receipt = restored.receipt;
      status.textContent = "Restored " + (receipt ? counts(receipt) : total(restored.restored, "conversation")) +
        ". No past action was replayed. " + (receipt?.skipped ? inactive(receipt.skipped) + ". " : "") + preserved;
      void refreshReceipts();
    });
    preview.append(restoreAction);
    void refreshReceipts();
  }));
  row.append(...actions);

  card.append(title, note, compatibility, guide, label, row, preview, status, snapshot, history);
  host.append(card);
  void refreshReceipts();
}
