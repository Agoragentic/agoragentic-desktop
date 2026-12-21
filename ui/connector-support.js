// Presentation only. A capability never grants access or authorizes a tool.
export const titles = {
  supported: "Supported",
  approval: "Supported with approval",
  unavailable: "Unavailable",
  setup: "Sign-in only",
  required: "Access required",
  unknown: "Status unknown",
};

export function supportLabel(kind) {
  const label = document.createElement("span");
  label.className = "connector-access connector-access-" + kind;
  label.textContent = titles[kind];
  return label;
}

// Describe the selected route, separately from account connection and read history.
const viewer = new Map([
  ["gmail", ["Search and read mail in the viewer", "Send mail or share with agents"]],
  ["googlecalendar", ["View events by date", "Change events or share with agents"]],
  ["googledrive", ["Find file names and metadata", "Read file contents or share with agents"]],
]);

export const appBlocked = current => current.unverified || current.id === "googlemeet" || current.evidence?.connection === "unavailable";

export function appCapabilities(current, description, hasViewer) {
  const { id, direct, canRead } = current;
  if (current.unverified) return [["unknown", "Use Refresh connections to check again"]];
  if (viewer.has(id)) {
    const [read, write] = viewer.get(id);
    if (direct !== "google" || !hasViewer) return [["unavailable", "Google viewer requires setup"]];
    return [[current.connected ? "supported" : "required", read], ["unavailable", write]];
  }
  if (appBlocked(current))
    return [["unavailable", "Access is disabled in this version"]];
  if (direct === "github") return [
    ["supported", "Read a selected repository"],
    ["approval", "Comment on an issue or pull request with write access"],
  ];
  // The accounts API reports hosted sign-in. A separate integration can
  // coexist and is selected first for page actions. Never infer its grant.
  if (direct === "notion") return [
    ["supported", "Read selected pages"],
    ["unavailable", "Append via hosted sign-in"],
    ["approval", "Append via a separate integration with insert permission"],
  ];
  if (canRead === false) return [["setup", "No data reads or actions"]];
  if (canRead !== true) return [["unavailable", "No verified read capability"]];
  if (id === "notion") return [
    ["supported", "Read selected pages"],
    ["approval", "Append text with insert permission"],
  ];
  return [["supported", description || "Read account data"]];
}

export function toolCapability(server, policy) {
  if (server.status !== "connected") return "unavailable";
  if (policy === "ask") return "approval";
  if (policy === "allow" && !server.freefall) return "supported";
  return "unavailable";
}
