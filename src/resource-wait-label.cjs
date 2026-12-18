"use strict";

const { resourceWaitLabel } = require("../ui/resource-wait-label.mjs");
function queueFields(meta) {
  const code = meta?.code;
  return code === "foreground-priority" || code === "server-busy" ? {code} : {};
}
module.exports = { resourceWaitLabel, queueFields };
