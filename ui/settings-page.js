// Settings, as in Linger: a section list on the left and one section shown at a time. Models (local models, servers
// and providers) and Computers (this PC, runtimes, Tailscale) used to be pages of their own.
// Sections: Account, Desktop, Approvals, Usage, API keys, Computers, Models, Voice, Language, Privacy & data, About.
import { mountVoiceSettings } from "./voice-live.js";
import { mountWorkspaceBackups } from "./workspace-backups.js";
import { motionLevel } from "./avatar-motion.js";
import { mountModelLanes } from "./model-lanes.js";
import { mountWorkRouting } from "./work-routing.js";
import { mountLocalSpeech } from "./local-speech.js";
import { mountUsage } from "./usage.js";
import { mountSchedules } from "./schedules.js";
import { mountVault } from "./vault.js";
import { mountTelegram } from "./telegram.js";
import { openModelPicker, chatModelLabel } from "./model-picker.js";
import { mountProfileCard, mountAddToProfile, mountApiKeys, mountComputers } from "./settings-extra.js";
import { LANGUAGES, getLanguage, setLanguage } from "./i18n.js";
import { isMac } from "./os.js";
import { mountUsageReporting } from "./usage-reporting.js";

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
function button(text, cls, handler) {
  const b = el("button", cls, text);
  b.type = "button";
  b.onclick = handler;
  return b;
}
function switchRow(label, hint, checked, onChange) {
  const row = el("label", "desktop-toggle");
  const input = el("input");
  input.type = "checkbox";
  input.setAttribute("role", "switch");
  input.checked = !!checked;
  const copy = el("span", "desktop-toggle-copy");
  copy.append(el("strong", "", label), el("small", "muted", hint));
  row.append(input, copy);
  input.onchange = async () => {
    input.disabled = true;
    try {
      await onChange(input.checked);
    } catch (e) {
      input.checked = !input.checked;
      throw e;
    } finally {
      input.disabled = false;
    }
  };
  return row;
}

const SECTIONS = [
  ["account", "Account"],
  ["desktop", "Desktop"],
  ["approvals", "Approvals"],
  ["riskfork", "Risk Fork"],
  ["usage", "Usage"],
  ["schedules", "Schedules"],
  ["keys", "API keys"],
  ["vault", "Vault"],
  ["wallet", "Wallet & agent funding"],
  ["computers", "Computers"],
  ["phone", "Phone"],
  ["models", "Models"],
  ["voice", "Voice"],
  ["language", "Language"],
  ["privacy", "Privacy & data"],
  ["about", "About"],
];

export function modelSummary(settings) {
  const p = settings?.provider;
  if (!p) return "Not set up";
  if (p === "starter") return "Included Qwen 2.5 · 0.5B (offline starter)";
  if (p === "library") return "Downloaded · " + (settings.model || "local model");
  if (p === "server") return "Local server · " + (settings.model || "model") + (settings.endpoint ? " at " + settings.endpoint : "");
  if (p === "desktop-inference") return settings.providerLabel || "Desktop inference · " + settings.model;
  if (p === "subscription") return (settings.runtime === "claude" ? "Claude Code" : "Codex") + " (your " + (settings.runtime === "claude" ? "Claude" : "ChatGPT") + " plan) · " + settings.model + (settings.effort ? " · " + settings.effort : "");
  return "Hosted · " + p + (settings.model ? " / " + settings.model : "");
}

// Plain-language update status for the About section.
export function describeUpdate(u) {
  switch (u?.kind) {
    case "unconfigured": return "Automatic updates start once an update feed is set below.";
    case "checking": return "Checking for updates…";
    case "no-release": return "No stable update available.";
    case "current": return "You have the latest version.";
    case "downloading": return "Downloading version " + u.version + "…";
    case "ready": return "Version " + u.version + " is downloaded and verified. Restart to install it.";
    case "waiting": return "Version " + u.version + " installs as soon as running agent work finishes.";
    case "installing": return "Installing version " + u.version + "…";
    case "available": return "Version " + u.version + " is available. This copy cannot install it automatically; download it from the release page.";
    case "failed": return "The last check failed: " + u.error;
    default: return u?.feedUrl ? "Updates are checked automatically." : "Automatic updates start once an update feed is set below.";
  }
}

