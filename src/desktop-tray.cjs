"use strict";

function platformName(platform) {
  if (typeof platform === "string") return platform;
  if (platform?.name) return String(platform.name);
  if (platform?.isWindows?.()) return "win32";
  if (platform?.isMac?.()) return "darwin";
  return process.platform;
}

function isWindows(platform) {
  return platformName(platform) === "win32";
}

function statusLabel(status) {
  const parts = [];
  if (Number(status?.active) > 0 || status?.working) parts.push("Working");
  else if (!status?.attention) parts.push("Idle");
  if (status?.attention) parts.push("Needs attention");
  return parts.join(" · ");
}

function statusSignature(status) {
  return JSON.stringify({
    active: Number(status?.active) || 0,
    awake: Boolean(status?.awake),
    attention: Boolean(status?.attention),
    preventSleep: Boolean(status?.preventSleep),
    keepAwake: Boolean(status?.keepAwake),
    backgroundOnClose: Boolean(status?.backgroundOnClose),
    updateReady: Boolean(status?.updateReady),
  });
}

function createDesktopTray({
  Tray,
  Menu,
  nativeImage,
  iconPath,
  platform,
  getStatus = () => ({}),
  actions = {},
  onError = () => {},
} = {}) {
  if (typeof Tray !== "function") throw new TypeError("Tray is required.");
  if (!Menu?.buildFromTemplate) throw new TypeError("Menu.buildFromTemplate is required.");

  const tray = new Tray(nativeImage?.createFromPath ? nativeImage.createFromPath(iconPath) : iconPath);
  let disposed = false;
  let lastSignature = null;
  let currentStatus = {};
  let menu = null;

  const report = (error) => {
    try { onError(error); } catch {}
  };
  const run = (action, input) => {
    if (disposed || typeof action !== "function") return;
    try {
      const result = action(input);
      if (result && typeof result.then === "function") void result.catch(report);
    } catch (error) { report(error); }
  };

  function localStatus(status) {
    const state = statusLabel(status);
    const awake = status?.awake === true || status?.keepAwakeActive === true;
    return "Running locally · " + state + (awake ? " · keeping this computer awake" : "");
  }

  function buildMenu(status) {
    const items = [
      { label: "Running locally · " + statusLabel(status), enabled: false },
      { label: "Open Agoragentic Desktop", click: () => run(actions.open) },
      { label: "Connections…", click: () => run(actions.connections) },
      { type: "separator" },
      {
        label: "Prevent sleep until quit",
        type: "checkbox",
        checked: Boolean(status.preventSleep),
        click: (item) => run(actions.setPreventSleep, Boolean(item.checked)),
      },
      {
        label: "Keep awake while agents work",
        type: "checkbox",
        checked: Boolean(status.keepAwake),
        click: (item) => run(actions.setKeepAwake, Boolean(item.checked)),
      },
      {
        label: "Keep working when window closes",
        type: "checkbox",
        checked: Boolean(status.backgroundOnClose),
        click: (item) => run(actions.backgroundOnClose, Boolean(item.checked)),
      },
      { type: "separator" },
      { label: "Show Logs", click: () => run(actions.logs) },
      { label: "Save Diagnostics…", click: () => run(actions.saveDiagnostics) },
    ];
    if (status.updateReady) {
      items.push({ type: "separator" }, { label: "Restart to Update", click: () => run(actions.restartToUpdate) });
    }
    items.push({ type: "separator" }, { label: "Quit Agoragentic Desktop", click: () => run(actions.quit) });
    menu = Menu.buildFromTemplate(items);
    tray.setContextMenu?.(menu);
  }

  function refresh(next = getStatus()) {
    if (disposed) return currentStatus;
    currentStatus = next && typeof next === "object" ? next : {};
    const signature = statusSignature(currentStatus);
    if (signature !== lastSignature) {
      lastSignature = signature;
      buildMenu(currentStatus);
      tray.setToolTip?.("Agoragentic Desktop · " + localStatus(currentStatus));
    }
    return currentStatus;
  }

  refresh();
  if (isWindows(platform)) {
    tray.on?.("click", () => tray.popUpContextMenu?.());
  }
  // A normal macOS click uses Electron's native menu. Opening the workspace at the
  // same time would steal focus from the menu; Open is also available inside it.
  tray.on?.("double-click", () => run(actions.open));
  tray.on?.("destroy", () => { disposed = true; });

  return {
    tray,
    refresh,
    dispose() {
      if (disposed) return;
      disposed = true;
      tray.destroy?.();
      menu = null;
    },
    get menu() { return menu; },
  };
}

module.exports = { createDesktopTray, statusLabel, statusSignature };
