"use strict";
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http"),
  crypto = require("node:crypto");
const root = path.resolve(__dirname, ".."),
  artifact = fs.mkdtempSync(path.join(root, ".tailnet-pair-smoke-"));
const requested = process.argv
  .slice(2)
  .find((value) => value.toLowerCase().endsWith(".exe"));
let runtimeRoot = root,
  packageVersion = "source",
  asarSha256 = null;
if (requested) {
  const asarPath = path.join(
    path.dirname(path.resolve(requested)),
    "resources",
    "app.asar",
  );
  if (!fs.existsSync(asarPath))
    throw Error("Installed executable has no resources/app.asar: " + asarPath);
  const asar = require("@electron/asar"),
    extracted = path.join(artifact, "app");
  for (const entry of asar.listPackage(asarPath)) {
    const file = entry.replaceAll("\\", "/").replace(/^\//, "");
    if (!(file === "package.json" || /^src\/.*\.cjs$/.test(file))) continue;
    const target = path.join(extracted, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, asar.extractFile(asarPath, path.normalize(file)));
  }
  runtimeRoot = extracted;
  const manifest = JSON.parse(
    fs.readFileSync(path.join(extracted, "package.json"), "utf8"),
  );
  packageVersion = String(manifest.version || "");
  asarSha256 = crypto
    .createHash("sha256")
    .update(fs.readFileSync(asarPath))
    .digest("hex");
}
const { createTailnetCompanion } = require(
  path.join(runtimeRoot, "src", "tailnet-companion.cjs"),
);
const { createTailnetCoordination } = require(
  path.join(runtimeRoot, "src", "tailnet-coordination.cjs"),
);
const { createRoomTurns } = require(
  path.join(runtimeRoot, "src", "room-agents.cjs"),
);
const status = (ip) => ({
  BackendState: "Running",
  Self: { Online: true, TailscaleIPs: [ip] },
  Peer: {
    peer: {
      Online: true,
      TailscaleIPs: [ip === "100.64.0.1" ? "100.64.0.2" : "100.64.0.1"],
    },
  },
});
function store(ip, agent, room, chat) {
  return {
    workspace: {
      agents: [{ id: agent, name: agent, goal: "Contribute to room goals" }],
    },
    roomLibrary: {
      rooms: [
        {
          id: room,
          name: "Shared launch room",
          memberAgentIds: [agent],
          ownerAgentId: agent,
        },
      ],
      pages: [],
    },
    conversations: [
      { id: chat, roomId: room, title: "Shared launch room", messages: [] },
    ],
    roomGoals: [],
  };
}
function update(get) {
  return (fn) => {
    const next = structuredClone(get());
    const value = fn(next);
    Object.assign(get(), next);
    return value;
  };
}
function runner(prefix) {
  return async () => ({
    complete: async (messages) => {
      let input = {};
      try {
        input = JSON.parse(messages.at(-1).content);
      } catch {}
      const paired = String(input.contributions || "").includes(
        "Paired agent recommendation",
      );
      return (
        prefix +
        " " +
        (paired
          ? "synthesis with remote contribution for "
          : "contribution for ") +
        (input.goal || input.objective || "the typed objective")
      );
    },
  });
}
async function wait(get, id) {
  const stop = Date.now() + 15000;
  while (Date.now() < stop) {
    const goal = get().roomGoals.find((g) => g.id === id);
    if (goal && ["completed", "failed"].includes(goal.status)) return goal;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw Error("room goal timed out");
}
(async () => {
  let stateA = store("100.64.0.1", "agent-a", "room-a", "chat-a"),
    stateB = store("100.64.0.2", "agent-b", "room-b", "chat-b");
  let coordA, coordB, companionA, companionB;
  try {
    coordB = createTailnetCoordination({
      getState: () => stateB,
      updateState: update(() => stateB),
      runner: runner("remote"),
      notify: () => {},
      createTransport: (opts) => {
        companionB = createTailnetCompanion({
          ...opts,
          getState: () => stateB,
          testAdapter: true,
          execFile: async () => status("100.64.0.2"),
          serverFactory: http.createServer,
        });
        return companionB;
      },
    });
    const post = async (url, token, pathName, body, signal) => {
      const response = await fetch(url + pathName, {
        method: "POST",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok) throw Error("peer HTTP " + response.status);
      return response.json();
    };
    const offered = await coordB.rpc("start", { roomIds: ["room-b"] });
    const actualPeer = offered.offerUrl,
      fakePeer = actualPeer.replace("127.0.0.1", "100.64.0.2");
    const mapFetch = async (url, options) =>
      fetch(String(url).replace(fakePeer, actualPeer), options);
    coordA = createTailnetCoordination({
      getState: () => stateA,
      updateState: update(() => stateA),
      runner: runner("local"),
      notify: () => {},
      createTransport: (opts) => {
        companionA = createTailnetCompanion({
          ...opts,
          getState: () => stateA,
          testAdapter: true,
          execFile: async () => status("100.64.0.1"),
          serverFactory: http.createServer,
          fetchImpl: mapFetch,
        });
        return companionA;
      },
    });
    const turnsA = createRoomTurns({
      getState: () => stateA,
      updateState: update(() => stateA),
      runner: runner("local"),
      notify: () => {},
      peerContribution: coordA.contribute,
    });
    await coordA.rpc("connect", {
      roomId: "room-a",
      url: fakePeer,
      token: offered.credential,
    });
    assert.equal((await coordA.rpc("snapshot")).links.length, 1);
    assert.equal(
      (await post(actualPeer, offered.credential, "/v1/agent-status", {}))
        .ready,
      true,
    );
    const goal = turnsA.startGoal(
      "chat-a",
      "Typed launch objective: verify peer contribution.",
    );
    const finished = await wait(() => stateA, goal.id);
    assert.equal(finished.status, "completed", JSON.stringify(finished));
    const remoteMessages = stateB.conversations[0].messages;
    assert.ok(
      remoteMessages.some(
        (m) =>
          m.handoffStage === "received" &&
          m.content.includes(
            "Typed launch objective: verify peer contribution.",
          ),
      ),
      JSON.stringify(remoteMessages),
    );
    assert.ok(
      remoteMessages.some((m) => m.handoffStage === "replied"),
      JSON.stringify(remoteMessages),
    );
    assert.ok(
      stateA.conversations[0].messages.some(
        (m) => m.handoffStage === "contributed",
      ),
    );
    assert.match(finished.result, /remote contribution/);
    const serialized = JSON.stringify({ stateA, stateB });
    assert.doesNotMatch(serialized, new RegExp(offered.credential));
    assert.doesNotMatch(serialized, /synthetic|secret|pairing/i);
    const links = (await coordA.rpc("snapshot")).links;
    assert.equal(links.length, 1);
    await coordA.rpc("disconnect", { id: links[0].id });
    await companionB.stop();
    await assert.rejects(
      post(actualPeer, offered.credential, "/v1/agent-status", {}),
    );
    await companionA.stop();

    const receipt = {
      ok: true,
      artifact,
      executable: requested || null,
      packageVersion,
      asarSha256,
      typedObjectiveReachedPeer: true,
      actualHttpTransport: true,
      localResult: finished.result,
      remoteReceipts: remoteMessages.filter((m) => m.handoffStage).length,
      unlinkRevoked: true,
      secretFreeState: true,
    };
    fs.writeFileSync(
      path.join(artifact, "tailnet-pair.json"),
      JSON.stringify(receipt, null, 2),
    );
    console.log(
      JSON.stringify({
        ...receipt,
        receipt: path.join(artifact, "tailnet-pair.json"),
      }),
    );
  } finally {
    await Promise.allSettled([coordA?.close(), coordB?.close()]);
  }
})().catch((error) => {
  console.error(error.stack);
  process.exitCode = 1;
});
