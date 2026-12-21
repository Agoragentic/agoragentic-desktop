const make = (tag, className, text) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
};

const labels = { "gmail.search": "Gmail threads", "gmail.thread": "Gmail conversation", "drive.search": "Drive files", "calendar.list": "Calendar events" };

function resultText(result) {
  if (!result || typeof result !== "object") return "The Workspace viewer returned no data.";
  if (result.kind === "denied") return result.message || "The request was denied.";
  if (result.kind === "approval") return result.message || result.title || "Approval is required to continue.";
  if (result.kind === "complete" || result.kind === "data") return "Results loaded.";
  return result.message || "The Workspace viewer returned an unexpected result.";
}

export function mountGoogleWorkspace(root, app, { onClose } = {}) {
  let session = null;
  let pendingApproval = null;
  let lastRequest = null;
  let generation = 0;
  let activeRequest = 0;
  let busy = false;
  let expiryTimer = null;
  let closed = false;
  let invalidatedStart = null;
  let unsubscribe = null;
  const drafts = { gmail: "", drive: "", start: "", end: "" };
  const closeHost = id => {
    if (!id) return;
    const cleared = () => void app.googleWorkspace("close", { id }).catch(() => {});
    // Keep the main-process screen lock until the replacement UI has painted.
    if (typeof requestAnimationFrame === "function")
      requestAnimationFrame(() => requestAnimationFrame(cleared));
    else cleared();
  };

  const clearExpiry = () => { if (expiryTimer) clearTimeout(expiryTimer); expiryTimer = null; };
  const reset = message => {
    const old = session;
    generation++;
    activeRequest = 0;
    busy = false;
    clearExpiry();
    session = null;
    pendingApproval = null;
    lastRequest = null;
    for (const key of Object.keys(drafts)) drafts[key] = "";
    render(message);
    closeHost(old?.id);
  };
  const ensureSession = () => {
    if (closed || !session) throw Error("Start the temporary Workspace view first.");
    if (Date.now() >= session.expiresAt) { reset("The five-minute Workspace view expired. Start it again to reconnect."); throw Error("Workspace view expired."); }
    return session;
  };
  const statusLine = make("p", "status");
  statusLine.setAttribute("role", "status");
  const body = make("div", "google-workspace-body");
  const render = message => {
    body.replaceChildren();
    if (message) statusLine.textContent = message;
    if (!session) {
      body.append(
        make("p", "muted", "Open a five-minute read-only view of the Google services you connected. Desktop excludes this temporary view and Google connection from new backups. Text you copy into chat can be saved. Stop external screen sharing first. Desktop blocks new Freefall screen tasks during this view."),
        make("p", "muted", "The account connection remains optional; this viewer starts only when you choose it."),
      );
      const start = make("button", "btn primary", "Start read-only Workspace view");
      start.type = "button";
      start.disabled = busy;
      start.addEventListener("click", startView);
      body.append(start);
      return;
    }
    const expires = new Date(session.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    body.append(make("p", "muted", `Temporary read-only view · expires at ${expires}. Results are not saved.`));
    const forms = make("div", "google-workspace-forms");
    const addSearch = (label, operation, placeholder, key) => {
      const form = make("form", "google-workspace-form");
      const input = make("input"); input.type = "search"; input.placeholder = placeholder; input.setAttribute("aria-label", label + " query");
      input.required = true; input.maxLength = 500; input.value = drafts[key];
      input.addEventListener("input", () => { drafts[key] = input.value; });
      const button = make("button", "btn", label);
      button.type = "submit";
      form.append(input, button);
      form.addEventListener("submit", event => { event.preventDefault(); void request(operation, { query: input.value.trim() }); });
      forms.append(form);
    };
    if (session.services.has("gmail")) addSearch("Search Gmail", "gmail.search", "Search Gmail (for example: from:team@example.com)", "gmail");
    if (session.services.has("googledrive")) addSearch("Search Drive", "drive.search", "Start of Drive file title", "drive");
    if (session.services.has("googlecalendar")) {
      const calendar = make("form", "google-workspace-form");
      const start = make("input"); start.type = "datetime-local"; start.setAttribute("aria-label", "Calendar start");
      const end = make("input"); end.type = "datetime-local"; end.setAttribute("aria-label", "Calendar end");
      start.required = end.required = true; start.value = drafts.start; end.value = drafts.end;
      start.addEventListener("input", () => { drafts.start = start.value; });
      end.addEventListener("input", () => { drafts.end = end.value; });
      const calendarButton = make("button", "btn", "List Calendar"); calendarButton.type = "submit";
      calendar.append(start, end, calendarButton);
      calendar.addEventListener("submit", event => {
        event.preventDefault();
        const from = Date.parse(start.value), to = Date.parse(end.value);
        if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 31 * 86400000) {
          statusLine.textContent = "Choose a start and end within a 31-day window."; return;
        }
        void request("calendar.list", { startTime: new Date(from).toISOString(), endTime: new Date(to).toISOString() });
      });
      forms.append(calendar);
    }
    body.append(forms);
    if (session.services.has("googledrive")) body.append(make("p", "muted", "Drive matches the start of file titles in My Drive and files shared with you outside shared drives."));
    for (const control of forms.querySelectorAll("button, input")) control.disabled = busy || Boolean(pendingApproval);
    if (pendingApproval) renderApproval(body);
    else if (["complete", "data"].includes(lastRequest?.result?.kind)) renderResult(body, lastRequest.operation, lastRequest.input, lastRequest.result);
  };
  const renderApproval = host => {
    const approval = make("section", "panel google-workspace-approval");
    approval.append(make("h3", "", pendingApproval.title || "Approval required"), make("p", "muted", labels[pendingApproval.operation] || "Google Workspace"), make("p", "", pendingApproval.message || "Review this request before continuing."));
    const choices = Array.isArray(pendingApproval.choices) && pendingApproval.choices.length
      ? pendingApproval.choices.map(choice => {
        const raw = typeof choice === "object" ? String(choice.value || "") : String(choice);
        const value = raw === "ALLOW_ONCE" ? "allow" : raw === "DENY_ONCE" ? "deny" : raw;
        return { value, label: typeof choice === "object" ? String(choice.label || value || "Choice") : value };
      })
      : [{ value: "allow", label: "Allow once" }, { value: "deny", label: "Deny once" }, { value: "cancel", label: "Cancel" }];
    const row = make("div", "row");
    for (const choice of [...choices.filter(choice => ["allow", "deny"].includes(choice.value)), { value: "cancel", label: "Cancel request" }]) {
      const button = make("button", "btn", choice.label); button.type = "button"; button.disabled = busy;
      button.addEventListener("click", () => void decide(choice.value));
      row.append(button);
    }
    approval.append(row); host.append(approval);
  };
  const renderResult = (host, operation, input, result) => {
    const section = make("section", "panel google-workspace-results");
    section.append(make("h3", "", labels[operation] || "Google Workspace"));
    const data = result.data ?? {};
    const addCard = (title, fields) => {
      const card = make("article", "google-workspace-result-card");
      card.append(make("h4", "", title));
      for (const [label, value] of fields) if (value !== undefined && value !== null && value !== "") card.append(make("p", "", `${label}: ${String(value)}`));
      section.append(card);
    };
    if (Array.isArray(data.threads)) for (const thread of data.threads) {
      const subject = thread.subject || thread.messages?.[0]?.subject || thread.id || "Gmail thread";
      addCard(subject, [["From", thread.messages?.[0]?.sender], ["Preview", thread.messages?.[0]?.snippet], ["Messages", thread.messageCount]]);
      if (thread.id) { const button = make("button", "btn ghost", "Open thread"); button.type = "button"; button.addEventListener("click", () => void request("gmail.thread", { threadId: thread.id })); section.append(button); }
    }
    if (Array.isArray(data.messages)) for (const message of data.messages) addCard(message.subject || "Gmail message", [["From", message.sender], ["Date", message.date], ["Message", message.body || message.snippet]]);
    if (Array.isArray(data.files)) for (const file of data.files) addCard(file.name || "Drive file", [["Type", file.mimeType], ["Modified", file.modifiedAt], ["Link", file.url]]);
    if (Array.isArray(data.events)) for (const event of data.events) addCard(event.title || "Calendar event", [["Start", event.start], ["End", event.end], ["Location", event.location]]);
    if (!data.threads && !data.messages && !data.files && !data.events) {
      const details = make("dl", "google-workspace-result-details");
      for (const [key, value] of Object.entries(data)) if (value !== undefined && value !== null && typeof value !== "object") details.append(make("dt", "", key), make("dd", "", String(value)));
      section.append(details.childElementCount ? details : make("p", "muted", "The request completed without displayable rows."));
    }
    if (result.data?.nextPage) {
      const next = make("button", "btn", "Load next page"); next.type = "button";
      next.addEventListener("click", () => void request(operation, { ...input, page: result.data.nextPage }));
      section.append(next);
    }
    if (data.incompleteSearch) section.append(make("p", "muted", "Google returned an incomplete Drive search. Some matches may be missing."));
    if (Array.isArray(data.files) && !data.files.length)
      section.append(make("p", "muted", "No matching Drive files on this page."));
    if ([data.threads, data.messages, data.events].some(rows => Array.isArray(rows) && !rows.length))
      section.append(make("p", "muted", "No matching results in this view."));
    host.append(section);
  };
  async function request(operation, input) {
    if (busy || pendingApproval) return;
    let current;
    try { current = ensureSession(); } catch (error) { statusLine.textContent = error.message; return; }
    const token = generation, requestId = ++activeRequest;
    busy = true;
    pendingApproval = null;
    lastRequest = { operation, input, result: null };
    statusLine.textContent = "Loading…";
    render();
    try {
      const result = await app.googleWorkspace("call", { id: current.id, operation, input });
      if (token !== generation || requestId !== activeRequest || !session || session.id !== current.id) return;
      if (result?.kind === "approval") pendingApproval = { ...result, operation, input };
      lastRequest.result = result;
      statusLine.textContent = resultText(result);
      busy = false;
      render();
    } catch (error) {
      if (token !== generation || requestId !== activeRequest) return;
      lastRequest.result = { kind: "error", message: error.message };
      statusLine.textContent = error.message;
      busy = false;
      render();
    }
  }
  async function decide(choice) {
    if (!pendingApproval || busy) return;
    let current;
    try { current = ensureSession(); } catch (error) { statusLine.textContent = error.message; return; }
    const token = generation, requestId = ++activeRequest;
    busy = true;
    const approval = pendingApproval;
    statusLine.textContent = "Submitting your choice…";
    render();
    try {
      const result = await app.googleWorkspace("decide", { id: current.id, approvalId: approval.id, choice });
      if (token !== generation || requestId !== activeRequest || !session || session.id !== current.id) return;
      pendingApproval = null;
      lastRequest.result = result;
      statusLine.textContent = resultText(result);
      busy = false;
      render();
    } catch (error) { if (token === generation && requestId === activeRequest) { busy = false; pendingApproval = null; statusLine.textContent = error.message; render(); } }
  }
  async function startView() {
    if (session || busy || closed) return;
    busy = true;
    const token = ++generation;
    invalidatedStart = null;
    statusLine.textContent = "Starting temporary view…";
    render();
    try {
      const started = await app.googleWorkspace("start");
      if (token !== generation || closed) { closeHost(started?.id); return; }
      if (started?.id && invalidatedStart === started.id) {
        closeHost(started.id);
        throw Error("The temporary Workspace view was closed.");
      }
      const expiresAt = typeof started?.expiresAt === "number" ? started.expiresAt : Date.parse(started?.expiresAt || "");
      if (!started?.id || !Number.isFinite(expiresAt)) throw Error("Workspace viewer did not return a valid temporary session.");
      const services = new Set(Array.isArray(started.googleServices) ? started.googleServices : []);
      if (!["gmail", "googledrive", "googlecalendar"].some(id => services.has(id))) {
        closeHost(started.id);
        throw Error("Connect a Google service to use this viewer.");
      }
      session = { id: started.id, expiresAt, services };
      if (services.has("googlecalendar")) {
        // datetime-local expects wall time. Keep user edits through subsequent renders.
        const localMinute = date => new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
        const from = new Date(), to = new Date(from);
        to.setHours(from.getHours() + 1);
        drafts.start = localMinute(from);
        drafts.end = localMinute(to);
      }
      busy = false;
      const remaining = Math.max(0, session.expiresAt - Date.now());
      expiryTimer = setTimeout(() => { if (session?.id === started.id) reset("The five-minute Workspace view expired. Start it again to reconnect."); }, remaining);
      statusLine.textContent = "Ready. Choose a read-only Workspace view.";
      render();
    } catch (error) { if (token === generation && !closed) { busy = false; statusLine.textContent = error.message; render(); } }
  }
  async function closeView() {
    dispose(); onClose?.();
  }
  const card = make("section", "panel google-workspace-modal");
  const heading = make("div", "page-head");
  heading.append(make("h2", "section-title", "Google Workspace · read-only"));
  const close = make("button", "btn", "Close viewer"); close.type = "button"; close.addEventListener("click", () => void closeView());
  heading.append(close);
  card.append(heading, statusLine, body);
  root.replaceChildren(card);
  unsubscribe = typeof app.onGoogleWorkspaceClosed === "function"
    ? app.onGoogleWorkspaceClosed(event => {
      if (!session && busy) invalidatedStart = event?.id;
      if (!session || event?.id !== session.id) return;
      reset("The temporary Workspace view was closed.");
    })
    : null;
  render();
  function dispose() {
    const current = session; closed = true; generation++; activeRequest = 0; clearExpiry();
    session = null; pendingApproval = null; lastRequest = null; busy = false;
    Object.keys(drafts).forEach(key => { drafts[key] = ""; });
    unsubscribe?.(); unsubscribe = null; root.replaceChildren(); closeHost(current?.id);
  }
  return { close: closeView, start: startView, dispose };
}
