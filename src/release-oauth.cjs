"use strict";

function publisherClient(env) {
  const id = String(env.DESKTOP_GOOGLE_CLIENT_ID || "").trim();
  const secret = String(env.DESKTOP_GOOGLE_CLIENT_SECRET || "").trim();
  if (!id && !secret) return null;
  if (!/^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(id) || !/^[\x21-\x7e]{1,1024}$/.test(secret))
    throw Error("Supply a valid Google Desktop OAuth client ID and client secret together.");
  return { googleClientId: id, googleClientSecret: secret };
}

function applyPublisherOAuth(pkg, env) {
  const client = publisherClient(env);
  if (!client) return false;
  pkg.agoragentic ??= {};
  pkg.agoragentic.oauth ??= {};
  Object.assign(pkg.agoragentic.oauth, client);
  return true;
}

// Compare the package metadata actually loaded by the app. A local client override
// or the publisher credentials inherited by the runner cannot stand in for it.
function verifyPublisherOAuth(staged, packaged, env) {
  const expected = staged.agoragentic?.oauth || {};
  const actual = packaged.agoragentic?.oauth || {};
  const configured = publisherClient({
    DESKTOP_GOOGLE_CLIENT_ID: expected.googleClientId,
    DESKTOP_GOOGLE_CLIENT_SECRET: expected.googleClientSecret,
  });
  if (env.PUBLISH === "true") {
    const required = publisherClient(env);
    if (!required || !configured || required.googleClientId !== configured.googleClientId ||
        required.googleClientSecret !== configured.googleClientSecret)
      throw Error("Stable Google publisher configuration is missing or does not match the release inputs.");
  }
  for (const key of ["googleClientId", "googleClientSecret"]) {
    const value = configured?.[key] || "";
    if ((expected[key] ?? "") !== value || (actual[key] ?? "") !== value)
      throw Error("Packaged Google publisher configuration does not match the release snapshot.");
  }
}

module.exports = { applyPublisherOAuth, verifyPublisherOAuth };
