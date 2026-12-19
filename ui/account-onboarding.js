import { mountGoogleWorkspace } from "./google-workspace.js";
const PROVIDERS = [
  {
    id: "notion",
    label: "Notion",
    method: "Hosted MCP OAuth",
    scopes: "Pages and workspace context",
    help: "Ready to connect through Notion's hosted authorization.",
  },
  {
    id: "github",
    label: "GitHub",
    method: "Device flow or GitHub CLI",
    scopes: "Profile and read-only public context",
    help: "Uses the existing GitHub CLI when available, otherwise an approved OAuth client.",
  },
  {
    id: "google",
    label: "Google",
    method: "Desktop OAuth + PKCE",
    scopes: "Email address and the selected read-only service. Existing read-only services appear again for review.",
    help: "Optional read-only Workspace viewer for Gmail, Drive metadata and Calendar. Nothing is sent or copied into chat.",
  },
];
const make = (tag, className, text) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
};
function field(label, name, type = "text") {
  const wrapper = make("label", "field", label);
  const input = make("input");
  input.name = name;
  input.type = type;
  wrapper.append(input);
  return { wrapper, input };
}
export async function mountAccountOnboarding(root, app, { onConnected, onGoogleWorkspace } = {}) {
  root.replaceChildren();
  const panel = make("section", "panel account-onboarding");
  panel.append(
    make("h2", "section-title", "Connect accounts"),
    make(
      "p",
      "muted",
      "Optional accounts power imports and agent tools. Your account tokens stay in this computer's encrypted vault. Browser authorization is explicit.",
    ),
  );
  const cards = make("div", "account-cards");
  const workspaceHost = make("div", "google-workspace-host");
  workspaceHost.hidden = true;
  panel.append(cards);
  panel.append(workspaceHost);
  root.append(panel);
  let timer;
  let refreshing = false;
  const controls = new Map();
  const googleOptions = [["gmail", "Gmail"], ["googlecalendar", "Calendar events"], ["googledrive", "Drive metadata"]];
  let workspaceViewer = null;
  const openWorkspace = () => {
    if (onGoogleWorkspace) return onGoogleWorkspace();
    workspaceViewer?.dispose();
    cards.hidden = true; workspaceHost.hidden = false;
    workspaceViewer = mountGoogleWorkspace(workspaceHost, app, { onClose: () => { workspaceViewer = null; workspaceHost.hidden = true; cards.hidden = false; } });
  };
  const call = (action, payload) => {
    if (typeof app.accounts !== "function")
      return Promise.reject(new Error("Account connections are unavailable."));
    return app.accounts(action, payload);
  };
  function updateCard(provider, snapshot = {}) {
    const item = controls.get(provider.id);
    if (!item) return;
    const connected =
      snapshot.connected === true || snapshot.status === "connected";
    const pending =
      snapshot.status === "pending" || snapshot.status === "authorizing";
    item.status.textContent = connected
      ? `Connected${snapshot.account?.login ? ` as ${snapshot.account.login}` : snapshot.account?.email ? ` as ${snapshot.account.email}` : ""}`
      : pending
        ? `Waiting for browser approval${snapshot.userCode ? ` · code ${snapshot.userCode}` : ""}`
        : snapshot.error || snapshot.status || "Not connected";
    item.status.className = `status account-status ${connected ? "success" : pending ? "pending" : ""}`;
    const unavailable = provider.id === "google" && !snapshot.configured;
    item.connect.disabled = pending || unavailable;
    if (unavailable) item.status.textContent = "Google sign-in is unavailable in this build: publisher setup is not configured. Advanced users can supply a Google Desktop OAuth client below.";
    item.disconnect.hidden = !connected && !pending;
    item.cancel.hidden = !pending;
    const grants = Array.isArray(snapshot.googleServices) ? snapshot.googleServices : [];
    item.workspace.hidden = provider.id !== "google" || !connected || !grants.length;
    if (provider.id === "google") {
      item.service.disabled = pending || unavailable;
      if (connected) {
        const names = googleOptions.filter(([id]) => grants.includes(id)).map(([, name]) => name);
        item.status.textContent += names.length ? " · " + names.join(", ") : " · No Google services authorized";
      }
    }
    item.connect.textContent = connected
      ? "Reconnect"
      : provider.id === "notion"
        ? "Connect Notion"
        : "Connect in browser";
    if (provider.id === "google") item.connect.textContent = "Review access in Google";
    item.cliHint.hidden = !(provider.id === "github" && !snapshot.configured);
    if (snapshot.clientId && document.activeElement !== item.clientId)
      item.clientId.value = snapshot.clientId;
  }
  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      const snapshot = await call("snapshot");
      for (const provider of PROVIDERS)
        updateCard(provider, snapshot?.[provider.id] || {});
    } catch (error) {
      for (const item of controls.values())
        item.status.textContent = error.message;
    } finally {
      refreshing = false;
    }
  }
  for (const provider of PROVIDERS) {
    const card = make("article", "card account-card");
    card.append(
      make("h3", "", provider.label),
      make("p", "muted", provider.help),
    );
    const details = make("dl", "account-details");
    details.append(
      make("dt", "", "Method"),
      make("dd", "", provider.method),
      make("dt", "", provider.id === "google" ? "Workspace viewer scope" : "Scopes"),
      make("dd", "", provider.scopes),
    );
    card.append(details);
    const status = make("p", "status account-status", "Checking status…");
    const cliHint = make(
      "p",
      "muted account-cli-hint",
      "GitHub CLI was not confirmed yet; Connect will let the host choose the configured method.",
    );
    cliHint.hidden = true;
    card.append(status, cliHint);
    const form = make("form", "account-config");
    form.dataset.provider = provider.id;
    const client = field(
      provider.id === "github"
        ? "OAuth client ID (optional with GitHub CLI)"
        : "Client ID",
      "clientId",
    );
    const secret = field(
      "Client secret (stored encrypted locally)",
      "clientSecret",
      "password",
    );
    const json = make("textarea", "field");
    json.name = "clientJson";
    json.placeholder = "Google Desktop client JSON (optional)";
    json.hidden = provider.id !== "google";
    const redirect = field(
      "Registered localhost callback (optional)",
      "redirectUri",
    );
    redirect.wrapper.hidden = provider.id !== "google";
    const save = make("button", "btn", "Save configuration");
    save.type = "submit";
    if (provider.id === "notion") {
      client.wrapper.hidden = true;
      secret.wrapper.hidden = true;
      save.hidden = true;
    }
    form.append(client.wrapper, secret.wrapper, json, redirect.wrapper, save);
    card.append(form);
    const actions = make("div", "row");
    const connect = make("button", "btn", "Connect in browser");
    connect.type = "button";
    const cancel = make("button", "btn", "Cancel");
    cancel.type = "button";
    const disconnect = make("button", "btn", "Disconnect");
    disconnect.type = "button";
    const workspace = make("button", "btn", "Open read-only Workspace");
    workspace.type = "button";
    workspace.hidden = true;
    workspace.addEventListener("click", openWorkspace);
    const service = make("select", "field");
    if (provider.id === "google") {
      service.setAttribute("aria-label", "Google service");
      for (const [id, name] of googleOptions) {
        const option = make("option", "", name);
        option.value = id;
        service.append(option);
      }
      actions.append(service);
      disconnect.textContent = "Disconnect all Google services";
    }
    actions.append(connect, cancel, disconnect, workspace);
    card.append(actions);
    cards.append(card);
    controls.set(provider.id, {
      status,
      connect,
      cancel,
      disconnect,
      workspace,
      cliHint,
      service,
      clientId: client.input,
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      try {
        const data = Object.fromEntries(new FormData(form));
        await call("configure", { provider: provider.id, ...data });
        secret.input.value = "";
        json.value = "";
        await refresh();
      } catch (error) {
        app.notify?.(error.message);
        status.textContent = error.message;
      }
    });
    connect.addEventListener("click", async () => {
      try {
        await call("connect", provider.id === "google" ? { provider: "google", googleService: service.value } : { provider: provider.id });
        await refresh();
        onConnected?.(provider.id);
      } catch (error) {
        app.notify?.(error.message);
        status.textContent = error.message;
      }
    });
    cancel.addEventListener("click", async () => {
      await call("cancel", { provider: provider.id });
      await refresh();
    });
    disconnect.addEventListener("click", async () => {
      await call("disconnect", { provider: provider.id });
      await refresh();
    });
  }
  await refresh();
  timer = setInterval(() => {
    if (!root.isConnected) { workspaceViewer?.dispose(); return clearInterval(timer); }
    refresh().catch(() => {});
  }, 2500);
  return { refresh: () => refresh(), close: () => { clearInterval(timer); workspaceViewer?.dispose(); } };
}
