"use strict";
const path = require("node:path");

// Disposable updater-lab packaging only. Production package.json remains the
// source of truth; this helper returns a copy with shortcut side effects off.
const LAB_APP_ID = "com.agoragentic.desktop.updater-lab";
const LAB_LABEL = "Agoragentic Desktop (Updater Lab)";
const LAB_INSTALL_DIR = "D:\\Agoragentic\\Agoragentic Desktop Updater Lab";

function labInstallerInclude(source) {
  if (typeof source !== "string" || !source.trim()) throw new TypeError("Production installer include source is required.");
  const finish = source.match(/\n!macro customFinishPage\r?\n[\s\S]*?\n!macroend\r?\n/);
  if (!finish) throw new Error("Production installer include customFinishPage anchor was not found.");
  const withoutFinish = source.replace(finish[0], "\n");
  const replaced = withoutFinish.replaceAll("D:\\Agoragentic\\Agoragentic Desktop", LAB_INSTALL_DIR);
  if (replaced === withoutFinish) throw new Error("Production installer include lab install path anchor was not found.");
  return replaced;
}

function labPackageConfig(pkg, { installerInclude } = {}) {
  const build = pkg.build || {};
  const nsis = { ...(build.nsis || {}) };
  // Let electron-builder derive the lab's uninstall GUID from its distinct
  // app ID, even if production starts pinning a GUID in future.
  delete nsis.guid;
  return {
    ...pkg,
    productName: LAB_LABEL,
    build: {
      ...build,
      appId: LAB_APP_ID,
      nsis: {
        ...nsis,
        createDesktopShortcut: false,
        createStartMenuShortcut: false,
        runAfterFinish: false,
        shortcutName: LAB_LABEL,
        uninstallDisplayName: LAB_LABEL,
        ...(installerInclude ? { include: path.resolve(installerInclude) } : {}),
      },
    },
  };
}

module.exports = { LAB_APP_ID, LAB_LABEL, LAB_INSTALL_DIR, labInstallerInclude, labPackageConfig };
