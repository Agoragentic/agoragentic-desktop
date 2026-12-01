export function mountMarket(root, app) {
  function node(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function button(text, fn, primary = false) {
    const b = node("button", primary ? "btn primary" : "btn", text);
    b.type = "button";
    b.addEventListener("click", fn);
    return b;
  }
  async function action(b, fn) {
    b.disabled = true;
    try {
      await fn();
    } catch (e) {
      status.textContent = e.message;
    } finally {
      if (b.isConnected) b.disabled = false;
    }
  }
  const head = node("div", "page-head");
  head.append(
    node("h1", "", "Marketplace"),
    button("Account settings", app.openSettings),
  );
  const search = node("form", "market-search row");
  const term = node("input");
  term.type = "search";
  term.placeholder = "Search capabilities";
  term.setAttribute("aria-label", "Search capabilities");
  const submit = node("button", "btn primary", "Search");
  submit.type = "submit";
  search.append(term, submit);
  const status = node("p", "status");
  status.setAttribute("role", "status");
  const pane = node("div", "stack");
  root.replaceChildren(head, search, status, pane);
  let filter = "",
    offset = 0,
    serial = 0,
    held = false;
  async function catalog(nextOffset = 0) {
    const version = ++serial;
    offset = nextOffset;
    status.textContent = "Loading capabilities…";
    try {
      const data = await app.market(filter ? "search" : "discover", {
        task: filter,
        offset,
      });
      if (version !== serial) return;
      held =
        data.availability?.status === "read_only" ||
        data.availability?.custody?.status === "frozen" ||
        data.availability?.paid_execution === "temporarily_unavailable";
      const cards = node("div", "market-grid");
      const items = data.capabilities || [];
      for (const item of items) {
        const card = node("article", "card stack");
        card.append(
          node("span", "eyebrow", item.category || "Capability"),
          node("h2", "", item.name),
          node("p", "muted", item.description || ""),
          button("Review capability", () => details(item)),
        );
        const meta = node("div", "listing-meta");
        if (item.price_per_unit != null)
          meta.append(
            node(
              "span",
              "",
              Number(item.price_per_unit) === 0 ? "Free" : (!item.currency || /^usdc?$/i.test(item.currency) ? "$" + item.price_per_unit : item.price_per_unit + " " + item.currency) + " a call",
            ),
          );
        if (item.success_count != null)
          meta.append(
            node("span", "", Number(item.success_count).toLocaleString() + " successful calls"),
          );
        card.insertBefore(meta, card.lastChild);
        cards.append(card);
      }
      const nav = node("div", "row");
      if (offset > 0)
        nav.append(button("Previous", () => catalog(Math.max(0, offset - 24))));
      if (data.has_more) nav.append(button("Next", () => catalog(offset + 24)));
      status.textContent = items.length
        ? offset +
          1 +
          "–" +
          (offset + items.length) +
          " of " +
          data.total +
          " capabilities"
        : "No capabilities match this search.";
      pane.replaceChildren();
      if (held)
        pane.append(
          node(
            "p",
            "availability",
            "Browsing only for now: Agoragentic has paused paid runs, so you can look but not buy.",
          ),
        );
      pane.append(cards, nav);
    } catch (e) {
      if (version === serial) {
        status.textContent = e.message;
        pane.replaceChildren(button("Retry catalog", () => catalog(offset)));
      }
    }
  }
  function details(item) {
    ++serial;
    status.textContent = "";
    const card = node("section", "panel stack");
    const back = button("← Catalog", () => catalog(offset));
    const input = node("textarea");
    input.rows = 4;
    input.value = '{\n  "text": ""\n}';
    const sample = item.input_schema?.properties;
    if (sample && typeof sample === "object")
      input.value = JSON.stringify(
        Object.fromEntries(
          Object.entries(sample).map(([key, val]) => [
            key,
            val.default ??
              (val.type === "string"
                ? ""
                : val.type === "boolean"
                  ? false
                  : val.type === "array"
                    ? []
                    : val.type === "object"
                      ? {}
                      : 0),
          ]),
        ),
        null,
        2,
      );
    const label = node("label", "field", "Provider input (JSON)");
    label.append(input);
    const review = node("div", "stack");
    const quote = button(
      "Request quote",
      () =>
        action(quote, async () => {
          review.replaceChildren();
          let payload;
          try {
            payload = JSON.parse(input.value);
          } catch {
            throw Error("Enter valid JSON for the provider input.");
          }
          if (!payload || Array.isArray(payload) || typeof payload !== "object")
            throw Error("Use a JSON object for the provider input.");
          const response = await app.market("quote", {
            capability_id: item.id,
            input: payload,
          });
          const q = response.quote || response;
          const preflight = await app.market("procurement", {
            quote_id: q.quote_id,
          });
          const decision =
            preflight.procurement_check?.decision || preflight.decision;
          input.readOnly = true;
          quote.hidden = true;
          const amount = q.quoted_price_usdc + " USDC";
          review.append(
            node("h2", "", "Review execution"),
            node("p", "", item.name + " · " + amount),
            node("code", "muted", "Quote " + q.quote_id),
            node("p", "muted", "Procurement decision · " + decision.status),
          );
          if (q.expires_at)
            review.append(
              node(
                "p",
                "muted",
                "Expires " + new Date(q.expires_at).toLocaleString(),
              ),
            );
          const execute = button(
            "Confirm and run for " + amount,
            () =>
              action(execute, async () => {
                execute.hidden = true;
                const result = await app.market("execute", {
                  quote_id: q.quote_id,
                });
                if (
                  result.status === "pending_approval" ||
                  result.error === "pending_approval"
                ) {
                  status.textContent =
                    "Waiting for supervisor approval" +
                    (result.approval_id ? " · " + result.approval_id : "") +
                    ". Return here after approval.";
                  execute.textContent = "Retry approved quote · " + amount;
                  execute.hidden = false;
                  return;
                }
                const receipt = node("section", "panel stack");
                receipt.append(
                  node("h2", "", "Execution receipt"),
                  node("pre", "", JSON.stringify(result, null, 2)),
                );
                if (result.invocation_id) {
                  const refresh = button("Refresh run status", () =>
                    action(refresh, async () => {
                      const run = await app.market("status", {
                        invocation_id: result.invocation_id,
                      });
                      receipt.querySelector("pre").textContent = JSON.stringify(
                        run,
                        null,
                        2,
                      );
                    }),
                  );
                  receipt.append(refresh);
                }
                review.append(receipt);
                status.textContent = "Marketplace returned a result.";
              }),
            true,
          );
          review.append(
            execute,
            button("Edit input", () => details(item)),
          );
          status.textContent =
            "Review the locked input and cost before execution.";
        }),
      true,
    );
    card.append(
      node("div", "eyebrow", item.category || "Capability"),
      node("h2", "", item.name),
      node("p", "muted", item.description || ""),
      label,
      quote,
      review,
    );
    if (held) {
      quote.disabled = true;
      quote.textContent = "Execution on hold";
      review.append(
        node(
          "p",
          "availability",
          "The Marketplace currently allows discovery only.",
        ),
      );
    }
    pane.replaceChildren(back, card);
  }
  search.addEventListener("submit", (e) => {
    e.preventDefault();
    filter = term.value.trim();
    catalog(0);
  });
  catalog(0);
}
