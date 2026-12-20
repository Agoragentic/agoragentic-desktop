// Custom connectors: add any MCP server by URL or by the command that starts it, choose Allow / Ask first / Off
// for each tool, and give it to agents on the Agents page.
import { supportLabel, toolCapability } from "./connector-support.js";

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const button = (text, run, cls = "btn") => {
  const b = el("button", cls, text);
  b.type = "button";
  b.onclick = run;
  return b;
};
const POLICY = { allow: "Allow", ask: "Ask first", off: "Off" };

function freefallDestination() {
  // Freefall 0.3's MCP tools don't report the active session's provider.
  // A loopback CLI can still use hosted models.
  return el("p", "mcp-buy", "Screen destination unverified. Check the model provider in Freefall before approving. It can be local or cloud-based, even when Prime runs locally.");
}

export async function mountCustomConnectors(root, app) {
  const section = el("section", "mcp-connectors");
  section.setAttribute("aria-labelledby", "mcp-connectors-title");
  root.append(section);
  const status = el("p", "agents-status");
  status.setAttribute("role", "status");
  const run = async (work, done) => {
    status.textContent = "";
    try { const out = await work(); if (done) status.textContent = done; return out; }
    catch (e) { status.textContent = e.message; }
  };

  let view = 0, request = 0;
  async function render(adding = false) {
    const ticket = ++request;
    let snap;
    try {
      snap = await app.mcpConnectors("snapshot");
    } catch (error) {
      if (ticket !== request) return;
      if (!view) throw error;
      status.textContent = error.message;
      return;
    }
    if (ticket !== request) return;
    const generation = ++view;
    section.replaceChildren();
    const head = el("div", "mcp-head");
    const t = el("div");
    const h = el("h2", "", "Custom connectors"); h.id = "mcp-connectors-title";
    t.append(h, el("p", "muted", "Connect any MCP server, by URL or by the command that starts it on this PC. Then pick which agents can use it on the Agents page."));
    head.append(t);
    if (!adding) head.append(button("Add connector", () => render(true), "btn"));
    section.append(head, status);
    if (adding) section.append(form());
    const gh = snap.servers.find((x) => x.github);
    section.append(githubCard(gh));
    if (!snap.servers.some(s => s.freefall)) section.append(freefallCard());

    for (const s of snap.servers) mountServer(s, generation);
    if (snap.log?.length) {
      const d = el("details", "mcp-log");
      d.append(el("summary", "", "Recent tool calls"));
      const ul = el("ul");
      for (const l of snap.log.slice(0, 15)) ul.append(el("li", "", new Date(l.at).toLocaleString() + " · " + (l.agentName ? l.agentName + " · " : "") + l.server + " · " + l.tool + " · " + l.result + (l.error ? " (" + l.error + ")" : "")));
      d.append(ul);
      section.append(d);
    }
  }

  // Replace just this server's controls. Other connector forms may contain unsaved input.
  function mountServer(server, generation) {
    const card = el("article", "mcp-card");
    card.dataset.serverId = server.id;
    section.append(card);
    let busy = false;
    function draw(s, focusTool) {
      card.replaceChildren();
      card.className = "mcp-card";
      if (!s) {
        card.append(el("p", "muted", server.name + " was removed."));
        return;
      }
      const update = async (work, focus, operation) => {
        if (busy || generation !== view) return;
        busy = true;
        const controls = [...card.querySelectorAll("select"), ...card.querySelectorAll("button")];
        controls.forEach(control => { control.disabled = true; });
        let latest, message, removed;
        try {
          const result = await work();
          latest = result.server;
          removed = result.removed;
          message = result.message;
        } catch (error) {
          message = error.message;
          // A lost acknowledgement may follow a committed change. Read local state
          // once without resubmitting the policy or invoking a tool.
          const unverified = { ...s, status: "error", tools: [], error: "Could not verify the saved tools. Refresh this connector." };
          try {
            if (operation !== "refresh") {
              const snap = await app.mcpConnectors("snapshot");
              latest = snap.servers.find(row => row.id === s.id);
            } else latest = unverified;
          } catch {
            latest = unverified;
          }
        } finally {
          busy = false;
          controls.forEach(control => { control.disabled = false; });
        }
        if (generation !== view) return;
        status.textContent = message;
        draw(latest, focus);
        if (removed) await render();
      };
      const top = el("div", "mcp-card-top");
      const where = s.transport === "http" ? s.url : [s.command, ...(s.args || [])].join(" ");
      const name = el("div");
      name.append(el("strong", "", s.name), el("span", "muted mcp-where", where));
      const count = (s.tools || []).length;
      const badge = s.status === "connected"
        ? el("span", "mcp-state is-ok", count + (count === 1 ? " tool" : " tools"))
        : el("span", "mcp-state is-error", "Can’t connect");
      top.append(name, badge);
      card.append(top);
      if (s.error) card.append(el("p", "mcp-error", s.error));
      if (s.freefall) {
        card.className += " mcp-freefall";
        card.append(el("p", "muted", "Start a task, check its status, list tasks or stop the current task. Desktop asks each time. Press Esc twice in Freefall to stop."));
      }
      if (s.envNames?.length) card.append(el("p", "muted", "Environment: " + s.envNames.join(", ") + " (stored encrypted)"));
      if (s.hasToken) card.append(el("p", "muted", "Access token stored encrypted."));
      if (!s.freefall && s.tools?.length)
        card.append(el("p", "muted", "Labels follow your saved tool policy. With Ask first, an explicit request in chat can count as approval. Agent access and other limits still apply."));
      const list = el("ul", "mcp-tools");
      let selected;
      for (const tool of s.tools || []) {
        const li = el("li");
        const label = el("div");
        label.append(el("code", "", tool.name), tool.readOnly ? el("span", "mcp-ro", "read-only") : "", el("span", "muted", tool.description || ""));
        const policy = tool.policy;
        const badge = supportLabel(toolCapability(s, policy));
        label.append(badge);
        const sel = el("select");
        sel.setAttribute("aria-label", "Policy for " + tool.name);
        for (const [v, l] of Object.entries(POLICY)) {
          if (s.freefall && v === "allow") continue;
          const o = el("option", "", l); o.value = v; sel.append(o);
        }
        sel.value = policy;
        sel.onchange = async () => {
          const requested = sel.value;
          const focused = document.activeElement === sel;
          return update(async () => {
            const saved = await app.mcpConnectors("setPolicy", { id: s.id, tool: tool.name, policy: requested });
            const confirmed = saved?.id === s.id && saved.tools?.find(row => row.name === tool.name)?.policy;
            if (confirmed !== requested) throw Error("Policy change could not be confirmed. Check the current selection.");
            return { server: saved, message: tool.name + " · " + POLICY[confirmed] };
          }, focused ? tool.name : undefined);
        };
        if (focusTool === tool.name) selected = sel;
        li.append(label, sel);
        list.append(li);
      }
      card.append(list);
      const actions = el("div", "agent-card-actions");
      const refresh = button("Refresh", () => update(async () => {
        const saved = await app.mcpConnectors("refresh", { id: s.id });
        if (saved?.id !== s.id) throw Error("Could not verify the refreshed connector.");
        return { server: saved, message: saved.status === "connected" ? "Refreshed." : "Could not refresh " + s.name + "." };
      }, undefined, "refresh"));
      const remove = button("Remove", async () => {
        if (busy || generation !== view) return;
        if (!confirm("Remove " + s.name + "? Agents lose access to its tools." + (s.freefall ? " Stop active work in Freefall first. Removing the connector may leave app tasks running." : ""))) return;
        await update(async () => {
          const removed = await app.mcpConnectors("remove", { id: s.id });
          if (removed !== true) throw Error("Could not confirm removal.");
          return { removed, message: "Removed." };
        });
      }, "btn ghost");
      actions.append(refresh, remove);
      card.append(actions);
      if (focusTool) (selected || refresh).focus();
    }
    draw(server);
  }

  // Guided GitHub setup: GitHub's token page opens pre-filled; the person creates the token there and pastes it here.
  function githubCard(existing) {
    const card = el("article", "mcp-github");
    card.setAttribute("aria-label", "GitHub for Prime");
    card.append(el("strong", "", existing ? "GitHub settings for Prime" : "Connect GitHub for Prime"));
    card.append(el("p", "muted", existing
      ? "Check the tool policies below for access to repositories, issues and pull requests. Paste a new token below to replace it."
      : "Choose repositories for Prime. Review the tool policies after connecting to see which actions need approval."));
    const steps = el("ol", "mcp-steps");
    const s1 = el("li");
    const owner = Object.assign(el("input"), { placeholder: "Your username or an organization (optional)", maxLength: 39 });
    owner.setAttribute("aria-label", "Token owner");
    s1.append(el("span", "", "Open GitHub. The token's name, expiry (90 days) and permissions are filled in. Pick the repositories, then select Generate token."), owner,
      button("Open GitHub to create the token", () => run(() => app.mcpConnectors("openGithubTokenPage", { owner: owner.value.trim() }), "GitHub opened in your browser.")));
    const s2 = el("li");
    const token = Object.assign(el("input"), { type: "password", placeholder: "github_pat_…", autocomplete: "off" });
    token.setAttribute("aria-label", "GitHub token");
    const connect = button(existing ? "Replace token" : "Connect", async () => {
      connect.disabled = true; connect.textContent = "Connecting…";
      const out = await run(() => app.mcpConnectors("addGithub", { token: token.value }));
      token.value = "";
      if (out) { await render(); status.textContent = "GitHub connected with " + out.tools.length + " tools and given to Prime."; }
      else { connect.disabled = false; connect.textContent = existing ? "Replace token" : "Connect"; }
    }, "btn primary");
    s2.append(el("span", "", "Copy the token and paste it here. It's stored encrypted on this PC."), token, connect);
    steps.append(s1, s2);
    card.append(steps);
    return card;
  }

  function freefallCard() {
    const card = el("details", "mcp-card mcp-freefall");
    const summary = el("summary");
    summary.append(el("strong", "", "Freefall"), el("span", "muted", "Screen assistance · Opt-in"));
    const body = el("div", "mcp-freefall-setup");
    body.append(
      freefallDestination(),
      el("p", "", "Ask Prime to preview a task, guide you on screen or work in a background app. Each request needs your approval."),
      el("p", "muted", "Install the Freefall CLI and configure its model first. Use one connected Freefall app for Background mode. " +
        (app.platform === "darwin" ? "Requires macOS 14 or later on Apple silicon." : "Freefall support on this platform is in preview."))
    );
    const guide = button("Open Freefall setup guide", () => run(() => app.mcpConnectors("openFreefallGuide")), "btn ghost");
    const field = el("label", "agent-field");
    const executable = Object.assign(el("input"), {
      type: "text", placeholder: "Use freefall from PATH", autocomplete: "off", spellcheck: false,
    });
    field.append(el("span", "", "Freefall CLI path (optional)"), executable,
      el("small", "muted", "Choose a trusted executable. Desktop starts it locally with the mcp argument and checks its tools."));
    const consent = Object.assign(el("input"), { type: "checkbox" });
    const disclosure = el("label", "agents-inline");
    disclosure.append(consent, el("span", "", "I understand Freefall can send my screen to its model even in a dry run. Without the app connected, it may capture the whole display. Background tasks can change data."));
    const actions = el("div", "agent-card-actions");
    const connect = button("Connect Freefall to Prime", async () => {
      if (!consent.checked || connect.disabled) return;
      connect.disabled = consent.disabled = executable.disabled = true;
      connect.textContent = "Checking Freefall…";
      const out = await run(() => {
        status.textContent = "Starting the local Freefall CLI can take up to two minutes.";
        return app.mcpConnectors("addFreefall", { executable: executable.value.trim(), consent: true });
      });
      if (out) {
        await render();
        status.textContent = "Prime can request Freefall tasks. Try “Use Freefall to preview how to find the Print menu.”";
      } else {
        connect.disabled = consent.disabled = executable.disabled = false;
        connect.textContent = "Connect Freefall to Prime";
      }
    }, "btn primary");
    connect.disabled = true;
    consent.onchange = () => { connect.disabled = !consent.checked; };
    actions.append(connect, guide);
    body.append(field, disclosure, actions);
    card.append(summary, body);
    return card;
  }

  function form() {
    const f = el("form", "agent-editor");
    f.setAttribute("aria-label", "Add custom connector");
    const field = (label, input, hint) => { const l = el("label", "agent-field"); l.append(el("span", "", label), input); if (hint) l.append(el("small", "muted", hint)); f.append(l); return l; };
    const name = Object.assign(el("input"), { required: true, maxLength: 80, placeholder: "Linear, Sentry, my notes server…" });
    field("Name", name);
    const kind = el("div", "mcp-kind");
    kind.setAttribute("role", "radiogroup");
    kind.setAttribute("aria-label", "Connection type");
    const radio = (value, text, checked) => { const r = el("input"); r.type = "radio"; r.name = "mcp-kind"; r.value = value; r.checked = checked; const l = el("label", "agents-inline"); l.append(r, document.createTextNode(" " + text)); kind.append(l); return r; };
    const httpR = radio("http", "URL", true);
    radio("command", "Command on this PC", false);
    f.append(kind);
    const url = Object.assign(el("input"), { placeholder: "https://mcp.example.com/mcp", type: "url" });
    const token = Object.assign(el("input"), { type: "password", placeholder: "Optional", autocomplete: "off" });
    const cmd = Object.assign(el("input"), { placeholder: "npx -y @modelcontextprotocol/server-filesystem C:\\Notes" });
    const cwd = Object.assign(el("input"), { placeholder: "Optional" });
    const env = Object.assign(el("textarea"), { rows: 2, placeholder: "API_KEY=…  (one per line, optional)" });
    const httpFields = [field("Server URL", url), field("Access token", token, "Sent as a Bearer token. Stored encrypted.")];
    const cmdFields = [field("Command", cmd, "Runs on this PC without a shell, only when an agent uses it. Only add commands you trust."), field("Working folder", cwd), field("Environment variables", env, "Stored encrypted.")];
    const sync = () => { const http = httpR.checked; for (const x of httpFields) x.hidden = !http; for (const x of cmdFields) x.hidden = http; };
    kind.onchange = sync; sync();
    const actions = el("div", "agent-card-actions");
    const submit = el("button", "btn primary", "Connect"); submit.type = "submit";
    actions.append(submit, button("Cancel", () => render()));
    f.append(actions);
    f.onsubmit = async (e) => {
      e.preventDefault();
      submit.disabled = true; submit.textContent = "Connecting…";
      const out = await run(() => app.mcpConnectors("add", { name: name.value, transport: httpR.checked ? "http" : "command", url: url.value, token: token.value, command: cmd.value, cwd: cwd.value, env: env.value }));
      submit.disabled = false; submit.textContent = "Connect";
      if (out) { await render(); status.textContent = out.name + " connected with " + out.tools.length + " tools."; }
    };
    queueMicrotask(() => name.focus());
    return f;
  }

  await render();
}

