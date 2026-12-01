"use strict";

// A small, data-only OpenIntelligentUI-style catalog adapter. Generated items
// stay inert until the user checks them. There is no action dispatch here.
export const CHECKLIST_CATALOG = "agoragentic://open-generative-ui-checklists";
const LEGACY_CATALOG = "copilotkit://open-generative-ui-checklists";
const limits = Object.freeze({ title: 240, item: 320, items: 40, source: 1000 });
const text = (value, limit) => typeof value === "string" && value.trim() && value.length <= limit ? value : null;

export function readA2uiChecklist(operations) {
  if (!Array.isArray(operations) || operations.length !== 2) return null;
  const create = operations[0]?.createSurface;
  const update = operations[1]?.updateComponents;
  if (Object.keys(operations[0] || {}).length !== 1 || Object.keys(operations[1] || {}).length !== 1 ||
      ![CHECKLIST_CATALOG, LEGACY_CATALOG].includes(create?.catalogId) || typeof create.surfaceId !== "string" || !create.surfaceId || create.surfaceId.length > 120 ||
      update?.surfaceId !== create.surfaceId || !Array.isArray(update.components) || update.components.length !== 1) return null;
  const component = update.components[0];
  if (component?.id !== "root" || component.component !== "Checklist") return null;
  const title = text(component.title, limits.title), source = text(component.source, limits.source);
  if (!title || !source || !Array.isArray(component.items) || component.items.length < 1 || component.items.length > limits.items) return null;
  const items = component.items.map(item => typeof item === "string" ? text(item, limits.item) : null);
  return items.every(Boolean) ? { title, source, items } : null;
}
