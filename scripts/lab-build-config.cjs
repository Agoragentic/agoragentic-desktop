"use strict";

// Disposable updater-lab packaging only. Production package.json remains the
// source of truth; this helper returns a copy with shortcut side effects off.
const LAB_APP_ID = "com.agoragentic.desktop.updater-lab";
const LAB_LABEL = "Agoragentic Desktop (Updater Lab)";

function labPackageConfig(pkg) {
  const build = pkg.build || {};
  const nsis = build.nsis || {};
  return {
    ...pkg,
    build: {
      ...build,
      appId: LAB_APP_ID,
      nsis: {
        ...nsis,
        createDesktopShortcut: false,
        createStartMenuShortcut: false,
        runAfterFinish: false,
        shortcutName: LAB_LABEL,
        uninstallerDisplayName: LAB_LABEL,
      },
    },
  };
}

module.exports = { LAB_APP_ID, LAB_LABEL, labPackageConfig };
