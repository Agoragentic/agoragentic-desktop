# Desktop governed agent families

Desktop can supervise Triptych OS families through the private owner loopback
service. The existing external mode remains available: set
`AGORAGENTIC_FAMILY_TOKEN` before starting Desktop and keep the compatible
service on `http://127.0.0.1:47831`.

For opt-in local supervision, set `AGORAGENTIC_FAMILY_RUNTIME` at Desktop
startup to an absolute path ending in `agent-os-local-runtime.mjs`. Desktop
captures and removes this variable before any renderer or helper starts. The
service is not started automatically. The Agent families page offers Start and
Stop controls; the main process starts Electron's Node runtime with a fresh
ephemeral bearer token, an isolated owner directory under the Desktop profile,
stdio IPC, and the arguments `family supervise <directory>`.

Deployment is owner-confirmed in a native dialog. Desktop sends the exact
mandate to the service preview route, binds the returned digest into the
confirmation summary, and only then posts the mandate and digest to create the
family. The dialog displays the complete bounded mandate and digest. Mandates
include `approved: true`, a unique `requestId`, local model, goal, source
values, budget, depth, child, TTL, and spawn-review settings. Child
`spawn`/`manage` authority is opt-in; approval for child spawns defaults on.
The optional `objective: "sum"` mode is offered by the form for verified
integer source totals when supported by the installed runtime.

The renderer receives only the bounded `agentFamilies` RPC. It never receives
the owner token, runtime path, child process, or filesystem path used by the
supervisor. All family controls remain loopback-only and bearer-authenticated.
