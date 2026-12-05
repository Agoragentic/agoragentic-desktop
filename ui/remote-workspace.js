const el = (tag, text = "", cls = "") => { const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
export async function mountRemoteWorkspaces(root, app) {
  const panel = el("details", "", "panel stack"), summary = el("summary", "Remote workspaces"), status = el("p", "", "status"), hosts = el("div", "", "stack"), preview = el("div", "", "stack");
  status.setAttribute("role", "status");
  panel.append(summary, el("p", "Browse selected conversations, installed local models and schedule status on another Desktop. Reads never run agents or approve actions.", "muted"), status, hosts, preview);
  root.append(panel);
  let revision = 0, snapshotRevision = 0, closed = false;
  const requests = new Set();
  const close = () => { if (closed) return; closed = true; revision++; snapshotRevision++; observer?.disconnect(); for (const requestId of requests) void app.remoteWorkspaces("cancelRead", { requestId }).catch(() => {}); requests.clear(); };
  const observer = typeof MutationObserver === "function" ? new MutationObserver(() => { if (!panel.isConnected) close(); }) : null;
  observer?.observe(document.body, { childList: true, subtree: true });
  const action = (label, fn) => { const b = el("button", label, "btn"); b.type = "button"; b.onclick = async () => { b.disabled = true; try { await fn(); } catch (e) { if (panel.isConnected) status.textContent = e.message; } finally { b.disabled = false; } }; return b; };
  const field = (label, type = "text", value = "") => { const l = el("label", label), i = el("input"); i.type = type; i.value = value; l.append(i); return { label: l, input: i }; };
  async function refresh() {
    const generation = ++snapshotRevision;
    const data = await app.remoteWorkspaces("snapshot");
    if (closed || !panel.isConnected || generation !== snapshotRevision) return;
    hosts.replaceChildren();
    for (const row of data.connections) {
      const card = el("article", "", "card stack"), bar = el("div", "", "row");
      card.append(el("strong", row.label || "Remote Desktop"), el("p", (row.ssh ? "SSH · " + row.ssh.host : row.url) + " · " + row.hostId, "muted"));
      const query = field("Search selected conversations");
      async function read(operation, params = {}) {
        const current = ++revision; status.textContent = "Reading " + operation + "…";
        for (const requestId of requests) void app.remoteWorkspaces("cancelRead", { requestId }).catch(() => {});
        const requestId = crypto.randomUUID(); requests.add(requestId);
        let result;
        try { result = await app.remoteWorkspaces("read", { id: row.id, requestId, operation, query: params }); }
        catch (error) { if (!closed && panel.isConnected && current === revision) status.textContent = error.message; return; }
        finally { requests.delete(requestId); }
        if (closed || !panel.isConnected || current !== revision) return;
        preview.replaceChildren(el("h3", row.label || "Remote Desktop"), el("p", "Read-only snapshot · " + new Date(result.observedAt).toLocaleString(), "muted"));
        for (const item of result.data.entries || []) {
          const entry = el("article", "", "card stack");
          if (operation === "sessions") entry.append(el("strong", item.title || "Conversation"), el("p", item.messageCount + " messages", "muted"), action("View messages", () => read("messages", { id: item.id })));
          else if (operation === "messages") entry.append(el("strong", item.role), el("p", item.content));
          else if (operation === "models") entry.append(el("strong", item.label), el("p", item.provider, "muted"));
          else entry.append(el("strong", (item.kind || "Schedule") + " · " + (item.enabled ? "Enabled" : "Paused")), el("p", "Next: " + (item.next ? new Date(item.next).toLocaleString() : "No timed check") + " · Last result: " + (item.lastRun?.result || "No run recorded")));
          preview.append(entry);
        }
        if (!result.data.entries?.length) preview.append(el("p", "No matching records."));
        if (result.data.next !== null && result.data.next !== undefined) preview.append(action("Next page", () => read(operation, { ...params, offset: result.data.next })));
        status.textContent = "Read completed. No remote action was executed.";
      }
      bar.append(action("Search", () => read("sessions", { query: query.input.value })), action("Models", () => read("models")), action("Schedules", () => read("schedules")), action("Disconnect", async () => { revision++; preview.replaceChildren(); await app.remoteWorkspaces("disconnect", { id: row.id }); await refresh(); }));
      card.append(query.label, bar); hosts.append(card);
    }
    const sharing = el("details", "", "card stack"); sharing.append(el("summary", data.sharing.enabled ? "Sharing this Desktop · on" : "Share selected conversations"));
    const checkboxes = data.conversations.map(c => { const f = field(c.title || "Conversation", "checkbox"); f.input.checked = data.sharing.conversationIds.includes(c.id); sharing.append(f.label); return { id: c.id, input: f.input }; });
    const port = field("Local workspace port", "number", String(data.sharing.port || 18766)), acknowledge = field("Allow paired readers to see all text in these conversations, their schedule status and this Desktop’s local model names", "checkbox");
    const key = field("New access key · shown once", "password"); key.input.readOnly = true;
    const identity = el("p", data.sharing.hostId ? "This Desktop’s host identity: " + data.sharing.hostId : "Enable sharing to create this Desktop’s host identity.", "muted");
    identity.setAttribute("data-remote-host-identity", "");
    sharing.append(el("p", "The listener uses 127.0.0.1 only. Connect through SSH, or an HTTPS proxy you manage. Sharing and paired connections persist after restart. Anyone with this key and transport access can read the selected text.", "muted"), port.label, acknowledge.label,
      identity, action("Enable sharing / replace access key", async () => { const result = await app.remoteWorkspaces("share", { conversationIds: checkboxes.filter(c => c.input.checked).map(c => c.id), port: Number(port.input.value), confirmReadAccess: acknowledge.input.checked }); if (closed || !panel.isConnected) return; key.input.value = result.accessKey; identity.textContent = "This Desktop’s host identity: " + result.sharing.hostId; sharing.querySelector("summary").textContent = "Sharing this Desktop · on"; status.textContent = "Sharing enabled on 127.0.0.1:" + result.sharing.port + ". Save the access key privately. Previous keys no longer work."; }), key.label,
      action("Stop sharing", async () => { key.input.value = ""; await app.remoteWorkspaces("stopSharing"); status.textContent = "Sharing stopped. The saved access key has been revoked."; await refresh(); }));
    hosts.append(sharing);
  }
  const add = el("details", "", "card stack"), transport = el("select");
  for (const [value, label] of [["https", "HTTPS / local tunnel"], ["ssh", "SSH host"]]) { const o = el("option", label); o.value = value; transport.append(o); }
  transport.setAttribute("aria-label", "Remote connection method");
  const url = field("Server origin", "url", "https://"), host = field("SSH host or alias"), user = field("SSH username (optional)"), sshPort = field("SSH port", "number", "22"), workspacePort = field("Remote workspace port", "number", "18766"), token = field("Workspace access key", "password"), review = el("div", "", "stack");
  add.append(el("summary", "Connect another Desktop"), transport, url.label, host.label, user.label, sshPort.label, workspacePort.label, token.label,
    el("p", "SSH uses your existing keys and verified known_hosts. Desktop never asks for an SSH password or accepts an unknown host key.", "muted"), action("Check server", async () => {
      review.replaceChildren();
      const found = await app.remoteWorkspaces("probe", { transport: transport.value, url: url.input.value, token: token.input.value, ssh: { host: host.input.value, user: user.input.value, port: Number(sshPort.input.value), workspacePort: Number(workspacePort.input.value) } });
      token.input.value = "";
      if (!panel.isConnected) return;
      review.append(el("p", "Confirm this identity on the other Desktop before connecting: " + found.hostId), el("p", found.label, "muted"), action("Confirm host and connect", async () => { await app.remoteWorkspaces("connect", { ticket: found.ticket, confirmHostId: found.hostId }); review.replaceChildren(); await refresh(); }));
    }), review);
  const showTransport = () => { url.label.hidden = transport.value === "ssh"; for (const f of [host, user, sshPort, workspacePort]) f.label.hidden = transport.value !== "ssh"; review.replaceChildren(); };
  transport.onchange = showTransport; showTransport(); panel.append(add); await refresh(); return { close, refresh };
}
