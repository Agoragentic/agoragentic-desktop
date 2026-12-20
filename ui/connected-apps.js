import { appBlocked, appCapabilities, supportLabel, titles } from "./connector-support.js";
import { mountGoogleWorkspace } from "./google-workspace.js";

const PROVIDERS = [
  ["gmail", "Gmail", "Email search and read-only message context"],
  ["github", "GitHub", "Repositories, issues, and public work context"],
  ["notion", "Notion", "Pages and workspace context"],
  ["googledrive", "Google Drive", "File titles and metadata only"],
  ["googlecalendar", "Google Calendar", "Read-only events and availability"],
  ["slack", "Slack", "Read-only channels and messages"],
  ["outlook", "Outlook", "Read-only mail and calendar context"],
];

// Catalog grouping, in the order people scan for apps.
export const CATEGORIES = [
  ["mail", "Mail & Calendar", ["gmail", "outlook", "googlecalendar", "calendly"]],
  ["meetings", "Meetings", ["googlemeet", "granola_mcp", "microsoft_teams"]],
  ["files", "Files & Docs", ["googledrive", "onedrive", "notion"]],
  ["productivity", "Productivity", ["github", "linear"]],
  ["messaging", "Messaging", ["slack", "discordbot", "facebook"]],
  ["design", "Design & Creative", ["figma", "canva"]],
  ["multimodal", "Multimodal", ["higgsfield_mcp", "fal_ai"]],
];
// Monogram tiles in each service's colour: [background, glyph, optional text colour].
const BRAND = {
  gmail: ["#ea4335", "M"],
  outlook: ["#0a64c9", "O"],
  googlecalendar: ["#1a73e8", "31"],
  calendly: ["#006bff", "C"],
  googlemeet: ["#00897b", "M"],
  granola_mcp: ["#5b8c2a", "G"],
  microsoft_teams: ["#5059c9", "T"],
  googledrive: ["#1fa463", "D"],
  onedrive: ["#0364b8", "O"],
  notion: ["#e9e9e7", "N", "#111"],
  github: ["#f0f3f6", "GH", "#111"],
  linear: ["#5e6ad2", "L"],
  slack: ["#4a154b", "S"],
  discordbot: ["#5865f2", "D"],
  facebook: ["#1877f2", "f"],
  figma: ["#a259ff", "F"],
  canva: ["#00c4cc", "C"],
  higgsfield_mcp: ["#c6f432", "H", "#111"],
  fal_ai: ["#ec0648", "fal"],
};

export function categoryOf(id) {
  return CATEGORIES.find(([, , ids]) => ids.includes(id))?.[0] || "other";
}

const make = (tag, className, text) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
};

function brandTile(id, label) {
  const [bg, glyph, fg] = BRAND[id] || ["#2b3a52", String(label || id).slice(0, 1).toUpperCase()];
  const tile = make("span", "app-tile", glyph);
  tile.style.background = bg;
  if (fg) tile.style.color = fg;
  tile.setAttribute("aria-hidden", "true");
  return tile;
}