// Approval cards for Ask-first tool calls an agent made in this conversation.
export async function appendMcpApprovals(container, app, conversationId, onDone) {
  const { pending, receipts = [] } = await app.mcpConnectors("snapshot", { conversationId });
  for (const p of [...receipts.filter(r => ["running", "unknown", "awaiting-external-approval"].includes(r.status)), ...pending]) {
    const isWallet = p.serverId === "builtin:x402";
    const isPostRequest = isWallet && p.tool === "request";
    const isPostCharge = isWallet && p.tool === "pay" && p.args?.method === "POST";
    const isWaiting = p.status === "waiting";
    const card = el("div", "mcp-approval");
    card.dataset.pendingId = p.id;
    card.setAttribute("role", "group");
    card.setAttribute("aria-label", (isWaiting ? "Approve " : "Receipt for ") + p.tool);
    const title = !isWaiting ? p.serverName + " · " + p.tool + (p.status === "running" ? " is running"
      : p.status === "awaiting-external-approval" ? " is waiting for approval at the destination" : " — outcome unknown")
      : (p.agentName || "An agent") + (isPostRequest ? " wants to send a POST request"
        : isWallet ? " wants to pay from your wallet" : p.serverId === "builtin:browser"
          ? " needs your OK in the Agent browser" : " wants to use " + p.serverName + " · " + p.tool);
    card.append(el("strong", "", title));
    if (p.quoteId) card.append(el("p", "muted", "Marketplace quote " + p.quoteId));
    // A marketplace purchase reads as a sentence: what, from whom, for how much (who gets paid is fixed on approval).
    if (p.freefall) {
      if (p.tool === "freefall_run_task") {
        const mode = {
          "dry-run": "Dry-run previews the task without clicking or typing.",
          guide: "Guide shows the steps on screen without clicking or typing.",
          background: "Background can take multiple actions and change data. Choose Decline and request a dry-run if you only want a preview.",
        }[p.args.mode];
        card.append(freefallDestination(), el("p", "mcp-buy", mode), el("pre", "mcp-args", p.args.text),
          el("p", "muted", "Freefall may send your screen to its model. A standalone dry run can capture the whole display. This mode stays set in the shared session. Press Esc twice in the Freefall app to stop."));
      } else {
        const detail = p.tool === "freefall_stop" ? "Stop the current Freefall task, including work started outside Desktop."
          : p.tool === "freefall_tasks" ? "Share all task titles and statuses from the Freefall session with this chat."
            : "Share the status and notes for Freefall task " + p.args.id + " with this chat.";
        card.append(el("p", "mcp-buy", detail));
      }
    } else if (p.serverId === "builtin:market" && p.args?.provider_name) {
      const usd = (v) => "$" + Number(v || 0).toFixed(Number(v) < 1 ? 3 : 2);
      card.append(el("p", "mcp-buy", "Buy “" + p.args.task + "” from " + p.args.provider_name + (p.args.seller ? " (" + p.args.seller + ")" : "") + " for " + usd(p.args.price_usdc) + ", at most " + usd(p.args.max_cost_usd) + ". Only this provider can be paid."));
      const details = el("details", "mcp-args-details"); details.append(el("summary", "", "Inputs sent"), el("pre", "mcp-args", JSON.stringify(p.args.input || {}, null, 2)));
      card.append(details);
    } else if (isWallet && p.args?.url) {
      let host = p.args.url; try { host = new URL(p.args.url).host; } catch {}
      if (isPostRequest && isWaiting) {
        card.append(el("p", "mcp-buy", "This sends the request to " + host + " once. The service may change data. Any charge requires a separate approval."));
      } else if (!isPostRequest) {
        const amount = Number(p.args.amountUsd || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
        card.append(el("p", "mcp-buy", "Pay $" + amount + " USDC on " + (p.args.networkName || "Base") + " for " + host + "."));
        if (isWaiting) card.append(el("p", "muted", isPostCharge
          ? "Your wallet asks you to sign, then Desktop resends this POST with the payment."
          : "Your wallet asks you to sign after you approve here."));
        card.append(el("p", "wallet-address", "From: " + (p.args.address || "Reconnect and request a new approval")), el("p", "wallet-address", "To: " + p.args.payTo));
      }
      const details = el("details", "mcp-args-details");
      details.open = isPostRequest;
      details.append(el("summary", "", isPostRequest ? "Request details" : "Request and network"),
        el("pre", "mcp-args", (p.args.method || "GET") + " " + p.args.url + (p.args.network ? "\nNetwork: " + p.args.network : "") +
          (p.args.body != null ? "\nBody: " + p.args.body : "")));
      card.append(details);
    } else if (p.serverId === "builtin:browser" && p.args?.page) {
      // A browser step reads as what you'd see: the button, the site, and what the form will send.
      let host = p.args.page; try { host = new URL(p.args.page).host; } catch {}
      const what = p.tool === "sign_in" ? "Sign in with your saved login on " + host
        : p.tool === "submit_form" ? "Submit “" + (p.args.text || "") + "” in “" + (p.args.field || "the form") + "” on " + host
        : "Press “" + (p.args.button || "a button") + "” on " + host;
      card.append(el("p", "mcp-buy", what));
      const form = p.args.form && Object.entries(p.args.form);
      if (form?.length) {
        const list = el("dl", "mcp-form");
        for (const [k, v] of form) list.append(el("dt", "", k), el("dd", "", v || "—"));
        card.append(list);
      }
      const details = el("details", "mcp-args-details"); details.append(el("summary", "", "Page"), el("pre", "mcp-args", p.args.page));
      card.append(details);
    } else {
      const pre = el("pre", "mcp-args", JSON.stringify(p.args, null, 2));
      card.append(pre);
    }
    if (p.why) card.append(el("p", "muted mcp-why", "Why it's asking: " + p.why + "."));
    const actions = el("div", "agent-card-actions");
    const decide = (action, extra = {}) => async () => {
      for (const b of actions.querySelectorAll("button")) b.disabled = true;
      try { await app.mcpConnectors(action, { pendingId: p.id, ...extra }); } catch (e) { app.notify?.(e.message); }
      onDone?.();
    };
    if (!isWaiting) {
      if (p.status === "unknown" || p.status === "awaiting-external-approval") {
        card.append(el("p", "muted", (p.error || "Desktop could not confirm the outcome.") +
          " Check the destination before choosing an outcome. This records what you verified without retrying the action."));
        actions.append(
          button("Verified completed", decide("reconcile", { conversationId, outcome: "completed" }), "btn"),
          button("Verified did not run", decide("reconcile", { conversationId, outcome: "not_performed" }), "btn ghost")
        );
        card.append(actions);
      }
      container.append(card);
      continue;
    }
    actions.append(button(isPostRequest ? "Send POST once" : isPostCharge ? "Approve charge and resend" : "Approve once", decide("approve"), "btn primary"));
    if (!p.freefall && !String(p.serverId).startsWith("builtin:")) {
      const always = button("Always allow " + p.tool, decide("approve", { always: true }), "btn ghost");
      always.title = "Runs this now, and from now on " + p.serverName + " · " + p.tool + " runs without asking, for every agent. Change it in Connections.";
      actions.append(always);
    }
    actions.append(button("Decline", decide("deny"), "btn ghost"));
    const age = Date.now() - Date.parse(p.created);
    card.append(el("p", "muted mcp-why", (p.serverId === "builtin:browser" ? "Runs in the Agent browser, only if it's still on the same page. " : "Sends these inputs to " + p.serverName + ". ") + "Expires " + (age > 20 * 3600000 ? "soon" : "in a day") + "."));
    card.append(actions);
    container.append(card);
  }
}
