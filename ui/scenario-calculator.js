"use strict";

// A bounded, local “Make a tool” surface for simple room-planning estimates.
// Inputs are data only. This component never evaluates generated code or calls a network.
const LIMITS = Object.freeze({ title: 200, label: 100, units: 40, source: 500, amount: 1_000_000_000 });

function text(value, limit, fallback) {
  if (value === undefined && fallback !== undefined) return fallback;
  return typeof value === "string" && value.trim() && value.length <= limit ? value.trim() : null;
}

function amount(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= LIMITS.amount ? value : null;
}

/**
 * Validate and normalize a scenario calculator specification.
 *
 * Schema: { title, quantityLabel?, unitAmountLabel?, fixedAmountLabel?, totalLabel?,
 * quantity, unitAmount, fixedAmount, units?, source }
 */
export function readScenario(spec) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return null;
  const title = text(spec.title, LIMITS.title);
  const source = text(spec.source, LIMITS.source);
  const quantity = amount(spec.quantity);
  const unitAmount = amount(spec.unitAmount);
  const fixedAmount = amount(spec.fixedAmount);
  if (!title || !source || quantity === null || unitAmount === null || fixedAmount === null) return null;
  const quantityLabel = text(spec.quantityLabel, LIMITS.label, "Quantity");
  const unitAmountLabel = text(spec.unitAmountLabel, LIMITS.label, "Unit amount");
  const fixedAmountLabel = text(spec.fixedAmountLabel, LIMITS.label, "Fixed amount");
  const totalLabel = text(spec.totalLabel, LIMITS.label, "Projected total");
  const units = (spec.units === undefined || spec.units === "") ? "" : text(spec.units, LIMITS.units);
  if (!quantityLabel || !unitAmountLabel || !fixedAmountLabel || !totalLabel || units === null) return null;
  return { title, quantityLabel, unitAmountLabel, fixedAmountLabel, totalLabel, quantity, unitAmount, fixedAmount, units, source };
}

function numberInput(labelText, value, className) {
  const label = document.createElement("label");
  label.className = "scenario-calculator-field";
  const caption = document.createElement("span");
  caption.textContent = labelText;
  const input = document.createElement("input");
  input.className = className;
  input.type = "number";
  input.min = "0";
  input.max = String(LIMITS.amount);
  input.step = "any";
  input.value = String(value);
  input.setAttribute("inputmode", "decimal");
  label.append(caption, input);
  return { label, input };
}

export function appendScenario(host, spec) {
  const scenario = readScenario(spec);
  if (!scenario || !host || typeof host.append !== "function") return null;
  const section = document.createElement("section");
  section.className = "scenario-calculator";
  section.setAttribute("aria-label", scenario.title);
  const heading = document.createElement("h3");
  heading.textContent = scenario.title;
  section.append(heading);
  const fields = document.createElement("div");
  fields.className = "scenario-calculator-fields";
  const quantity = numberInput(scenario.quantityLabel, scenario.quantity, "scenario-quantity");
  const unitAmount = numberInput(scenario.unitAmountLabel, scenario.unitAmount, "scenario-unit-amount");
  const fixedAmount = numberInput(scenario.fixedAmountLabel, scenario.fixedAmount, "scenario-fixed-amount");
  fields.append(quantity.label, unitAmount.label, fixedAmount.label);
  section.append(fields);
  const result = document.createElement("p");
  result.className = "scenario-calculator-result";
  result.setAttribute("role", "status");
  const update = () => {
    const values = [quantity, unitAmount, fixedAmount].map(field => {
      const raw = field.input.value.trim();
      return raw ? amount(Number(raw)) : null;
    });
    if (values.includes(null)) {
      result.textContent = "Enter a valid nonnegative value for each field.";
      return;
    }
    const total = values[0] * values[1] + values[2];
    const formatted = new Intl.NumberFormat(undefined, {maximumSignificantDigits: 14}).format(total);
    result.textContent = `${scenario.totalLabel}: ${formatted}${scenario.units ? ` ${scenario.units}` : ""}`;
  };
  [quantity.input, unitAmount.input, fixedAmount.input].forEach(input => input.addEventListener("input", update));
  update();
  section.append(result);
  const source = document.createElement("small");
  source.className = "scenario-calculator-source";
  source.textContent = `Source · ${scenario.source}`;
  section.append(source);
  host.append(section);
  return { section, inputs: { quantity: quantity.input, unitAmount: unitAmount.input, fixedAmount: fixedAmount.input }, result };
}

export const scenarioCalculatorInternals = Object.freeze({ LIMITS });
