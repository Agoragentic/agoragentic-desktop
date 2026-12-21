"use strict";
// Premortem a plan with the Agoragentic Premortem Golden Loop package (local, no network, no spend): Gary Klein's
// six-month failure frame and its ranked failure categories, turned into plain lenses (plus money, operations and
// outside change) that the agent answers for the actual plan: what went wrong, a warning sign, a change to make now.
const path = require("node:path");
const fs = require("node:fs");

// Plain-language versions of the package's failure categories.
const LENS = {
  "audience-mismatch": ["The people it's for", "Did the people this is for actually want it, show up and act, or did it reach the wrong people?"],
  "distribution-gap": ["Getting the word out", "Did enough of the right people hear about it, again and again, not just once at the start?"],
  "success-metric-drift": ["Measuring the wrong thing", "Did you watch busy-looking numbers while the real goal slipped?"],
};
const EXTRA = [
  { category: "Money and time", ask: "Did it cost more or take longer than planned, and run out before it worked?", likelihood: 4, severity: 4 },
  { category: "Running it day to day", ask: "Did the day-to-day work (people, suppliers, tools, permits) break down?", likelihood: 3, severity: 4 },
  { category: "Something outside changed", ask: "Did a competitor, rule, price or season change underneath the plan?", likelihood: 3, severity: 3 },
];
const clip = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

// Never score only the prefix of a decision. A long reference can precede
// the constraint that matters. Limit input separately from the displayed frame.
function decisionField(value, name) {
  const text = String(value ?? "").trim();
  if (text.length > 8192) throw Error("Shorten the " + name + " to 8192 characters or fewer and try again.");
  return text.replace(/\s+/g, " ");
}

function createPremortem({ dataDir, load = () => import("agoragentic-premortem-golden-loop/src/core.mjs") }) {
  // Only the per-call directory is passed to Golden Loop. The parent may already contain files.
  const root = path.join(dataDir, "premortem-empty");
  async function plan({ plan, audience = "", success = "" } = {}) {
    plan = decisionField(plan, "plan");
    audience = decisionField(audience, "audience");
    success = decisionField(success, "success criterion");
    if (plan.length < 8) throw Error("Say the plan in a sentence or two.");
    fs.mkdirSync(root, { recursive: true });
    const core = await load();
    const repo = fs.mkdtempSync(path.join(root, "plan-"));
    let s;
    try {
      s = await core.runPremortemSession({ repo, plan, audience, success });
    } finally {
      // Remove only this empty directory. Never recursively remove files here.
      fs.rmdirSync(repo);
    }
    if (s.status !== "complete") return { status: "needs_context", question: s.question || "Who is this for, and what does success look like?" };
    // The package's ranked failure categories, as plain questions that fit any plan (its sentences are written for
    // software launches, and a small model repeats what it's handed), plus a few the package doesn't cover.
    const fromPackage = (s.failure_reasons || []).slice(0, 6).map((r) => ({ category: LENS[r.id]?.[0] || clip(r.id, 60).replace(/-/g, " "), ask: LENS[r.id]?.[1] || clip(r.assumption, 240), likelihood: r.likelihood, severity: r.severity }));
    const seen = new Set(fromPackage.map((x) => x.category));
    const lenses = [...fromPackage, ...EXTRA.filter((x) => !seen.has(x.category))].slice(0, 6);
    return {
      status: "complete",
      frame: clip(String(s.frame ?? "").replace(/\b(?:https?:\/\/|www\.)[^\s<>]{80,}/gi, "[link]"), 400),
      lenses,
      howToAnswer: "Answer in the frame: it is six months from now and the plan has failed. For each lens, write for THIS plan (never about software, repos or installs unless the plan is software): what went wrong, one early warning sign to watch for, and one change to make now. Keep each lens's likelihood and severity (1-5), adjusting them if the plan's details call for it. Then say the most likely failure, the most dangerous one, the hidden assumption, and a short checklist before starting.",
      source: "agoragentic-premortem-golden-loop (local, no network, no spend)",
    };
  }
  return { plan };
}

module.exports = { createPremortem };
