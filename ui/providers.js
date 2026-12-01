export function mountProviders(
  root,
  { providers, current = {}, onSelect, notify = () => {} },
) {
  root.textContent = "";
  const heading = document.createElement("div");
  heading.className = "page-head";

  const title = document.createElement("h2");
  title.textContent = "Hosted models";
  heading.append(title);
  root.append(heading);
  const panel = document.createElement("section");
  panel.className = "panel stack";
  const note = document.createElement("p");
  note.className = "muted";
  note.textContent =
    "Chats go directly to the selected provider and are billed to your own account. Use the local model option in Settings for on-device chats.";
  panel.append(note);
  const select = document.createElement("select");
  select.className = "field";
  select.setAttribute("aria-label", "Provider");
  const model = document.createElement("input");
  model.className = "field";
  model.placeholder = "Model identifier";
  model.setAttribute("aria-label", "Model");
  const key = document.createElement("input");
  key.className = "field";
  key.type = "password";
  key.autocomplete = "off";
  key.placeholder = "Paste a provider API key";
  key.setAttribute("aria-label", "API key");
  const models = document.createElement("select");
  models.className = "field";
  models.setAttribute("aria-label", "Discovered models");
  const status = document.createElement("div");
  status.className = "status muted";
  status.setAttribute("role", "status");
  const save = document.createElement("button");
  save.className = "btn primary";
  save.type = "button";
  save.textContent = "Save key";
  const discover = document.createElement("button");
  discover.className = "btn";
  discover.type = "button";
  discover.textContent = "Discover models";
  const apply = document.createElement("button");
  apply.className = "btn";
  apply.type = "button";
  apply.textContent = "Use this provider";
  const actions = document.createElement("div");
  actions.className = "row";
  actions.append(save, discover, apply);
  const field = (text, control) => {
    const label = document.createElement("label");
    label.className = "field";
    label.textContent = text;
    label.append(control);
    return label;
  };
  const modelChoices = field("Discovered models", models);
  modelChoices.hidden = true;
  panel.append(
    field("Provider", select),
    field("API key", key),
    field("Model identifier", model),
    modelChoices,
    actions,
    status,
  );
  root.append(panel);

  const providerList = Array.isArray(providers)
    ? providers
    : providers?.list || [];
  const saveKey = providers?.saveKey || providers?.setKey;
  const loadModels = providers?.models;
  for (const provider of providerList) {
    const option = document.createElement("option");
    option.value = provider.id;
    option.textContent = `${provider.label}${provider.hasKey ? " · key saved" : ""}`;
    select.append(option);
  }
  select.value = current.provider || providerList[0]?.id || "";
  model.value = current.model || "";
  function selectedProvider() {
    return select.value;
  }
  function renderModels(values) {
    models.replaceChildren();
    modelChoices.hidden = !values.length;
    if (!model.value && values.length) model.value = values[0];
    for (const id of values) {
      const option = document.createElement("option");
      option.value = id;
      option.textContent = id;
      models.append(option);
    }
    if (values.includes(model.value)) models.value = model.value;
  }
  save.addEventListener("click", async () => {
    try {
      if (typeof saveKey !== "function")
        throw new Error("Provider settings are unavailable.");
      await saveKey(selectedProvider(), key.value);
      const saved = !!key.value;
      key.value = "";
      status.textContent = saved ? "Provider key saved." : "Saved key removed.";
    } catch (error) {
      status.textContent = error.message;
      notify(error.message);
    }
  });
  discover.addEventListener("click", async () => {
    discover.disabled = true;
    status.textContent = "Loading models…";
    try {
      if (typeof loadModels !== "function")
        throw new Error("Provider settings are unavailable.");
      const values = await loadModels(selectedProvider());
      renderModels(values || []);
      status.textContent = `${(values || []).length} model(s) available.`;
    } catch (error) {
      status.textContent = error.message;
      notify(error.message);
    } finally {
      discover.disabled = false;
    }
  });
  select.addEventListener("change", () => {
    key.value = "";
    model.value = "";
    renderModels([]);
    status.textContent = "";
  });
  models.addEventListener("change", () => {
    model.value = models.value;
  });
  apply.addEventListener("click", async () => {
    try {
      await onSelect({
        provider: selectedProvider(),
        model: model.value.trim(),
      });
      status.textContent = "Active provider updated.";
    } catch (error) {
      status.textContent = error.message;
      notify(error.message);
    }
  });
  return { refresh: () => {} };
}
