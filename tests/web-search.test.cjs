"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createWebSearch, htmlToText, duckDuckGoResults, privateAddress } = require("../src/web-search.cjs");

const DDG = `<div class="result results_links"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa&amp;rut=x">Example &amp; A</a><a class="result__snippet" href="#">First <b>result</b></a></div>
<div class="result result--ad"><a class="result__a" href="https://ads.example/">Ad</a></div>
<div class="result"><a class="result__a" href="https://example.net/b">B</a><a class="result__snippet">Second</a></div>`;

function harness(responses = {}) {
  let s = {};
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    const r = responses[new URL(String(url)).hostname] || { status: 200, body: "" };
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), { status: r.status || 200, headers: { "content-type": r.type || "application/json", ...(r.headers || {}) } });
  };
  const w = createWebSearch({ getState: () => s, updateState: (f) => f(s), encrypt: (v) => "enc:" + v, decrypt: (v) => v.slice(4), fetchImpl,
    lookup: async (h) => [{ address: h === "inside.example" ? "10.0.0.5" : "93.184.216.34" }] });
  return { w, calls, state: () => s };
}

test("DuckDuckGo results unwrap redirect links and skip ads; pages become readable text", () => {
  assert.deepEqual(duckDuckGoResults(DDG).map((r) => [r.title, r.url, r.snippet]), [["Example & A", "https://example.org/a", "First result"], ["B", "https://example.net/b", "Second"]]);
  assert.throws(() => duckDuckGoResults('<form id="challenge-form">'), /limiting/);
  const page = htmlToText("<html><head><title>T &amp; U</title><script>evil()</script></head><body><nav>menu</nav><h2>Heading</h2><p>Para one.</p><ul><li>Item</li></ul></body></html>");
  assert.equal(page.title, "T & U");
  assert.equal(page.text, "## Heading\nPara one.\n\n- Item");
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.20.0.1", "169.254.1.1", "::1", "fd00::1", "::ffff:127.0.0.1", "100.64.0.1"]) assert.ok(privateAddress(ip), ip);
  assert.ok(!privateAddress("93.184.216.34"));
});

test("with no keys searches use DuckDuckGo; a saved key moves that backend first, in Linger's order", async () => {
  const h = harness({ "html.duckduckgo.com": { body: DDG, type: "text/html" },
    "api.search.brave.com": { body: { web: { results: [{ title: "Brave hit", url: "https://b.example/", description: "d", age: "1 day" }] } } } });
  const r = await h.w.search({ query: "cats", recency: "week" });
  assert.equal(r.backend, "DuckDuckGo");
  assert.match(h.calls[0].init.body, /q=cats&kl=wt-wt&df=w/);
  await h.w.rpc("setKey", { backend: "brave", key: "BRAVEKEY" });
  assert.equal(h.state().webSearch.keys.brave, "enc:BRAVEKEY", "keys are stored encrypted");
  const b = await h.w.search({ query: "cats", site: "example.com" });
  assert.equal(b.backend, "Brave Search");
  assert.deepEqual(b.results[0], { title: "Brave hit", url: "https://b.example/", snippet: "d", published: "1 day" });
  assert.equal(h.calls[1].init.headers["x-subscription-token"], "BRAVEKEY");
  assert.match(h.calls[1].url, /q=cats\+site%3Aexample\.com/);
  assert.deepEqual((await h.w.rpc("snapshot")).order, ["brave", "duckduckgo"]);
});

test("a rejected key says so without leaking the key or query", async () => {
  const h = harness({ "api.tavily.com": { status: 401, body: {} } });
  await h.w.rpc("setKey", { backend: "tavily", key: "SECRETKEY" });
  await assert.rejects(h.w.search({ query: "private plans" }), (e) => e.code === "key_rejected" && !/SECRETKEY|private plans/.test(e.message));
});

test("Direct reads public pages, follows checked redirects, and refuses private addresses", async () => {
  const h = harness({ "example.com": { status: 301, headers: { location: "https://www.example.com/x" } },
    "www.example.com": { body: "<title>X</title><main><p>Hello</p></main>", type: "text/html" },
    "files.example": { body: "PK", type: "application/zip" } });
  const p = await h.w.open({ url: "https://example.com/" });
  assert.deepEqual([p.backend, p.url, p.title, p.text], ["Direct", "https://www.example.com/x", "X", "Hello"]);
  await assert.rejects(h.w.open({ url: "http://inside.example/" }), (e) => e.code === "blocked");
  await assert.rejects(h.w.open({ url: "http://127.0.0.1:8080/" }), (e) => e.code === "blocked");
  await assert.rejects(h.w.open({ url: "file:///C:/secret.txt" }), /full web address/);
  await assert.rejects(h.w.open({ url: "https://files.example/a.zip" }), /isn't a web page/);
});

test("a hidden TodoMVC main never replaces the visible heading", () => {
  const body = '<header><h1>todos</h1></header><main class="main" hidden=""><label>Toggle All Input</label></main>';
  assert.equal(htmlToText(body).text, "# todos");
  assert.equal(htmlToText('<div hidden><main>nested</main></div><article>Visible</article>').text, "Visible");
  assert.equal(htmlToText('<main><span hidden>empty</span></main><main>Second</main>').text, "Second");
  assert.equal(htmlToText('<main><h2 hidden>empty</h2></main><p>Fallback</p>').text, "Fallback");
  assert.equal(htmlToText('<main hidden="false">hidden</main><div hidden="until-found">hidden</div>').text, "");
});

test("readable landmarks exclude hidden descendants and inert markup before choosing content", () => {
  const page = htmlToText('<title>Cats &amp; Dogs</title><!-- <main>comment</main> -->' +
    '<script>const unused = "<main>script</main>"</script><template><main>template</main></template>' +
    '<nav><main>navigation</main></nav><p>outside</p><main data-x="a > b" data-hidden="yes">' +
    '<h2>Visible</h2><div HIDDEN><div>one</div>two</div><p>Before<span hidden>three</span> after</p>' +
    '<p title="hidden" aria-hidden="true">Still visible</p></main>');
  assert.deepEqual(page, { title: "Cats & Dogs", text: "## Visible\nBefore after\nStill visible" });
});

test("inline visibility respects inheritance, overrides and non-visibility attributes", () => {
  const text = htmlToText('<main><div style="Display : none !important; display: block"><p style="visibility:visible">bad</p></div>' +
    '<p style="display:none; DISPLAY:block">First</p><div style="visibility:hidden">bad' +
    '<span style="visibility:visible">Second</span></div><span style="content-visibility: hidden">bad</span>' +
    '<span style="visibility: collapse">bad</span><span style="--display:none" data-style="display:none">Third</span></main>').text;
  assert.equal(text.replace(/\s+/g, " "), "First Second Third");
});

test("only open disclosures and visible summaries contribute to selection", () => {
  const page = htmlToText('<details><summary>Summary</summary><main>closed</main></details>' +
    '<dialog><main>dialog</main></dialog><details open><p>Open</p></details>');
  assert.equal(page.text.replace(/\s+/g, " "), "Summary Open");
});

test("deep fragments, empty headings and escaped text stay readable without recursive traversal", () => {
  const text = htmlToText('<main><h2><span hidden>empty</span></h2>' +
    '<div>'.repeat(3000) + '&lt;literal&gt; &amp;lt;' + '</div>'.repeat(3000) + '</main>').text;
  assert.equal(text, "<literal> &lt;");
  assert.equal(htmlToText("<main>Read<em>this</em>now</main>").text, "Read this now");
});
