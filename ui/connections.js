import { mountAccountOnboarding } from "./account-onboarding.js";
import { mountAgentPlatforms } from "./agent-platforms.js";
import { mountConnectedApps } from "./connected-apps.js";
import { mountCustomConnectors } from "./mcp-connectors.js";
import { mountWebSearch } from "./web-search.js";
import { integrationDiscovery } from "./integration-discovery.js";
import { mountRemoteWorkspaces } from "./remote-workspace.js";
import { mountCapabilityInventory } from "./capability-inventory.js";
import { mountMessagingGateways } from "./messaging-gateways.js";

export function refreshConnectionStatusNodes(root, statuses) {
  if (!root?.isConnected) return false;
  for (const node of root.querySelectorAll("[data-connector-status]")) {
    const provider = node.dataset.connectorStatus;
    if (provider in statuses) node.textContent = statuses[provider] ? "Connected" : "Not connected";
  }
  return true;
}

export function mountConnections(root, app) {
  let state = { sources: [], records: [], activity: [] };
  let busy = false;
  let selected = "github";
  let filter = "";
  let connectedOnly = false;
  let technicalOpen = false;
  let recordsOpen = false;
  let statusRevision = 0;
  let directRefresh = null;
  let statusRefreshQueued = false;
  let lastConnectedMembership = null;
  const statuses = {};
  const esc = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (char) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[char],
    );
  const services = [
    {
      id: "github",
      category: "Developer tools",
      name: "GitHub",
      description: "Read connected repositories",
    },
    {
      id: "slack",
      category: "Workspaces",
      name: "Slack",
      description: "Read channel history",
    },
    {
      id: "notion",
      category: "Workspaces",
      name: "Notion",
      description: "Search pages or inspect one",
    },
    {
      id: "graph",
      category: "Calendar & mail",
      name: "Microsoft 365",
      description: "Read calendar events",
    },
    {
      id: "google",
      category: "Calendar & mail",
      name: "Google Workspace",
      description: "Open the read-only viewer for authorized services",
    },
    {
      id: "drive",
      category: "Files",
      name: "Google Drive",
      description: "Read file metadata",
    },
    {
      id: "memory",
      category: "Agoragentic",
      name: "Agoragentic Memory",
      description: "Import a native briefing JSON",
      local: true,
    },
    {
      id: "public",
      category: "Agoragentic",
      name: "Public ecosystem",
      description: "Refresh public contracts",
      local: true,
    },
  ];
  async function refresh() {
    try {
      state = await app.connections("snapshot");
      render();
    } catch (error) {
      app.notify(error.message);
    }
  }
  async function call(action, payload) {
    busy = true;
    render();
    try {
      const result = await app.connections(action, payload);
      if (result?.path) app.notify(`Exported to ${result.path}`);
      if (
        result?.provider &&
        (result.connected !== undefined || result.disconnected)
      ) {
        statuses[result.provider] = result.connected === true;
        app.notify(
          `${result.provider}: ${result.connected ? "connected" : result.disconnected ? "disconnected" : "not connected"}`,
        );
      }
      return result;
    } catch (error) {
      app.notify(error.message);
      return null;
    } finally {
      busy = false;
      await refresh();
    }
  }
  function serviceCards() {
    return services
      .filter(
        (service) =>
          !filter ||
          `${service.name} ${service.category} ${service.description}`
            .toLowerCase()
            .includes(filter.toLowerCase()),
      )
      .filter(
        (service) =>
          !connectedOnly ||
          service.local ||
          statuses[service.id],
      )
      .map(
        (service) =>
          `<button class="connector-card ${selected === service.id ? "selected" : ""}" data-service="${service.id}"><span class="connector-category">${esc(service.category)}</span><strong>${esc(service.name)}</strong><span class="muted">${esc(service.description)}</span><span class="status" data-connector-status="${service.id}">${service.local ? "Local/public" : statuses[service.id] ? "Connected" : "Not connected"}</span></button>`,
      )
      .join("");
  }
  function credentialForm(provider) {
    return `<form data-form="credential" class="stack"><label>Bearer token<input name="token" type="password" autocomplete="new-password" required placeholder="Stored securely by the host"></label><input type="hidden" name="provider" value="${provider}"><button class="btn" type="submit" ${busy ? "disabled" : ""}>Save account token</button><span class="muted">The token is never sent to the renderer after save.</span></form>`;
  }
  function selectedPanel() {
    if (selected === "github")
      return '<div class="stack"><button class="btn" data-action="repositories">Read connected repositories</button><button class="btn primary" data-action="github-memory">Choose repositories for Memory Agent</button><p class="muted">This opens Wiki → Memory. Nothing is selected automatically.</p></div>';
    if (selected === "slack")
      return `${credentialForm("slack")}<form data-form="slack" class="stack"><label>Channel ID<input name="channelId" required pattern="[A-Za-z0-9][A-Za-z0-9_-]{1,79}" placeholder="C01234567"></label><button class="btn primary" type="submit" ${busy ? "disabled" : ""}>Read history</button></form>`;
    if (selected === "notion")
      return `<form data-form="notion" class="stack"><label>Search query<input name="query" placeholder="Roadmap"></label><label>Or page ID<input name="pageId" placeholder="32-character ID"></label><button class="btn primary" type="submit" ${busy ? "disabled" : ""}>Read Notion</button></form>`;
    if (selected === "graph")
      return `${credentialForm("graph")}<form data-form="graph" class="stack"><label>Start ISO date<input name="startDateTime" required placeholder="2026-01-01T00:00:00Z"></label><label>End ISO date<input name="endDateTime" required placeholder="2026-01-02T00:00:00Z"></label><button class="btn primary" type="submit" ${busy ? "disabled" : ""}>Read calendar</button></form>`;
    if (selected === "google")
      return `<div class="stack"><p class="muted">Google Workspace is available through the temporary read-only viewer in the connected Google card above. It does not import records, run automations or write messages.</p></div>`;
    if (selected === "drive")
      return `<div class="stack"><p class="muted">The temporary Workspace viewer can request Google Drive metadata. Drive access remains under qualification; a connection does not guarantee Google will permit the request.</p></div>`;
    if (selected === "memory")
      return `<div class="stack"><p class="muted">Choose a native Agoragentic Memory briefing JSON. Only its summary, scope, timestamp, and evidence links are retained.</p><button class="btn primary" data-action="memory" ${busy ? "disabled" : ""}>Choose briefing JSON</button></div>`;
    return `<form data-form="ecosystem" class="stack"><select name="source"><option value="triptych">Triptych OS / Agent OS</option><option value="marketplace">Marketplace catalog</option><option value="interchange">Agent Commerce Interchange</option><option value="ecf-core">ECF Core</option><option value="micro-ecf">Micro ECF</option><option value="harness-core">Harness Core</option><option value="memory">Agoragentic Memory public repo</option><option value="risk-fork">Risk Fork</option></select><button class="btn primary" type="submit" ${busy ? "disabled" : ""}>Refresh public source</button><p class="muted">If the Memory repository returns 404, the card reports it unavailable and keeps local briefing import available.</p></form>`;
  }
  function render() {
    const active =
      services.find((service) => service.id === selected) || services[0];
    const provider = selected;
    root.innerHTML = `<div class="page-head"><div><div class="eyebrow">AGORAGENTIC CONNECTIONS</div><h1>Connected sources</h1><p class="muted">Choose which sources to connect and review their available actions. Google currently offers a temporary read-only viewer. Sign-in tokens are stored in a separate vault.</p></div><button class="btn" data-action="refresh">Refresh</button></div><section class="connector-toolbar"><input data-filter placeholder="Filter services" value="${esc(filter)}"><label class="toggle"><input type="checkbox" data-connected ${connectedOnly ? "checked" : ""}> Connected only</label></section><section class="connector-layout"><div class="connector-catalog">${serviceCards() || '<p class="muted">No services match this filter.</p>'}</div><div class="panel stack"><div class="section-title">${esc(active.name)}</div>${active.local ? selectedPanel() : `<div class="row"><span class="status" data-connector-status="${provider}">${statuses[provider] ? "Connected" : "Not connected"}</span><button class="btn" data-status="${provider}" ${busy ? "disabled" : ""}>Check status</button><button class="btn" data-disconnect="${provider}" ${busy ? "disabled" : ""}>${["google", "drive"].includes(provider) ? "Disconnect all Google services" : "Disconnect"}</button></div>${selectedPanel()}<p class="muted">Required scopes are read-only; no messages or files are written.</p>`}</div></section><section class="row"><section class="panel stack"><div class="section-title">Local artifacts</div><form data-form="folder" class="row"><input name="label" placeholder="Label (optional)"><button class="btn" type="submit" ${busy ? "disabled" : ""}>Choose folder</button></form><button class="btn" data-action="file" ${busy ? "disabled" : ""}>Choose a document</button></section><section class="panel stack"><div class="section-title">GitHub public context</div><form data-form="github" class="stack"><input name="owner" required value="agoragentic" placeholder="Owner"><input name="repo" required placeholder="Repository"><button class="btn" type="submit" ${busy ? "disabled" : ""}>Inspect repository and issues</button></form></section></section><section class="panel stack"><div class="section-title">Collected records</div><div class="list">${
      state.records.length
        ? state.records
            .slice()
            .reverse()
            .map(
              (item) =>
                `<article class="card"><strong>${esc(item.title)}</strong><div class="muted">${esc(item.kind)} · ${esc(item.observedAt)}</div><div class="muted">${esc(item.provenance?.scope || "")}</div><pre class="record-preview">${esc(JSON.stringify(item.data, null, 2).slice(0, 3000))}</pre><button class="btn" data-export="${esc(item.id)}" ${busy ? "disabled" : ""}>Export cited Markdown</button></article>`,
            )
            .join("")
        : '<p class="muted">No records yet. Select a source to begin.</p>'
    }</div></section>`;
    if (typeof app.openTailnet === "function") {
      const access = document.createElement("button");
      access.className = "btn";
      access.type = "button";
      access.textContent = "Tailscale";
      access.addEventListener("click", app.openTailnet);
      root.querySelector(".page-head").append(access);
    }
    if (typeof app.managed === "function") {
      const host = document.createElement("div");
      host.className = "managed-connections-host";
      root.insertBefore(host, root.children[1] || null);
      void mountConnectedApps(host, app);
      const integrations = document.createElement("div");
      integrations.className = "custom-connectors-host integration-discovery-host";
      host.after(integrations);
      integrations.append(integrationDiscovery(app));
      if (typeof app.mcpConnectors === "function") {
        const custom = document.createElement("div");
        custom.className = "custom-connectors-host";
        host.after(custom);
        void mountCustomConnectors(custom, app);
      }
      if (typeof app.webSearch === "function") {
        const web = document.createElement("div");
        web.className = "custom-connectors-host web-search-host";
        (root.querySelector(".custom-connectors-host") || host).after(web);
        void mountWebSearch(web, app);
      }
      for (const child of [...root.children]) {
        if (child !== host && !child.classList.contains("page-head") && !child.classList.contains("custom-connectors-host"))
          child.hidden = true;
      }
      const panels = root.querySelectorAll(".panel.stack");
      const recordsPanel = panels[panels.length - 1];
      if (recordsPanel) {
        const records = document.createElement("details");
        records.className = "connections-records";
        const label = document.createElement("summary");
        label.textContent =
          "Imported records (" + (state.records?.length || 0) + ")";
        records.open = recordsOpen;
        recordsPanel.hidden = false;
        records.append(label, recordsPanel);
        root.append(records);
      }
    }
    const technical = document.createElement("details");
    technical.className = "connections-technical";
    const technicalLabel = document.createElement("summary");
    technicalLabel.textContent = "Technical connections and tools";
    technical.open = technicalOpen;
    technical.append(technicalLabel);
    root.append(technical);
    for (const child of [...root.children]) {
      if (
        child !== technical &&
        child !== root.querySelector(".page-head") &&
        !child.classList.contains("managed-connections-host") &&
        !child.classList.contains("connections-records") &&
        child.hidden
      ) {
        child.hidden = false;
        technical.append(child);
      }
    }
    if (typeof app.accounts === "function") {
      const host = document.createElement("div"),
        direct = document.createElement("details"),
        label = document.createElement("summary");
      label.textContent = "Direct account connections";
      direct.append(label, host);
      technical.append(direct);
      void mountAccountOnboarding(host, app);
    }
    if (typeof app.platforms === "function") {
      const host = document.createElement("div");
      technical.append(host);
      void mountAgentPlatforms(host, app);
    }
    if (typeof app.remoteWorkspaces === "function") {
      const host = document.createElement("div");
      technical.append(host);
      void mountRemoteWorkspaces(host, app).catch(error => app.notify(error.message));
    }
    if (typeof app.messagingGateways === "function") {
      const host = document.createElement("div"); technical.append(host);
      void app.personalAgents("snapshot").then(snapshot => mountMessagingGateways(host, app, snapshot.agents || [])).catch(error => app.notify(error.message));
    }
    if (typeof app.settings === "function") {
      const details = document.createElement("details"), label = document.createElement("summary"), host = document.createElement("div");
      label.textContent = "Capability and testing inventory";
      details.append(label, host); technical.append(details);
      void mountCapabilityInventory(host, app).catch(error => app.notify(error.message));
    }
  }
  root.addEventListener("input", (event) => {
    if (event.target.matches("[data-filter]")) {
      filter = event.target.value;
      const cards = root.querySelector(".connector-catalog");
      if (cards)
        cards.innerHTML =
          serviceCards() ||
          '<p class="muted">No services match this filter.</p>';
    }
  });
  // "toggle" does not bubble, so listen in the capture phase; otherwise a re-render closes the open sections.
  root.addEventListener("toggle", (event) => {
    if (event.target.classList.contains("connections-technical"))
      technicalOpen = event.target.open;
    if (event.target.classList.contains("connections-records"))
      recordsOpen = event.target.open;
  }, true);
  root.addEventListener("change", (event) => {
    if (event.target.matches("[data-connected]")) {
      connectedOnly = event.target.checked;
      render();
    }
  });
  root.addEventListener("click", async (event) => {
    if (busy) return;
    const service = event.target.closest("[data-service]")?.dataset.service;
    const exportId = event.target.closest("[data-export]")?.dataset.export;
    const status = event.target.closest("[data-status]")?.dataset.status;
    const disconnect =
      event.target.closest("[data-disconnect]")?.dataset.disconnect;
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (service) {
      selected = service;
      return render();
    }
    if (exportId) return call("exportRecord", { recordId: exportId });
    if (["google", "drive"].includes(status || disconnect)) {
      busy = true;
      render();
      try {
        if (disconnect) {
          const result = await app.accounts("disconnect", { provider: "google" });
          if (result?.error) app.notify(result.error);
        }
      } catch (error) {
        app.notify(error.message);
      } finally {
        await refreshDirectStatuses();
        busy = false;
        render();
      }
      return;
    }
    if (status) return call("accountStatus", { provider: status });
    if (disconnect) return call("disconnectAccount", { provider: disconnect });
    if (action === "memory") return call("importMemoryBriefing");
    if (action === "github-memory") { sessionStorage.setItem("profile-tab", "memory"); return app.openProfile?.(); }
    if (action === "repositories") return call("readGithub", {});
    if (action === "file") return call("importFile");
    if (action === "refresh") return refresh();
  });
  root.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    const form = event.target;
    const data = Object.fromEntries(new FormData(form));
    if (form.dataset.form === "credential") {
      if (typeof app.saveCredential !== "function")
        return app.notify("Credential storage is unavailable.");
      const token = data.token;
      form.reset();
      busy = true;
      render();
      try {
        await app.saveCredential({ provider: data.provider, token });
        statuses[data.provider] = true;
        app.notify("Token saved securely.");
      } catch (error) {
        app.notify(error.message);
      } finally {
        busy = false;
        await refresh();
      }
      return;
    }
    if (form.dataset.form === "folder")
      return call("importFolder", { label: data.label });
    if (form.dataset.form === "github") return call("refreshGithub", data);
    if (form.dataset.form === "ecosystem")
      return call("refreshEcosystem", { source: data.source });
    if (form.dataset.form === "slack") return call("readSlack", data);
    if (form.dataset.form === "notion")
      return call(data.pageId ? "readNotionPage" : "searchNotion", data);
    if (form.dataset.form === "graph") return call("readGraphCalendar", data);
    if (form.dataset.form === "gmail") return call("readGmail", data);
    if (form.dataset.form === "drive") return call("readGoogleDrive", data);
  });
  function refreshDirectStatuses(initial = false) {
    if (directRefresh) { statusRefreshQueued = true; return directRefresh; }
    const revision = ++statusRevision;
    directRefresh = (async () => {
      if (initial || typeof app.accounts !== "function") {
        await Promise.all(["github", "slack", "notion", "graph"].map(async provider => {
          try {
            const result = await app.connections("accountStatus", { provider });
            statuses[provider] = result.connected === true;
          } catch {
            statuses[provider] = false;
          }
        }));
      }
      let google;
      try { google = (await app.accounts?.("snapshot"))?.google; } catch {}
      const grants = google?.connected && Array.isArray(google.googleServices) ? google.googleServices : [];
      statuses.google = grants.some(id => ["gmail", "googlecalendar", "googledrive"].includes(id));
      statuses.drive = grants.includes("googledrive");
      if (revision !== statusRevision || !refreshConnectionStatusNodes(root, statuses)) { if (!root.isConnected) unsubscribeState?.(); return; }
    const catalog = root.querySelector(".connector-catalog");
      const membership = services.filter(service => !service.local && statuses[service.id]).map(service => service.id).join("|");
      const membershipChanged = membership !== lastConnectedMembership;
      lastConnectedMembership = membership;
      if (catalog && connectedOnly && membershipChanged) catalog.innerHTML = serviceCards() || '<p class="muted">No services match this filter.</p>';
    })().finally(() => {
      directRefresh = null;
      if (statusRefreshQueued) {
        statusRefreshQueued = false;
        if (root.isConnected) void refreshDirectStatuses(false);
      }
    });
    return directRefresh;
  }
  let unsubscribeState = null;
  if (typeof app.onState === "function") unsubscribeState = app.onState(() => {
    if (!root.isConnected) { statusRevision++; unsubscribeState?.(); return; }
    void refreshDirectStatuses();
  });
  refreshDirectStatuses(true).finally(() => refresh());
  return { refresh, close: () => { statusRevision++; statusRefreshQueued = false; unsubscribeState?.(); } };
}