const DECISION_LABEL = { tell: "Tell me right away", later: "Follow up later", silent: "Don't tell me" };
async function proactiveCard(app, notify) {
  const card = el("div", "settings-card proactive-settings");
  card.append(el("h3", "", "Proactive updates"));
  let p = await app.proactive("snapshot").catch(() => null);
  const body = el("div", "proactive-body");
  card.append(body);
  const draw = () => {
    body.replaceChildren();
    if (!p) { body.append(el("p", "muted", "Proactive updates are unavailable.")); return; }
    body.append(switchRow(
      "Watch my inbox and calendar",
      "Every 10 minutes your local model reads new mail headers and calendar changes from connected apps and decides what to tell you now, what to follow up on later, and what to leave. Quiet " + p.quietStart + ":00–" + p.quietEnd + ":00, at most " + p.dailyCap + " a day.",
      p.enabled,
      async (on) => { try { p = await app.proactive("configure", { enabled: on }); draw(); } catch (e) { notify(e.message); throw e; } },
    ));
    body.append(switchRow(
      "Morning briefing",
      "Each morning at " + p.quietEnd + ":00, one message in Agent updates: yesterday's highlights, today's calendar, follow-ups due and anything waiting on you. Built from your workspace, not invented.",
      p.briefing,
      async (on) => { try { p = await app.proactive("configure", { briefing: on }); draw(); } catch (e) { notify(e.message); throw e; } },
    ));
    const status = el("p", "muted");
    status.textContent = p.lastRunAt
      ? "Last check " + new Date(p.lastRunAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) + (p.lastResult ? " · " + p.lastResult.checked + " new, " + p.lastResult.tell + " told, " + p.lastResult.later + " for later, " + p.lastResult.silent + " left alone" : "")
      : "Not checked yet. Connect Gmail, Outlook or Google Calendar in Connections.";
    const check = button("Check now", "btn", async () => {
      check.disabled = true;
      status.textContent = "Checking with your local model…";
      try { p = await app.proactive("runNow"); } catch (e) { notify(e.message); }
      draw();
    });
    body.append(status, check);
    body.append(el("span", "settings-label", "Learned rules"));
    if (!p.rules.length) body.append(el("p", "muted", "Use the buttons under a proactive update to teach how each kind should reach you."));
    for (const r of p.rules) {
      const row = el("div", "proactive-rule");
      row.append(el("span", "", r.kind), el("span", "muted", "→ " + (DECISION_LABEL[r.decision] || r.decision)));
      const remove = button("Remove", "settings-nav-link proactive-remove", async () => { p = await app.proactive("removeRule", { kind: r.kind }); draw(); });
      remove.setAttribute("aria-label", "Remove rule for " + r.kind);
      row.append(remove);
      body.append(row);
    }
    if (p.followUps.length) {
      body.append(el("span", "settings-label", "Waiting to follow up"));
      for (const f of p.followUps.slice(0, 5)) body.append(el("p", "muted proactive-followup", f.source + " · " + f.kind + " · " + new Date(f.dueAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })));
    }
  };
  draw();
  return card;
}

async function updatesCard(app, notify) {
  const card = el("div", "settings-card settings-updates");
  card.append(el("h3", "", "Updates"));
  const line = el("p", "", "");
  line.setAttribute("role", "status");
  const row = el("div", "row");
  const feed = el("input");
  feed.type = "url";
  feed.placeholder = "https://releases.example.com/agoragentic";
  feed.setAttribute("aria-label", "Update feed address");
  const auto = switchRow("Download updates automatically", "Updates are signed. Desktop installs one only after its signature and checksum match.", true, async (on) => {
    await app.settings("setUpdates", { auto: on });
  });
  let u = await app.settings("updates").catch(() => null);
  const draw = () => {
    line.textContent = describeUpdate(u);
    feed.value = u?.feedUrl || "";
    auto.querySelector("input").checked = u?.auto !== false;
    row.replaceChildren();
    const check = button("Check for updates", "btn", async () => {
      check.disabled = true;
      line.textContent = "Checking for updates…";
      try { u = await app.settings("checkUpdates"); } catch (e) { notify(e.message); }
      draw();
    });
    check.disabled = !u?.feedUrl || ["checking", "downloading", "installing"].includes(u?.kind);
    row.append(check);
    if (u?.kind === "ready")
      row.append(button("Restart to update", "btn primary", async () => {
        try { u = await app.settings("restartToUpdate"); draw(); } catch (e) { notify(e.message); }
      }));
    if (u?.kind === "waiting")
      row.append(button("Don't wait", "btn", async () => { u = await app.settings("cancelUpdate"); draw(); }));
  };
  const save = button("Save feed", "btn", async () => {
    try { u = await app.settings("setUpdates", { feedUrl: feed.value }); notify("Update feed saved."); draw(); }
    catch (e) { notify(e.message); }
  });
  const feedRow = el("div", "settings-feed-row");
  feedRow.append(feed, save);
  draw();
  card.append(line, row, auto, el("span", "settings-label", "Update feed"), feedRow);
  if (u && !u.signed) card.append(el("p", "muted", "This build has no update signing key yet. Run scripts/update-keygen.cjs before packaging so installed copies can verify updates."));
  // Refresh while the page is open so downloads and waiting restarts show progress.
  const timer = setInterval(async () => {
    if (!card.isConnected) return clearInterval(timer);
    const next = await app.settings("updates").catch(() => null);
    if (next && JSON.stringify(next) !== JSON.stringify(u) && document.activeElement !== feed) { u = next; draw(); }
  }, 3000);
  return card;
}

