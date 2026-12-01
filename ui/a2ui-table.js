"use strict";

// Small, local adapter for the A2UI table surface used by OpenIntelligentUI.
// It deliberately accepts data only. It never evaluates component properties or
// executes generated markup.
const CATALOG_ID = "copilotkit://open-generative-ui-tables";
const LIMITS = Object.freeze({ title: 300, column: 200, columns: 12, cell: 2000, rows: 200, source: 1000 });

function boundedString(value, limit) {
  return typeof value === "string" && value.length <= limit ? value : null;
}

function readProps(component) {
  if (!component || typeof component !== "object" || component.component !== "Table") return null;
  const title = boundedString(component.title, LIMITS.title);
  const source = boundedString(component.source, LIMITS.source);
  if (title === null || source === null || !Array.isArray(component.columns) ||
      !Array.isArray(component.rows) || component.columns.length < 1 ||
      component.columns.length > LIMITS.columns || component.rows.length > LIMITS.rows) return null;

  const columns = component.columns.map(column => boundedString(column, LIMITS.column));
  if (columns.some(column => column === null)) return null;
  const rows = component.rows.map(row => {
    if (!Array.isArray(row) || row.length !== columns.length || row.length > LIMITS.columns) return null;
    return row.map(cell => boundedString(cell, LIMITS.cell));
  });
  if (rows.some(row => row === null || row.some(cell => cell === null))) return null;
  return { title, columns, rows, source };
}

export function readA2uiTable(operations) {
  if (!Array.isArray(operations) || operations.length < 2 || operations.length > 32) return null;
  const first = operations[0];
  const surface = first?.createSurface;
  if (Object.keys(first || {}).length !== 1 || surface?.catalogId !== CATALOG_ID ||
      typeof surface.surfaceId !== "string" || !surface.surfaceId || surface.surfaceId.length > 200) return null;
  let table = null;
  for (const operation of operations.slice(1)) {
    const update = operation?.updateComponents;
    if (Object.keys(operation || {}).length !== 1 || update?.surfaceId !== surface.surfaceId ||
        !Array.isArray(update.components) || update.components.length !== 1) return null;
    const component = update.components[0];
    if (component?.id !== "root") return null;
    table = readProps(component);
    if (!table) return null;
  }
  return table;
}

