const text = (tag, value, className) => {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  if (className) node.className = className;
  return node;
};

export async function mountDesktopInference(root, app, onChange = () => {}) {
  root.replaceChildren();
  const panel = text("section", undefined, "desktop-inference panel stack");
  const form = document.createElement("form");
  const provider = document.createElement("select");
  const model = document.createElement("input");
  const endpoint = document.createElement("input");
  const key = document.createElement("input");
  const save = text("button", "Save inference provider", "btn primary");
  const status = text("p", undefined, "status");
  const field = (labelText, input) => {
    const label = document.createElement("label");
    label.className="field";
    label.append(text("span", labelText), input);
    input.setAttribute("aria-label", labelText);
    return label;
  };

  for (const value of ["codex", "claude", "api"]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = value === "api" ? "Custom OpenAI-compatible API" : (value==="codex"?"Codex CLI":"Claude Code");
    provider.append(option);
  }
  model.placeholder = "Model name (for example gpt-4o-mini or claude-sonnet)";
  endpoint.placeholder = "https://api.example.com/v1/chat/completions";
  endpoint.autocomplete = "url";
  key.type = "password";
  key.placeholder = "API key (optional; encrypted locally)";
  form.className="stack";
  const address=field("Completion endpoint",endpoint),credential=field("Endpoint API key",key);
  const sync=()=>{
    const api=provider.value==="api";
    address.hidden=credential.hidden=!api;model.required=api;endpoint.required=api;
    model.placeholder=api?"Model identifier":"Leave blank for your CLI default";
  };
  form.append(field("Chat provider",provider),field("Chat model",model),address,credential,save,status);
  provider.addEventListener("change",sync);
  panel.append(text("h3", "Inference providers"), text("p", "Choose a provider explicitly. Codex and Claude Code use their existing sign-in. Custom APIs use your completion endpoint. Room work continues on the local model.", "muted"), form);
  root.append(panel);

  async function refresh() {
    const snapshot = await app.desktopInference("snapshot");
    provider.value = snapshot.provider;
    model.value = snapshot.model;
    endpoint.value = snapshot.endpoint;sync();
    const codex = (snapshot.detected.codex ? "detected" : "not detected") + (snapshot.authenticated?.codex ? ", signed in" : "");
    const claude = (snapshot.detected.claude ? "detected" : "not detected") + (snapshot.authenticated?.claude ? ", signed in" : "");
    status.textContent = "Codex " + codex + " · Claude " + claude + (snapshot.hasApiKey ? " · API key saved" : "");
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    save.disabled = true;
    try {
      await app.desktopInference("save", { provider: provider.value, model: model.value, endpoint: endpoint.value, apiKey: key.value || undefined });
      key.value = "";
      status.textContent = "Inference provider saved.";
      onChange();
    } catch (error) {
      status.textContent = error?.message || "Could not save inference provider.";
    } finally {
      save.disabled = false;
    }
  });
  await refresh();
  return { refresh };
}
