"use strict";
// Recent events from connected apps, for event triggers and proactive updates. Fixed, read-only endpoints:
//   GitHub – your notifications (review requests, mentions, assigned issues, CI on your PRs)
//   Linear – the most recently updated issues you can see
//   Slack  – messages that mention you and direct messages to you (as Linger reads its Slack inbox)
const clean = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const PROVIDERS = Object.freeze({ github: "GitHub", linear: "Linear", slack: "Slack" });

async function readEvents(provider, proxy) {
  const events = [];
  const add = (id, title, detail, url, at) => { if (id) events.push({ id: provider + ":" + clean(id, 200), title: clean(title, 240), detail: clean(detail, 300), url: /^https:\/\//.test(url || "") ? String(url).slice(0, 500) : "", at: clean(at, 40) }); };
  if (provider === "github") {
    const list = await proxy("https://api.github.com/notifications?per_page=20");
    for (const n of Array.isArray(list) ? list : []) {
      const api = String(n.subject?.url || "");
      const web = api.replace("https://api.github.com/repos/", "https://github.com/").replace("/pulls/", "/pull/");
      add(n.id + ":" + n.updated_at, n.subject?.title, (n.repository?.full_name || "") + " · " + (n.subject?.type || "") + " · " + String(n.reason || "").replace(/_/g, " "), web, n.updated_at);
    }
  } else if (provider === "linear") {
    const r = await proxy("https://api.linear.app/graphql", "POST", { query: "query DesktopRecentIssues { issues(first: 20, orderBy: updatedAt) { nodes { id identifier title url updatedAt state { name } assignee { name } } } }" });
    if (r?.errors) throw Error("Linear declined the issue lookup.");
    for (const i of r?.data?.issues?.nodes || []) add(i.id + ":" + i.updatedAt, i.identifier + " " + i.title, [i.state?.name, i.assignee?.name && "assigned to " + i.assignee.name].filter(Boolean).join(" · "), i.url, i.updatedAt);
  } else if (provider === "slack") {
    const me = await proxy("https://slack.com/api/auth.test");
    if (!me?.ok || !me.user_id) throw Error("Slack didn't confirm the account.");
    for (const [query, kind] of [["<@" + me.user_id + ">", "mention"], ["is:dm", "direct message"]]) {
      const r = await proxy("https://slack.com/api/search.messages?" + new URLSearchParams({ query, sort: "timestamp", sort_dir: "desc", count: "10" }));
      if (!r || r.ok !== true || !Array.isArray(r.messages?.matches))
        throw Error("Slack search did not return a complete result.");
      for (const m of r.messages.matches) {
        if (m.user === me.user_id) continue;
        const at = m.ts ? new Date(Number(m.ts) * 1000).toISOString() : "";
        add((m.channel?.id || "") + ":" + m.ts, (m.username || "Someone") + (m.channel?.name && kind === "mention" ? " in #" + m.channel.name : "") + ": " + m.text, kind, m.permalink, at);
      }
    }
  } else throw Error("Event triggers support GitHub, Linear and Slack.");
  const seen = new Set();
  return events.filter((e) => !seen.has(e.id) && seen.add(e.id)).slice(0, 40);
}
module.exports = { readEvents, PROVIDERS };
