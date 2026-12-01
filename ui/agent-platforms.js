const el = (tag, text = "", cls = "") => {
  const e = document.createElement(tag);
  e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
export async function mountAgentPlatforms(root, app) {
  const panel = el("section", "", "panel stack"),
    form = el("form", "", "row"),
    kind = el("select"),
    name = el("input"),
    url = el("input"),
    token = el("input"),
    list = el("div", "", "stack"),
    status = el("p", "", "status");
  function action(label, handler) {
    const b = el("button", label, "btn");
    b.type = "button";
    b.onclick = async () => {
      b.disabled = true;
      try {
        await handler();
      } catch (e) {
        status.textContent = e.message;
      } finally {
        b.disabled = false;
      }
    };
    return b;
  }
  for (const [v, t] of [
    ["mcp", "MCP server"],
    ["a2a", "A2A agent"],
  ]) {
    const o = el("option", t);
    o.value = v;
    kind.append(o);
  }
  name.placeholder = "Platform name";
  url.placeholder = "https://…";
  token.placeholder = "Optional access token";
  token.type = "password";
  const register = action("Add platform", async () => {
    await call("register", {
      kind: kind.value,
      name: name.value,
      url: url.value,
      token: token.value,
    });
    token.value = "";
  });
  form.onsubmit = (e) => e.preventDefault();
  form.append(kind, name, url, token, register);
  panel.append(
    el("h2", "Agent platforms"),
    el(
      "p",
      "Discover MCP tools and grant the agent access to individual text resources. Connect an A2A agent to look up an existing task.",
      "muted",
    ),
    form,
    status,
    list,
  );
  root.append(panel);
  async function call(action, payload) {
    const result = await app.platforms(action, payload);
    await refresh();
    return result;
  }
  async function refresh() {
    const data = await app.platforms("snapshot");
    list.replaceChildren();
    for (const s of data.servers) {
      const card = el("article", "", "card stack");
      card.append(el("strong", s.name), el("p", s.url, "muted"));
      const bar = el("div", "", "row");
      bar.append(
        action("Refresh", () => call("refresh", { id: s.id })),
        action("Forget", () => call("forget", { id: s.id })),
      );
      card.append(bar);
      if (s.kind === "a2a") {
        card.append(
          el("p", (s.skills || []).map((x) => x.name).join(" · "), "muted"),
        );
        const task = el("input");
        task.placeholder = "Existing task ID";
        card.append(
          task,
          action("Read task status", async () => {
            const t = await call("readTask", {
              id: s.id,
              taskId: task.value.trim(),
            });
            status.textContent = t.id + " · " + t.state;
          }),
        );
      } else {
        if (s.tools.length)
          card.append(
            el(
              "p",
              "Advertised tools · " + s.tools.map((t) => t.name).join(", "),
              "muted",
            ),
          );
        if (!s.resources?.length)
          card.append(
            el(
              "p",
              "This server publishes no selectable text resources.",
              "muted",
            ),
          );
        for (const r of s.resources || []) {
          const row = el("div", "", "row"),
            grant = s.grants.find((g) => g.uri === r.uri);
          row.append(el("span", r.name));
          if (grant)
            row.append(
              action("Read now", async () => {
                const receipt = await call("run", {
                  id: s.id,
                  grantId: grant.id,
                });
                status.textContent = receipt.result;
              }),
              action("Revoke", () =>
                call("revoke", { id: s.id, grantId: grant.id }),
              ),
            );
          else
            row.append(
              action("Allow scheduled read", () =>
                call("grant", { id: s.id, uri: r.uri }),
              ),
            );
          card.append(row);
        }
      }
      list.append(card);
    }
  }
  await refresh();
}
