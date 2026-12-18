"use strict";

// Bind both packaged apps and their manifest to the same platform identities.
const fs = require("node:fs");
const path = require("node:path");
const file = path.join(__dirname, "..", "package.json");
const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
const publisher = (process.env.DESKTOP_WINDOWS_PUBLISHER || "").trim();
const team = (process.env.DESKTOP_APPLE_TEAM || "").trim();
if (!/^[A-Z0-9]{10}$/.test(team)) throw Error("Set DESKTOP_APPLE_TEAM before packaging a notarized release.");
if (pkg.agoragentic.updateFeed !== "https://agoragentic.com/desktop/releases" || pkg.agoragentic.releaseRepo !== "Agoragentic/agoragentic-desktop") throw Error("Unexpected website release destination.");
pkg.agoragentic.updatePublisher = publisher;
pkg.agoragentic.updateTeamId = team;
// This command is only used for stable releases. Preview builds remain account-optional.
if (!require("../src/release-oauth.cjs").applyPublisherOAuth(pkg, process.env))
  throw Error("Stable release requires DESKTOP_GOOGLE_CLIENT_ID and DESKTOP_GOOGLE_CLIENT_SECRET.");
fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
