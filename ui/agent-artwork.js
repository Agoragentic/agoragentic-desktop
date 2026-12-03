import { avatarElement } from "./avatar-gen.js";

// The same original animal paintings and motion used by agent identities.
// Decorative examples never imply that a task or an uncreated agent is running.
const examples = [
  { name: "Snow leopard portrait", avatarSeed: 7 },
  { name: "Scarlet macaw portrait", avatarSeed: 24 },
  { name: "Pangolin portrait", avatarSeed: 3 },
];
export function agentArtwork(agents = []) {
  const gallery = document.createElement("div");
  gallery.className = "agent-artwork";
  gallery.setAttribute("role", "group");
  gallery.setAttribute("aria-label", "Animated agent portraits");
  const selected = agents.filter(a => a?.avatarSeed).slice(0, 3);
  const portraits = selected.length ? selected : examples;
  gallery.dataset.count = String(portraits.length);
  for (const agent of portraits) {
    const frame = document.createElement("div");
    frame.className = "agent-artwork-portrait agent-avatar";
    // No synthetic 'working' animation. The existing animation controller adds
    // natural blinks and hover motion and honors both motion preferences.
    frame.append(avatarElement(agent.avatarSeed, agent.name || "Agent portrait"));
    gallery.append(frame);
  }
  return gallery;
}
