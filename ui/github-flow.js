const make = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
const button = (text, cls, fn) => {
  const node = make("button", cls, text);
  node.type = "button";
  node.addEventListener("click", fn);
  return node;
};
function safeGithubUrl(value) {
  try {
    const url = new URL(String(value));
    return url.origin === "https://github.com" && !url.username && !url.password ? url.href : null;
  } catch (_) { return null; }
}
export function appendGithubSources(parent, sources, app, conversationId) {
  const valid = (Array.isArray(sources) ? sources : []).map(item => ({
    label: String(item?.label || item?.title || "GitHub source").slice(0, 180),
    url: safeGithubUrl(item?.url),
  })).filter(item => item.url);
  if (!valid.length) return;
  const list = make("div", "github-sources");
  list.append(make("small", "muted", "Sources"));
  for (const item of valid) {
    const link = document.createElement("a");
    link.href = item.url; link.textContent = item.label;
    link.addEventListener("click", event => {
      event.preventDefault();
      app.githubRepo("openSource", {conversationId, url:item.url}).catch(error=>app.notify(error.message));
    });
    list.append(link);
  }
  parent.append(list);
}
export async function mountGithubFlow(root, app, { conversationId = null, onSelected } = {}) {
  if (typeof app.githubRepo !== "function") return null;
  const panel = make("section", "panel github-flow");
  panel.append(make("h2", "section-title", "Start with GitHub"));
  panel.append(make("p", "muted", "Sign in, choose a repository, and I’ll explain what is blocked in this conversation with links to the evidence."));
  const status = make("p", "status"); status.setAttribute("role", "status");
  const account = make("p", "muted");
  const actions = make("div", "row");
  let pollTimer = null;
  const signIn = button("Sign in to GitHub", "btn primary", async () => {
    signIn.disabled = true; status.textContent = "Opening GitHub sign-in…";
    try { await app.githubRepo("signIn", { conversationId }); await refresh(); }
    catch (error) { status.textContent = error.message; signIn.disabled = false; }
  });
  const cancel = button("Cancel", "btn", async () => {
    try { await app.githubRepo("cancelSignIn", {}); } catch (error) { status.textContent = error.message; }
    await refresh();
  });
  cancel.hidden = true; actions.append(signIn, cancel);
  const picker = make("div", "github-repo-picker");
  const repoSelect = document.createElement("select");
  repoSelect.className = "github-repo-select";
  repoSelect.setAttribute("aria-label", "Repository");
  repoSelect.append(make("option", "", "Choose a repository"));
  const analyze = button("Analyze blockers", "btn primary", async () => {
    const repo = repoSelect.selectedOptions[0]?._repo;
    if (!repo) return;
    analyze.disabled = true; status.textContent = "Analyzing repository blockers…";
    try { const selected = await app.githubRepo("select", {repoId: repo.id, fullName: repo.fullName, conversationId}); onSelected?.(selected); status.textContent = "Brief added to this conversation."; }
    catch (error) { status.textContent = error.message; analyze.disabled = false; }
  });
  analyze.disabled = true;
  repoSelect.addEventListener("change", () => { analyze.disabled = !repoSelect.selectedOptions[0]?._repo; });
  const more = button("Load more repositories", "btn", async () => {
    more.disabled = true;
    try { const result = await app.githubRepo("list", { page: Number(picker.dataset.page || 1) + 1 }); picker.dataset.page = result.page || ""; appendRepos(result); }
    catch (error) { status.textContent = error.message; }
    more.disabled = false;
  });
  more.hidden = true; picker.append(repoSelect, analyze); panel.append(account, actions, status, picker, more); root.append(panel);
  function appendRepos(result) {
    for (const repo of (result.repos || [])) {
      const option = make("option", "", (repo.fullName || repo.name || "Repository") + (repo.private ? " · private" : " · public"));
      option.value = String(repo.id); option._repo = repo; option.dataset.private = repo.private ? "true" : "false";
      repoSelect.append(option);
    }
    more.hidden = !result.hasMore;
  }
  async function refresh() {
    const state = await app.githubRepo("status", {conversationId});
    account.textContent = state.account ? "Signed in as " + state.account.login : "";
    signIn.hidden = Boolean(state.account) || state.authPending; cancel.hidden = !state.authPending;
    status.textContent = state.authMessage || "";
    if (state.authPending && state.userCode) status.textContent = "Enter code " + state.userCode + " in the GitHub window.";
    if (state.watch?.enabled) status.textContent += (state.watch.lastError ? " Last check failed: " + state.watch.lastError : " Watching · last check " + (state.watch.lastCheckedAt || "pending"));
    else if (state.watch && !state.watch.enabled) status.textContent += " Watching stopped.";
    picker.hidden = !state.account;
    signIn.disabled = Boolean(state.authPending);
    if (state.account && !picker.dataset.page) {
      picker.dataset.page = "loading";
      try {
        const result = await app.githubRepo("list", {page:1});
        picker.dataset.page = String(result.page); appendRepos(result);
        if (!result.repos.length) status.textContent = "GitHub returned no accessible repositories for this account.";
      } catch(error) {
        delete picker.dataset.page;
        status.textContent=error.message;
        signIn.hidden=false;signIn.disabled=false;signIn.textContent="Reconnect GitHub";
      }
    }
    if (state.authPending && !pollTimer) pollTimer = setInterval(() => { if (root.isConnected) refresh().catch(() => {}); else { clearInterval(pollTimer); pollTimer = null; } }, 2000);
    if (!state.authPending && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }
  picker.hidden = true;
  await refresh(); return { refresh, close: () => { if (pollTimer) clearInterval(pollTimer); } };
}