export async function mountConnectedApps(root, app, { continueToLocal, picker = false } = {}) {
  root.replaceChildren();
  const panel = make("section", "panel connected-apps");
  const heading = make("div", "connected-apps-head");
  heading.append(
    make("h2", "section-title", "Connect your workspace"),
    make(
      "p",
      "muted",
      "Connect an account to use the actions shown. Your permissions still apply. Google is read-only and its results stay out of agent chats.",
    ),
  );
  const keyDetails = make("details", "managed-key");
  const keySummary = make("summary", "", "Advanced · Composio key for other apps");
  const keyForm = make("form", "row");
  const key = make("input", "field");
  key.type = "password";
  key.name = "apiKey";
  key.placeholder = "Composio project API key";
  key.setAttribute("aria-label", key.placeholder);
  key.autocomplete = "off";
  const save = make("button", "btn primary", "Save key");
  save.type = "submit";
  const keyStatus = make("span", "status");
  const dashboard = make("button", "btn", "Open Composio dashboard");
  dashboard.type = "button";
  dashboard.onclick = () => call("openProjectSettings").catch((e) => app.notify(e.message));
  keyForm.append(key, save, dashboard);
  keyStatus.setAttribute("role", "status");
  keyDetails.append(keySummary, keyForm);
  heading.append(keyDetails, keyStatus);
  panel.append(heading);

  // Toolbar: category chips, search and a Connected-only switch.
  const toolbar = make("div", "app-catalog-toolbar");
  const chips = make("div", "app-chips");
  chips.setAttribute("role", "toolbar");
  chips.setAttribute("aria-label", "App categories");
  const catalogSearch = make("input", "field managed-catalog-search");
  catalogSearch.type = "search";
  catalogSearch.placeholder = "Search apps or actions";
  catalogSearch.setAttribute("aria-label", "Search apps");
  const onlyLabel = make("label", "app-only-toggle");
  const onlyConnected = make("input");
  onlyConnected.type = "checkbox";
  onlyConnected.setAttribute("role", "switch");
  onlyLabel.append(onlyConnected, make("span", "", "Connected only"));
  const categorySelect = make("select", "app-category-select");
  categorySelect.setAttribute("aria-label", "App categories");
  categorySelect.addEventListener("change", () => {
    category = categorySelect.value;
    render();
  });
  toolbar.append(chips, categorySelect, catalogSearch, onlyLabel);
  const hint = make("div", "connected-apps-empty");
  const cards = make("div", "app-catalog");
  const workspaceHost = make("div", "connected-google-workspace");
  workspaceHost.hidden = true;
  const notice = make("p", "status error");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  panel.append(toolbar, notice, hint, cards, workspaceHost);

  const footer = make("div", "row connected-apps-footer");
  const refresh = make("button", "btn", "Refresh connections");
  refresh.type = "button";
  const local = make("button", "btn", "Continue to local model");
  local.type = "button";
  local.addEventListener("click", () => continueToLocal?.());
  footer.append(refresh);
  if (continueToLocal) footer.append(local);
  panel.append(footer);
  root.append(panel);

  let sharing = {};
  let state = { configured: false, providers: [] };
  let workspaceViewer = null;
  let timer,
    lastView = "",
    requested = null,
    searchTerm = "",
    category = "all",
    openMenuId = null, // keeps a ⋯ menu open across the 4-second refresh
    profileEmpty = false; // true when nothing has been learned yet, to offer the profile step
  const call = (action, payload) =>
    typeof app.managed === "function"
      ? app.managed(action, payload)
      : Promise.reject(new Error("Managed connections are unavailable."));
  // Direct sign-in, with nothing to paste: Google for Gmail, Calendar and Drive; GitHub; Notion. Composio (which
  // needs a project key) is used only for the other apps, or when direct sign-in isn't set up in this build.
  const DIRECT = { gmail: "google", googlecalendar: "google", googledrive: "google", github: "github", notion: "notion" };
  const SIGN_IN = { google: "Google", github: "GitHub", notion: "Notion" };
  const direct = {};
  let generation = 0, closed = false, refreshing = false;

  // Only read local snapshots. A slow or unavailable source must not preserve
  // a previous grant or imply that the publisher is missing.
  async function check(read) {
    let deadline;
    try {
      return await Promise.race([
        read(),
        new Promise(resolve => { deadline = setTimeout(() => resolve(null), 8000); }),
      ]);
    } catch { return null; }
    finally { clearTimeout(deadline); }
  }
  async function account(provider) {
    if (typeof app.accounts !== "function") return provider === "google" ? null : undefined;
    const value = await check(() => app.accounts("status", { provider }));
    return typeof value?.configured === "boolean" ? value : null;
  }
  function directState(id) {
    const p = DIRECT[id], d = p && direct[p];
    if (!d || (!d.configured && !d.connected)) return null;
    // A declined sign-in can return an error alongside an older valid grant.
    // OAuth lists only usable services. A failed status read returns no grant.
    const connected = d.status !== "pending" && d.connected === true && (p !== "google" ||
      (Array.isArray(d.googleServices) && d.googleServices.includes(id)));
    return { id, direct: p, connected, status: d.status === "pending" ? "pending" : connected ? "connected" : "ready", error: d.error || null, canRead: false };
  }
  function providerState(id) {
    const viaComposio = state.providers.find((item) => item.id === id);
    // An older managed Google link is not a grant for the native Workspace viewer.
    const unknown = { id, unverified: true };
    if (DIRECT[id] === "google") return direct.google === null ? unknown : directState(id) || { id, connected: false, status: "not_configured" };
    if (viaComposio && isConnected(viaComposio)) return viaComposio;
    if (direct[DIRECT[id]] === null) return unknown;
    if (state.unverified) return directState(id) || unknown;
    return (
      directState(id) || viaComposio || {
        id,
        status: state.configured ? "ready" : "not_configured",
      }
    );
  }
  const isConnected = (item) => item.connected === true || item.status === "connected";
  const isPending = (item) => ["pending", "authorizing"].includes(item.status);
  const closeWorkspace = () => {
    const viewer = workspaceViewer;
    workspaceViewer = null;
    viewer?.dispose();
    workspaceHost.hidden = true;
    cards.hidden = false;
  };
  const openWorkspace = () => {
    if (workspaceViewer || typeof app.googleWorkspace !== "function") return;
    cards.hidden = true;
    workspaceHost.hidden = false;
    workspaceViewer = mountGoogleWorkspace(workspaceHost, app, { onClose: closeWorkspace });
  };

  function renderChips(entries) {
    const present = new Set(entries.map(([id]) => categoryOf(id)));
    const list = [["all", "All"], ...CATEGORIES.filter(([k]) => present.has(k)).map(([k, label]) => [k, label])];
    if (present.has("other")) list.push(["other", "Other"]);
    categorySelect.replaceChildren(...list.map(([id, label]) => {
      const option = make("option", "", id === "all" ? "All categories" : label);
      option.value = id;
      option.selected = category === id;
      return option;
    }));
    chips.replaceChildren(
      ...list.map(([k, label]) => {
        const chip = make("button", "app-chip", label);
        chip.type = "button";
        chip.setAttribute("aria-pressed", String(category === k));
        chip.onclick = () => {
          category = k;
          render();
        };
        return chip;
      }),
    );
  }

  function closeMenus() {
    openMenuId = null;
    for (const pop of cards.querySelectorAll(".app-menu-pop")) pop.hidden = true;
    for (const t of cards.querySelectorAll(".app-menu-toggle")) t.setAttribute("aria-expanded", "false");
  }

  function providerCard(id, label, description) {
    const current = providerState(id),
      connected = isConnected(current),
      pending = isPending(current);
    const unavailable = appBlocked(current);
    const card = make("article", "card managed-provider-card" + (connected ? " is-connected" : ""));
    const info = make("div", "app-info");
    const top = make("div", "managed-provider-top");
    top.append(
      make("h3", "", label),
      make(
        "span",
        `status managed-status ${connected ? "success" : pending ? "pending" : ""}`,
        connected ? (unavailable ? "Previously linked" : "Connected") : pending ? "Awaiting sign-in" : "",
      ),
    );
    info.append(top);
    const capabilities = make("ul", "app-capabilities");
    capabilities.setAttribute("aria-label", label + " actions");
    for (const [kind, text] of appCapabilities(current, description, typeof app.googleWorkspace === "function")) {
      const row = make("li");
      row.append(supportLabel(kind), make("span", "muted app-desc", text));
      capabilities.append(row);
    }
    info.append(capabilities);
    if (!unavailable && connected && current.evidence) {
      const { source, scope, lastReadAt } = current.evidence;
      const proof = lastReadAt ? "Last successful read " + new Date(lastReadAt).toLocaleString() : "No successful read recorded";
      info.append(make("p", "muted", [source, scope, current.canRead && proof].filter(Boolean).join(" · ")));
    } else if (connected && current.direct === "google") {
      info.append(make("p", "muted", "Read-only viewer · No agent access"));
    } else if (connected && current.direct === "notion") {
      info.append(make("p", "muted", "Hosted sign-in · Read-only"));
    } else if (connected && current.direct) {
      info.append(make("p", "muted", "Direct sign-in · Access depends on the permissions you granted for this service."));
    } else if (current.evidence?.previousReadAt) {
      info.append(make("p", "muted", "Previous connection · Last successful read " + new Date(current.evidence.previousReadAt).toLocaleString() + ". Reconnect to use this service."));
    }
    if (!connected && ["expired", "revoked", "failed", "inactive", "disabled"].includes(current.evidence?.connection)) {
      info.append(make("p", "status", "Connection " + current.evidence.connection + ". Reconnect to use this account."));
    }
    if (id === "slack" || id === "discordbot") info.append(make("p", "muted", "Bot replies in channels are configured separately."));
    const missingGoogle = !current.unverified && DIRECT[id] === "google" && !direct.google?.configured && !connected;
    if (missingGoogle) info.append(make("p","app-signin is-advanced","Google sign-in is unavailable in this build because publisher setup is not configured. You can use Advanced account setup with your own Google Desktop OAuth client."));
    if (current.direct === "google" && !connected) {
      const detail = id === "gmail" ? "Read messages and settings" : id === "googledrive" ? "Search file names and metadata" : "View calendar events";
      info.append(make("p", "app-signin", detail + (direct.google.connected ? ". Review existing permissions again in Google." : ". Sign in with Google.")));
    } else if (current.direct && !connected) info.append(make("p", "app-signin", "Sign in with " + SIGN_IN[current.direct] + " in your browser"));
    else if (!unavailable && !missingGoogle && !connected && !current.direct && !state.configured) info.append(make("p", "app-signin is-advanced", "Connects through Composio (needs a key)"));
    if (current.error) info.append(make("p", "status error", current.error));
    card.append(brandTile(id, label), info);

    const actions = make("div", "app-actions");
    actions.setAttribute("role", "group");
    actions.setAttribute("aria-label", label);
    async function changeConnection(action, button) {
      button.disabled = true;
      try {
        if (current.direct) await app.accounts(action, { provider: current.direct });
        else await call(action, { provider: id });
        closeMenus();
        await refreshState();
      } catch (error) {
        app.notify?.(error.message);
      } finally {
        button.disabled = false;
      }
    }
    if (!connected) {
      const connect = make("button", "btn app-connect", pending ? "Waiting…" : "Connect");
      connect.type = "button";
      connect.disabled = pending || missingGoogle || unavailable;
      if (current.unverified) connect.textContent = "Unavailable";
      if (missingGoogle) connect.textContent = "Publisher setup needed";
      if (current.direct === "google" && direct.google.connected && !direct.google.googleServices?.length) {
        const reset = make("button", "btn", "Disconnect Google");
        reset.type = "button";
        reset.addEventListener("click", () => changeConnection("disconnect", reset));
        actions.append(reset);
      }
      connect.addEventListener("click", async () => {
        if (unavailable || pending || missingGoogle) return;
        connect.disabled = true;
        try {
          if (current.direct) {
            await app.accounts("connect", current.direct === "google" ? { provider: "google", googleService: id } : { provider: current.direct });
            app.notify?.("Finish signing in with " + SIGN_IN[current.direct] + " in your browser.");
            await refreshState();
            return;
          }
          if (!state.configured) {
            requested = id;
            keyDetails.open = true;
            key.focus();
            keyStatus.textContent = label + " connects through Composio, which needs a Composio project key from composio.dev. Gmail, Google Calendar, Google Drive, GitHub and Notion don't need one when Google and GitHub sign-in are set up.";
            return;
          }
          await call("connect", { provider: id });
          await refreshState();
        } catch (error) {
          app.notify?.(error.message);
        } finally {
          connect.disabled = pending || missingGoogle || unavailable;
        }
      });
      actions.append(connect);
    }
    if (pending) {
      const cancel = make("button", "btn", "Cancel");
      cancel.type = "button";
      cancel.addEventListener("click", () => changeConnection("cancel", cancel));
      actions.append(cancel);
    }
    if (connected) {
      // Connected apps keep their management actions in a small menu, as in the row's ⋯ control.
      const menu = make("div", "app-menu");
      const toggle = make("button", "app-menu-toggle", "⋯");
      toggle.type = "button";
      toggle.setAttribute("aria-label", "Manage " + label);
      // A disclosure with both actions and a sharing checkbox, not a list of menu items.
      toggle.setAttribute("aria-haspopup", "dialog");
      toggle.title = "Manage " + label;
      const pop = make("div", "app-menu-pop");
      pop.setAttribute("role", "dialog");
      pop.setAttribute("aria-label", "Manage " + label);
      const setOpen = (open) => {
        pop.hidden = !open;
        toggle.setAttribute("aria-expanded", String(open));
        openMenuId = open ? id : openMenuId === id ? null : openMenuId;
      };
      setOpen(openMenuId === id);
      toggle.addEventListener("click", () => {
        const next = pop.hidden;
        closeMenus();
        setOpen(next);
        if (next) {
          pop.querySelector("button, input")?.focus({ preventScroll: true });
          pop.scrollIntoView?.({ block: "nearest" });
        }
      });
      menu.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && !pop.hidden) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          toggle.focus();
        }
      });
      if (!unavailable && current.canRead === true) {
        const read = make("button", "btn", "Refresh data");
        read.type = "button";
        read.addEventListener("click", async () => {
          try {
            await call("read", { provider: id });
            keyStatus.textContent = `${label} refreshed. Open collected records to view the result.`;
          } catch (error) {
            app.notify?.(error.message);
          }
        });
        pop.append(read);
      }
      if (!unavailable && !picker && current.canRead && current.sharingRef && sharing && app.delegationPolicy) {
        const scope = make("label", "app-share");
        const allow = make("input");
        allow.type = "checkbox";
        allow.checked = sharing[current.sharingRef] === true;
        allow.onchange = async () => {
          allow.disabled = true;
          try {
            const result = await app.delegationPolicy("setConnectionSharing", {
              sharingRef: current.sharingRef,
              enabled: allow.checked,
            });
            sharing = result.connectionReports;
          } catch (error) {
            allow.checked = !allow.checked;
            app.notify(error.message);
          } finally {
            allow.disabled = false;
          }
        };
        scope.append(allow, document.createTextNode("Share this account’s reports with child agents"));
        pop.append(scope);
      }
      if (current.direct === "google" && typeof app.googleWorkspace === "function") {
        const shortcut = make("button", "btn app-connect", "Open viewer");
        shortcut.type = "button";
        shortcut.setAttribute("aria-label", "Open viewer for " + label);
        shortcut.addEventListener("click", openWorkspace);
        actions.append(shortcut);
        const workspace = make("button", "btn", "Open read-only Workspace");
        workspace.type = "button";
        workspace.title = "Temporary Gmail, Drive metadata and Calendar view; no agent imports or automations.";
        workspace.addEventListener("click", openWorkspace);
        pop.append(workspace);
      }
      const disconnect = make("button", "btn app-disconnect", "Disconnect");
      disconnect.type = "button";
      if (current.direct === "google") {
        disconnect.textContent = "Disconnect Google";
        pop.append(make("p", "muted", "Disconnecting removes access for all linked Google services."));
      }
      disconnect.addEventListener("click", () => changeConnection("disconnect", disconnect));
      pop.append(disconnect);
      menu.append(toggle, pop);
      actions.append(menu);
    }
    card.append(actions);
    return card;
  }

  function render() {
    const view = JSON.stringify({ state, direct, searchTerm, category, only: onlyConnected.checked, sharing });
    if (lastView === view) return;
    lastView = view;
    const entries = state.providers?.length
      ? state.providers.map((item) => [item.id, item.label || item.id, item.description || "Read-only workspace context"])
      : PROVIDERS;
    const connectedCount = entries.filter(([id]) => {
      const current = providerState(id);
      return isConnected(current) && !appBlocked(current);
    }).length;
    hint.replaceChildren();
    hint.classList.remove("profile-nudge");
    hint.hidden = picker || (connectedCount > 0 && !(profileEmpty && app.openProfile));
    if (connectedCount === 0 && !notice.hidden) hint.hidden = true;
    if (!hint.hidden && connectedCount === 0)
      hint.append(
        make("h3", "section-title", "No apps connected"),
        make("p", "muted", "Pick an app below. Sign-in happens in your browser. Each connector shows its available actions; signing in alone does not start agent work."),
      );
    else if (!hint.hidden) {
      // After the first connection: offer to learn about the person, like Linger's onboarding.
      hint.classList.add("profile-nudge");
      const go = make("button", "btn primary", "Learn about me");
      go.type = "button";
      go.onclick = () => app.openProfile();
      hint.append(
        make("h3", "section-title", "Let Agoragentic learn about you"),
        make("p", "muted", "Use Refresh data on a supported app to choose records for your local profile. Google viewer results are excluded from learning and automation during the pilot."),
        go,
      );
    }
    renderChips(entries);

    const term = searchTerm.trim().toLowerCase();
    const sections = new Map();
    for (const [id, label, description] of entries) {
      const current = providerState(id);
      if (term) {
        const actions = appCapabilities(current, description, typeof app.googleWorkspace === "function");
        if (![id, label, ...actions.flatMap(([kind, text]) => [titles[kind], text])].join(" ").toLowerCase().includes(term)) continue;
      }
      if (onlyConnected.checked && (appBlocked(current) || (!isConnected(current) && !isPending(current)))) continue;
      const cat = categoryOf(id);
      if (category !== "all" && cat !== category) continue;
      if (!sections.has(cat)) sections.set(cat, []);
      sections.get(cat).push(providerCard(id, label, description));
    }
    cards.replaceChildren();
    const names = Object.fromEntries([...CATEGORIES.map(([k, label]) => [k, label]), ["other", "Other"]]);
    for (const k of [...CATEGORIES.map(([c]) => c), "other"]) {
      const list = sections.get(k);
      if (!list) continue;
      const section = make("section", "app-section");
      section.setAttribute("aria-label", names[k]);
      const grid = make("div", "managed-provider-grid");
      grid.append(...list);
      section.append(make("h3", "app-section-title", names[k]), grid);
      cards.append(section);
    }
    if (!sections.size)
      cards.append(make("p", "muted app-none", onlyConnected.checked ? "No connected apps match." : "No apps match your search."));
  }

  function showStatus() {
    const missed = Object.keys(SIGN_IN).filter(key => direct[key] === null).map(key => SIGN_IN[key]);
    if (state.unverified) missed.push("managed apps");
    if (!sharing) missed.push("sharing settings");
    const message = missed.length ? "Could not check " + missed.join(", ") + ". Use Refresh connections to try again." : "";
    if (notice.textContent !== message) notice.textContent = message;
    notice.hidden = !message;
    render();
  }

  async function refreshState() {
    if (closed) return;
    const request = ++generation;
    refreshing = true;
    // Apply Google changes immediately, even if a different connector is busy.
    const google = account("google").then(next => {
      if (request !== generation) return;
      const previous = direct.google;
      if (workspaceViewer && (!next?.connected || next.status === "pending" ||
          next.account?.id !== previous?.account?.id || !Array.isArray(next.googleServices) ||
          previous?.googleServices?.some(id => !next.googleServices.includes(id)))) closeWorkspace();
      direct.google = next;
      if (lastView) showStatus();
    });
    try {
      const [github, notion, snapshot, reports] = await Promise.all([
        account("github"), account("notion"), check(() => call("snapshot")),
        app.delegationPolicy && !picker ? check(() => app.delegationPolicy("snapshot")) : { connectionReports: {} },
        google,
      ]);
      if (request !== generation) return;
      direct.github = github;
      direct.notion = notion;
      state = Array.isArray(snapshot?.providers) ? snapshot : {
        configured: false, unverified: true,
        providers: state.providers.map(({ id, label }) => ({ id, label })),
      };
      sharing = reports?.connectionReports || null;
      showStatus();
    } finally {
      if (request === generation) refreshing = false;
    }
  }
  keyForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!key.value) return;
    save.disabled = true;
    try {
      await call("configure", { apiKey: key.value });
      key.value = "";
      keyStatus.textContent = "Workspace key saved securely.";
      keyDetails.open = false;
      if (requested) {
        const provider = requested;
        requested = null;
        await call("connect", { provider });
      }
      await refreshState();
    } catch (error) {
      keyStatus.textContent = error.message;
      app.notify?.(error.message);
    } finally {
      save.disabled = false;
    }
  });
  const outsideClick = event => {
    if (root.isConnected && openMenuId && !event.target.closest(".app-menu")) closeMenus();
  };
  const close = () => {
    if (closed) return;
    closed = true;
    generation++;
    clearInterval(timer);
    document.removeEventListener("click", outsideClick);
    closeWorkspace();
  };
  document.addEventListener("click", outsideClick);
  refresh.addEventListener("click", () => refreshState().catch((error) => app.notify?.(error.message)));
  onlyConnected.addEventListener("change", render);
  catalogSearch.addEventListener("input", () => {
    searchTerm = catalogSearch.value;
    render();
  });
  if (typeof app.userProfile === "function" && !picker)
    try {
      const p = await app.userProfile("snapshot");
      profileEmpty = !p.background && !(p.timeline || []).length && !(p.entities || []).length;
    } catch {}
  try {
    await refreshState();
  } catch (error) {
    keyStatus.textContent = error.message;
    render();
  }
  timer = setInterval(() => {
    if (!root.isConnected) { close(); return; }
    if (!refreshing) refreshState().catch(() => {});
  }, 4000);
  return { refresh: refreshState, close };
}