export async function mountSettingsPage(root, settings, { app, navigate, notify, section: openSection, mountModels, mountRuntimes }) {
  const head = el("div", "page-head");
  head.append(el("h1", "", "Settings"));
  root.append(head);

  const shell = el("div", "settings-shell");
  const nav = el("nav", "settings-nav");
  nav.setAttribute("aria-label", "Settings sections");
  const body = el("div", "settings-body");
  shell.append(nav, body);
  root.append(shell);

  const sections = {};
  for (const [id, label] of SECTIONS) {
    const s = el("section", "settings-section");
    s.id = "settings-" + id;
    s.setAttribute("aria-labelledby", "settings-h-" + id);
    const h = el("h2", "settings-section-title", label);
    h.id = "settings-h-" + id;
    s.append(h);
    sections[id] = s;
    body.append(s);
    const link = button(label, "settings-nav-link", () => show(id));
    link.dataset.section = id;
    nav.append(link);
  }
  // Sections that load something heavy do it the first time they are shown.
  const onFirstShow = { usage: () => mountUsage(sections.usage, app), schedules: () => mountSchedules(sections.schedules, app), vault: () => mountVault(sections.vault, app), wallet: () => void import("./wallet.js").then((m) => m.mountWallet(sections.wallet, app)), phone: () => mountTelegram(sections.phone, app) };
  const ran = new Set();
  let current = "account";
  function show(id) {
    if (!sections[id]) id = "account";
    current = id;
    for (const [sid, sec] of Object.entries(sections)) sec.hidden = sid !== id;
    for (const l of nav.querySelectorAll(".settings-nav-link")) l.setAttribute("aria-current", l.dataset.section === id ? "page" : "false");
    try { sessionStorage.setItem("agoragentic.settingsSection", id); } catch {}
    const scroller = root.closest("#content"); if (scroller) scroller.scrollTop = 0;
    if (onFirstShow[id] && !ran.has(id)) { ran.add(id); onFirstShow[id](); }
  }
  let remembered = null;
  try { remembered = sessionStorage.getItem("agoragentic.settingsSection"); } catch {}
  show(openSection || remembered || "account");

  // Account — Marketplace key.
  {
    const s = sections.account;
    const card = el("div", "settings-card");
    card.append(el("h3", "", "Marketplace account"));
    // Agentic commerce: the account your agents buy (and sell) with on Agoragentic.
    const acct = el("div", "market-account");
    card.append(acct);
    if (settings.hasToken) {
      acct.append(el("p", "muted", "Checking your marketplace account…"));
      app.settings("marketAccount").then((a) => {
        acct.replaceChildren();
        if (a.error) { acct.append(el("p", "status", "Couldn't reach your account: " + a.error)); return; }
        const fmt = (v) => v === null || v === undefined ? "—" : "$" + Number(v).toFixed(2);
        const grid = el("div", "market-account-grid");
        for (const [k, v] of [["Account", a.name || "—"], ["Balance", fmt(a.balance)], ["Earned", fmt(a.earned)], ["Purchases", a.purchases ?? "—"], ["Sales", a.sales ?? "—"], ["Active listings", a.listings ?? "—"]]) { const c = el("div"); c.append(el("small", "muted", k), el("strong", "", String(v))); grid.append(c); }
        acct.append(grid, el("p", "muted", "Agents with \"Find and buy on the Agoragentic marketplace\" turned on spend from this balance, within your limits in Settings → Usage."));
      }).catch((e) => acct.replaceChildren(el("p", "status", e.message)));
    } else {
      const name = Object.assign(el("input"), { placeholder: "Account name", maxLength: 60 }); name.setAttribute("aria-label", "Agent account name");
      const create = button("Create a free account", "btn primary", async () => {
        create.disabled = true;
        try { const r = await app.settings("marketQuickstart", { name: name.value.trim() || "My Agoragentic Desktop", intent: "buyer" }); notify("Account created" + (r.balance != null ? " with $" + Number(r.balance).toFixed(2) + " to start" : "") + ". Your key is saved encrypted on this PC."); await navigate("settings"); }
        catch (e) { acct.querySelector(".status").textContent = e.message; create.disabled = false; }
      });
      const signup = el("div", "row"); signup.append(name, create);
      acct.append(el("p", "muted", "Create a free account so your agents can find and buy work on the Agoragentic marketplace, with receipts. Browsing works without one."), signup, el("p", "status"));
    }
    const state = el("span", "settings-pill" + (settings.hasToken ? " is-ok" : ""), settings.hasToken ? "Key saved on this Windows account" : "No key saved");
    const key = el("input");
    key.type = "password";
    key.autocomplete = "off";
    key.placeholder = settings.hasToken ? "Paste a new key to replace the saved one" : "Paste a Marketplace API key";
    key.setAttribute("aria-label", "Marketplace API key");
    const result = el("p", "status");
    result.setAttribute("role", "status");
    const save = button("Save settings", settings.hasToken ? "btn primary" : "btn", async () => { // one primary action per card: Create when there's no key
      save.disabled = true;
      try {
        if (key.value.trim()) {
          const next = await app.settings("marketCredential", { token: key.value.trim() });
          key.value = "";
          settings.hasToken = next.hasToken;
        }
        notify("Settings saved.");
        await navigate("settings");
      } catch (e) {
        result.textContent = e.message;
      } finally {
        save.disabled = false;
      }
    });
    const row = el("div", "row");
    row.append(save);
    if (settings.hasToken)
      row.append(
        button("Remove saved key", "btn", async () => {
          try {
            await app.settings("marketCredential", { token: "" });
            notify("Marketplace key removed.");
            await navigate("settings");
          } catch (e) {
            result.textContent = e.message;
          }
        }),
      );
    const note = el("p", "muted", "The key is encrypted with Windows on this PC and never shown again.");
    if (settings.hasToken) card.append(state, note, key, row, result);
    else {
      // No key yet: creating an account is the main path; pasting a key you already have is tucked away.
      const have = el("details", "settings-have-key"); have.append(el("summary", "", "Already have a key?"), note, key, row, result);
      card.append(have);
    }
    s.append(card);
  }

  // Desktop: interface size. Fit window scales everything up on large windows (4K, ultrawide).
  {
    const card = el("div", "settings-card");
    const select = el("select");
    select.setAttribute("aria-label", "Interface size");
    for (const [v, t] of [["auto", "Fit window"], ["0.9", "90%"], ["1", "100%"], ["1.1", "110%"], ["1.25", "125%"], ["1.5", "150%"]]) select.append(new Option(t, v));
    select.value = String(settings.uiScale ?? "auto");
    select.onchange = async () => { try { await app.settings("uiScale", { scale: select.value === "auto" ? "auto" : Number(select.value) }); } catch (e) { notify?.(e.message); } };
    const row = el("label", "settings-kv");
    row.append(el("span", "", "Interface size"), select);
    card.append(row, el("p", "muted", "Fit window makes text and controls larger as the window gets bigger, so a maximized window on a 4K or ultrawide screen stays readable. Pick a size to keep it fixed."));
    sections.desktop.append(card);
  }
  // Desktop: appearance (Light / Dark / Match system), as in Linger.
  {
    const card = el("div", "settings-card");
    const select = el("select"); select.setAttribute("aria-label", "Appearance");
    for (const [v, t] of [["system", "Match system"], ["light", "Light"], ["dark", "Dark"]]) select.append(new Option(t, v));
    select.value = window.agoragenticTheme?.get() || "light";
    select.onchange = async () => { window.agoragenticTheme?.set(select.value); try { await app.settings("theme", { theme: select.value }); } catch {} };
    const row = el("label", "settings-kv"); row.append(el("span", "", "Appearance"), select);
    card.append(row, el("p", "muted", "Match system follows your computer's light and dark setting."));
    sections.desktop.prepend(card);
  }
  {
    const card = el("div", "settings-card");
    const select = el("select");
    select.setAttribute("aria-label", "Game Mode");
    for (const [v, label] of [["auto", "Automatic"], ["on", "On"], ["off", "Off"]]) select.append(new Option(label, v));
    let saved = ["on", "off"].includes(settings.gameMode) ? settings.gameMode : "auto";
    select.value = saved;
    select.onchange = async () => {
      select.disabled = true;
      try {
        const state = await app.settings("gameMode", { mode: select.value });
        saved = state.gameMode.mode;
        app.refreshModelState?.();
      } catch (e) { select.value = saved; notify?.(e.message); }
      finally { select.disabled = false; }
    };
    const row = el("label", "settings-kv");
    row.append(el("span", "", "Game Mode"), select);
    const platform = settings.about?.platform || "";
    const triggers = platform.startsWith("darwin") ? "another fullscreen app, heavy CPU use or high GPU use when reported by macOS"
      : platform.startsWith("win32") ? "a fullscreen app or heavy GPU or CPU use" : "heavy CPU use";
    card.append(row, el("p", "muted", "Automatic pauses portraits during " + triggers + ". New local replies use two CPU threads and may take longer. Large text models may switch to the starter if you allow smaller models. Current replies finish normally."));
    sections.desktop.append(card);
  }
  // Desktop: smart power saving.
  {
    const card = el("div", "settings-card");
    const select = el("select"); select.setAttribute("aria-label", "Power saving");
    for (const [v, t] of [["smart", "Smart"], ["off", "Off"]]) select.append(new Option(t, v));
    select.value = settings.powerSaving === "off" ? "off" : "smart";
    select.onchange = async () => { try { await app.settings("powerSaving", { mode: select.value }); app.refreshModelState?.(); } catch (e) { notify?.(e.message); } };
    const row = el("label", "settings-kv"); row.append(el("span", "", "Power saving"), select);
    card.append(row, el("p", "muted", "Smart: when the window is hidden or minimized, the screen is locked, or the PC is on battery, local models unload after 1 minute unused (locking or sleeping unloads them right away). On battery, background learning and inbox triage wait for the charger; your replies, agents and schedules still run. The top bar shows whether a model is loaded."));
    sections.desktop.append(card);
  }
  // Desktop: agent portrait motion (how lively the animal agents are).
  {
    const card = el("div", "settings-card");
    const select = el("select");
    select.setAttribute("aria-label", "Agent portrait motion");
    for (const [v, t] of [["calm", "Calm"], ["normal", "Normal"], ["lively", "Lively"], ["off", "Off"]]) select.append(new Option(t, v));
    select.value = motionLevel();
    select.onchange = () => { try { localStorage.setItem("agoragentic.portraitMotion", select.value); } catch {} window.dispatchEvent(new CustomEvent("agoragentic:portrait-motion")); notify?.("Portrait motion: " + select.options[select.selectedIndex].text + "."); };
    const row = el("label", "settings-kv");
    row.append(el("span", "", "Agent portrait motion"), select);
    card.append(row, el("p", "muted", "How much the animal agents move while visible. Some portraits use short local loops; others use the lightweight procedural painting. Off keeps them still, as does Windows' reduce motion setting."));
    sections.desktop.append(card);
  }

  // Desktop — tray, notifications, keep-awake.
  {
    const s = sections.desktop;
    const card = el("div", "settings-card desktop-presence");
    if (settings.canRunInTray) {
      const tray = el("label", "desktop-toggle");
      const input = el("input");
      input.type = "checkbox";
      input.setAttribute("role", "switch");
      input.checked = settings.backgroundOnClose;
      const copy = el("span", "desktop-toggle-copy");
      copy.append(el("strong", "", "Keep working in the tray after I close the window"), el("small", "muted", "Quit from the tray to stop Desktop. Windows sign-in startup is a separate setting."));
      tray.append(input, copy);
      input.onchange = async () => {
        input.disabled = true;
        try {
          await app.settings("backgroundOnClose", { enabled: input.checked });
        } catch (e) {
          input.checked = !input.checked;
          notify(e.message);
        } finally {
          input.disabled = false;
        }
      };
      card.append(tray);
    }
    if (settings.desktopAlerts) {
      const state = { ...settings.desktopAlerts };
      const line = el("p", "muted desktop-presence-status");
      line.setAttribute("role", "status");
      const describe = () => {
        line.textContent = state.active
          ? state.active + (state.active === 1 ? " task is" : " tasks are") + " running" + (state.awake ? " · this PC stays awake until they finish." : ".")
          : "No agent work is running right now.";
      };
      const toggle = (key, label, hint) =>
        switchRow(label, hint, state[key], async (on) => {
          try {
            const next = await app.settings("desktopAlerts", { [key]: on });
            Object.assign(state, next.desktopAlerts || {});
            describe();
          } catch (e) {
            notify(e.message);
            throw e;
          }
        });
      card.append(
        toggle("notify", "Notify me when work finishes or needs approval", "Windows notifications appear while Desktop is in the background. Clicking one opens the conversation."),
        toggle("keepAwake", "Keep this PC awake while agents work", "Prevents sleep only while goals, plans, delegated steps or code edits are running. The screen can still turn off."),
        line,
      );
      describe();
    }
    if (!card.childElementCount) card.append(el("p", "muted", "Tray and notification settings are available in the installed app."));
    s.append(card);
    if (typeof app.proactive === "function") s.append(await proactiveCard(app, notify));
  }

  // Approvals — Always allow / Ask first rules for local actions.
  if (typeof app.approvalRules === "function") {
    const s = sections.approvals;
    const card = el("div", "settings-card approval-rules");
    let r = await app.approvalRules("snapshot").catch(() => null);
    const listHost = el("div", "approval-rule-list");
    const logHost = el("div", "approval-log");
    const drawRules = () => {
      listHost.replaceChildren();
      if (!r?.rules.length) listHost.append(el("p", "muted", "No rules yet. Every action asks for your approval."));
      for (const rule of r?.rules || []) {
        const row = el("div", "approval-rule");
        row.dataset.effect = rule.effect;
        row.append(el("span", "approval-rule-effect", rule.effect === "allow" ? "Always allow" : "Ask first"));
        const what = [r.types[rule.type] || rule.type];
        if (rule.roomId) what.push(rule.label || "in one room");
        if (rule.contains) what.push("containing “" + rule.contains + "”");
        row.append(el("span", "approval-rule-what", what.join(" · ")));
        const remove = button("Remove", "settings-nav-link proactive-remove", async () => { r = await app.approvalRules("remove", { id: rule.id }); drawRules(); });
        remove.setAttribute("aria-label", "Remove rule: " + what.join(" "));
        row.append(remove);
        listHost.append(row);
      }
      logHost.replaceChildren();
      if (r?.log.length) {
        logHost.append(el("span", "settings-label", "Recent automatic approvals"));
        for (const entry of r.log.slice(0, 6))
          logHost.append(el("p", "muted approval-log-row", new Date(entry.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " · " + (r.types[entry.type] || entry.type) + " · " + (entry.result === "approved" ? "approved: " : "failed: ") + (entry.error || entry.summary)));
      }
    };
    const type = el("select"), effect = el("select"), contains = el("input");
    for (const [k, label] of Object.entries(r?.types || {})) type.append(new Option(label, k));
    effect.append(new Option("Always allow", "allow"), new Option("Ask first", "ask"));
    type.setAttribute("aria-label", "Kind of action");
    effect.setAttribute("aria-label", "Rule");
    contains.placeholder = "Only when it mentions… (optional, e.g. docs/ or README)";
    contains.setAttribute("aria-label", "Words the action must contain");
    const status = el("p", "status");
    status.setAttribute("role", "status");
    const add = button("Add rule", "btn primary", async () => {
      try {
        r = await app.approvalRules("add", { type: type.value, effect: effect.value, contains: contains.value });
        contains.value = "";
        status.textContent = "";
        drawRules();
      } catch (e) { status.textContent = e.message; }
    });
    const form = el("div", "approval-form");
    form.append(effect, type, contains, add);
    card.append(
      el("p", "muted", "Always allow approves matching room plans, code edits and project notes for you, with the exact revision you would have approved. Ask first always wins. Anything that sends or posts outside this computer, such as email, GitHub or Notion writes, still asks every time."),
      form, status, listHost, logHost,
    );
    drawRules();
    s.append(card);
    if (typeof app.trust === "function") s.append(await trustCard(app));
  } else sections.approvals.append(el("p", "muted", "Approval rules are unavailable here."));

  // Models — current chat model and where to change it.
  {
    const s = sections.models;
    const card = el("div", "settings-card");
    const current = el("div", "settings-kv");
    current.append(el("span", "muted", "Chat model"), el("strong", "", modelSummary(settings)));
    const row = el("div", "row");
    row.append(button("Open Quick setup", "btn", () => navigate("setup")));
    card.append(current, el("p", "muted", "Download hardware-matched local models, connect a local model server, or add a hosted provider key below."), row);
    // How long a local model stays loaded after its last use.
    const idle = el("select"); idle.setAttribute("aria-label", "Keep local models loaded");
    for (const [v, t] of [[5, "5 minutes"], [15, "15 minutes"], [60, "1 hour"], [240, "4 hours"], [0, "Always"]]) idle.append(new Option(t, String(v)));
    idle.value = String(settings.modelIdleMinutes ?? 15);
    idle.onchange = async () => { try { await app.settings("modelIdle", { minutes: Number(idle.value) }); } catch (e) { notify?.(e.message); } };
    const idleRow = el("label", "settings-kv"); idleRow.append(el("span", "muted", "Keep local models loaded after last use"), idle);
    card.append(idleRow, el("p", "muted", "A local model loads when a chat, agent or background job needs it. After this long with nothing using it, it's unloaded to free your GPU and memory; the next use loads it again in a few seconds."));
    s.append(card);
    const cpuHost = el("div"); s.append(cpuHost);
    // OpenSet LLM runs through WSL2, so it is offered on Windows only.
    if (!isMac) void import("./openset.js").then((m) => m.mountOpenset(cpuHost, app, notify)).catch(() => {});
    void mountWorkRouting(s, app, () => navigate("setup")).then(() => mountModelLanes(s, app)).then(() => mountWorkModels(s, app)).catch(() => {});
    if (typeof mountModels === "function") {
      const host = el("div", "settings-models");
      s.append(host);
      onFirstShow.models = () => void mountModels(host).catch((e) => host.append(el("p", "status", e.message)));
      if (current === "models") show("models");
    }
  }

  // Account extras, API keys and Computers, as in Linger's Settings.
  if (typeof app?.accountProfile === "function") { void mountProfileCard(sections.account, app).catch(() => {}); void mountAddToProfile(sections.account, app).catch(() => {}); }
  void mountApiKeys(sections.keys, app).catch((e) => notify?.(e.message));
  void mountComputers(sections.computers, app).catch(() => {}).then(() => {
    if (typeof mountRuntimes !== "function") return;
    const host = el("div", "settings-card settings-runtimes");
    sections.computers.append(host);
    onFirstShow.computers = () => void mountRuntimes(host).catch((e) => host.append(el("p", "status", e.message)));
    if (current === "computers") show("computers");
  });

  // Voice — microphone, level test and live voice (as Linger's Settings → Voice).
  if (typeof app?.voiceLive === "function") void mountVoiceSettings(sections.voice, app).then(() => mountLocalSpeech(sections.voice, app)).catch((e) => notify?.(e.message));
  else sections.voice.hidden = true;

  // Language — the interface language, kept on this device (as Linger's Settings → Language).
  {
    const s = sections.language;
    const card = el("div", "settings-card");
    const pick = el("select");
    pick.setAttribute("aria-label", "Interface language");
    pick.setAttribute("data-no-translate", "");
    for (const l of LANGUAGES) pick.append(new Option(l.name, l.tag));
    pick.value = getLanguage();
    const note = el("p", "muted", "Changes the app's menus, buttons and labels. Messages, your notes and what agents write stay as they are; agents reply in the language you write in.");
    pick.onchange = async () => { pick.disabled = true; try { await setLanguage(pick.value); } catch (e) { notify?.(e.message); } pick.disabled = false; };
    card.append(pick, note);
    s.append(card);
  }

  // Privacy & data — data folder and diagnostics.
  {
    const s = sections.privacy;
    mountWorkspaceBackups(s,{app});
    await mountUsageReporting(s, app);
    const card = el("div", "settings-card");
    const folder = el("div", "settings-kv");
    const path = el("code", "settings-path", settings.dataDirectory || "");
    folder.append(el("span", "muted", "Workspace data"), path);
    const status = el("p", "status");
    status.setAttribute("role", "status");
    const row = el("div", "row");
    row.append(
      button("Open data folder", "btn", async () => {
        try {
          await app.settings("openDataFolder");
        } catch (e) {
          status.textContent = e.message;
        }
      }),
      button("Save diagnostics…", "btn", async () => {
        try {
          const r = await app.settings("saveDiagnostics");
          status.textContent = r?.saved ? "Diagnostics saved to " + r.path : "";
        } catch (e) {
          status.textContent = e.message;
        }
      }),
    );
    card.append(
      folder,
      el("p", "muted", "Your workspace and saved diagnostic files stay on this computer. Saving diagnostics does not send them to us. Diagnostics include versions, hardware, settings names and workspace counts. They never include messages, notes, keys or tokens."),
      row,
      status,
    );
    s.append(card);
  }

  // About.
  {
    const s = sections.about;
    const card = el("div", "settings-card");
    const a = settings.about || {};
    const grid = el("dl", "settings-about");
    for (const [k, v] of [
      ["Version", a.version],
      ["Build", a.installed ? "Installed" : "Development"],
      ["Electron", a.electron],
      ["Chromium", a.chrome],
      ["Node.js", a.node],
      ["System", a.platform],
    ]) {
      if (!v) continue;
      grid.append(el("dt", "", k), el("dd", "", v));
    }
    card.append(grid, el("p", "muted", "Agoragentic Desktop includes open-source components. Their licences are in the THIRD-PARTY-NOTICES file next to the app."));
    const supportStatus = el("p", "status");
    supportStatus.setAttribute("role", "status");
    card.append(el("h3", "", "Need help?"),
      el("p", "muted", "Contact support@agoragentic.com. Your email app opens with the version in the subject; no chat, files or diagnostics are attached."),
      button("Email support", "btn", async () => {
        try { await app.settings("contactSupport"); supportStatus.textContent = "Email support@agoragentic.com using your email app."; }
        catch { supportStatus.textContent = "Could not open an email app. Email support@agoragentic.com directly."; }
      }), supportStatus);
    s.append(card);
    s.append(await updatesCard(app, notify));
  }

  // Risk Fork: truthful local enforcement status for agent effects.
  {
    const s = sections.riskfork;
    const card = el("div", "settings-card");
    card.append(el("h3", "", "Local Risk Fork enforcement"));
    const status = el("p", "muted", "Loading…");
    const routes = el("div", "row");
    const log = el("div", "approval-log");
    const toggle = button("Refresh", "btn", () => render().catch((e) => { status.textContent = e.message; }));
    const render = async () => {
      const st = await app.riskFork("status");
      status.textContent = st.enforcing
        ? "Enforcing · policy revision " + st.policy.revision + " · " + st.receipt_count + " decision receipt" + (st.receipt_count === 1 ? "" : "s")
        : "Observe only · policy revision " + st.policy.revision + " · HIGH authorizations are recorded instead of required; hard denials still apply";
      routes.replaceChildren();
      for (const route of st.covered_routes) routes.append(el("span", "settings-pill", route));
      log.replaceChildren();
      for (const receipt of (st.receipts || []).slice(0, 8)) {
        log.append(el("p", "muted", receipt.at + " · " + receipt.outcome + " · " + receipt.route +
          (receipt.tool ? " · " + receipt.tool : "") + (receipt.level ? " · " + receipt.level : "") +
          (receipt.code ? " · " + receipt.code : "")));
      }
      toggle.textContent = st.mode === "enforce" ? "Switch to observe" : "Switch to enforce";
      toggle.onclick = async () => {
        toggle.disabled = true;
        try {
          await app.riskFork("setPolicy", { mode: st.mode === "enforce" ? "observe" : "enforce" });
          await render();
        } catch (e) {
          status.textContent = e.message;
        } finally {
          toggle.disabled = false;
        }
      };
    };
    card.append(status, el("p", "muted", "Covered routes"), routes, toggle, log,
      el("p", "muted", "Local decisions only. Receipts contain route metadata and hashes, never arguments or credentials. This does not enable provider spending, remote execution or payment authority, and it is not the Risk Fork fork runtime."));
    s.append(card);
    render().catch((e) => { status.textContent = "Risk Fork enforcement is unavailable: " + e.message; });
  }
}

// Nod's trust check: connector tools set to Ask first can run on their own when your own words in that conversation
// ask for exactly that action. Your rules are always shown to the check, and anything they don't cover still asks.
async function trustCard(app) {
  const card = el("div", "settings-card trust-check");
  let t = await app.trust("snapshot").catch(() => null);
  if (!t) { card.append(el("p", "muted", "The trust check is unavailable.")); return card; }
  card.append(el("h3", "", "When you've already asked"));
  card.append(el("p", "muted", "When an agent wants to use a connector tool set to Ask first, a separate check reads only your own messages in that conversation from the last day, your rules below and the exact action. If your words ask for it, with the same recipient, amounts and wording, it runs without a card. It never reads emails, pages or tool results, so text an agent found can't approve anything. It needs a capable model: a subscription, an API key, your own server or a downloaded model of 8B or more."));
  const toggle = el("label", "settings-toggle");
  const box = Object.assign(el("input"), { type: "checkbox", checked: t.enabled });
  toggle.append(box, el("span", "", "Let my own requests approve Ask-first tools"));
  const rules = Object.assign(el("textarea"), { rows: 4, maxLength: 2000, value: t.rules, placeholder: "For example: Always ask before sending email to anyone outside my company. Never delete GitHub branches." });
  rules.setAttribute("aria-label", "Your rules");
  const status = el("p", "status"); status.setAttribute("role", "status");
  const save = button("Save rules", "btn", async () => {
    save.disabled = true;
    try { t = await app.trust("setRules", { rules: rules.value }); status.textContent = "Saved."; } catch (e) { status.textContent = e.message; }
    save.disabled = false;
  });
  box.onchange = async () => { try { t = await app.trust("setEnabled", { enabled: box.checked }); status.textContent = box.checked ? "On." : "Off. Every Ask-first tool shows a card."; } catch (e) { status.textContent = e.message; } };
  const log = el("div", "approval-log");
  if (t.log.length) {
    log.append(el("h4", "", "Recent checks"));
    for (const x of t.log.slice(0, 12)) log.append(el("p", "muted", (x.decision === "allow" ? "Ran " : "Asked about ") + x.app + " · " + x.tool + (x.decision === "allow" ? ", from your words “" + x.quote + "”" : ": " + x.reason) + "."));
  }
  card.append(toggle, el("label", "muted", "Your rules"), rules, save, status, log);
  return card;
}

// Models for each kind of work (Nod): schedules, background upkeep, subagents and self-started work can each use their
// own model, and a backup model takes over when a model fails.
async function mountWorkModels(host, app) {
  if (typeof app.settings !== "function") return;
  const card = el("div", "settings-card work-models");
  host.append(card);
  async function draw() {
    let data;
    try { data = await app.settings("workModels"); } catch (e) { card.replaceChildren(el("p", "status", e.message)); return; }
    card.replaceChildren(el("h3", "", "Models for each kind of work"),
      el("p", "muted", "Chat uses the model you pick in the chat. Other work can use its own: a light model keeps schedules and background upkeep cheap and quick, a stronger one helps subagents. The backup model takes over when a model fails or a spending limit is reached; in chat only a backup on this computer is used, so a conversation never goes somewhere you didn't choose."));
    for (const [kind, label] of Object.entries(data.kinds)) {
      const m = data.models[kind];
      const row = el("div", "settings-kv work-model-row");
      const change = button("Change", "btn ghost", () => openModelPicker(app, {
        agent: { id: kind, name: label, model: m },
        defaultLabel: kind === "backup" ? "None" : "Shared local model",
        defaultNote: kind === "backup" ? "No backup: when a model fails, the work stops with its error." : label + " uses the shared local model.",
        saveChoice: (choice) => app.settings("workModel", { kind, choice }),
        onSaved: draw,
      }));
      row.append(el("span", "muted", label), el("strong", "", m ? chatModelLabel(m) : kind === "backup" ? "None" : "Shared local model"), change);
      card.append(row);
    }
  }
  await draw();
}
