function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function normalizeItems(snapshot, skills, roomId) {
  const room = (snapshot?.rooms || []).find((item) => item.id === roomId);
  const memberIds = new Set((room?.memberAgentIds || []).map((id) => String(id)));
  const agents = (snapshot?.agents || [])
    .filter((item) => memberIds.has(String(item.id)))
    .map((item) => ({
      type: "agent",
      id: String(item.id),
      label: String(item.name || "Agent").trim().slice(0, 80),
      description: String(item.goal || "").trim().slice(0, 160),
    }));
  const roomSkills = (Array.isArray(skills) ? skills : [])
    .filter((item) => String(item.roomId) === String(roomId) && item.enabled !== false)
    .map((item) => ({
      type: "skill",
      id: String(item.id),
      label: String(item.name || "Skill").trim().slice(0, 80),
      description: String(item.method?.text || item.objective || "").trim().slice(0, 160),
    }));
  const allItems = [...agents, ...roomSkills].filter((item) => {
    if (!item.id || !item.label) return false;
    return true;
  });
  const groups = new Map();
  for (const item of allItems) {
    const key = item.label.toLowerCase();
    const group = groups.get(key) || [];
    group.push(item);
    groups.set(key, group);
  }
  const usedLabels = new Set();
  for (const group of groups.values()) {
    if (group.length === 1) {
      const item = group[0];
      if (!usedLabels.has(item.label.toLowerCase())) usedLabels.add(item.label.toLowerCase());
      else {
        item.displayLabel = `${item.label} · ${item.type}`;
        usedLabels.add(item.displayLabel.toLowerCase());
      }
      continue;
    }
    const typeCounts = new Map();
    const typeSeen = new Map();
    for (const item of group) {
      typeCounts.set(item.type, (typeCounts.get(item.type) || 0) + 1);
    }
    for (const item of group) {
      const seen = (typeSeen.get(item.type) || 0) + 1;
      typeSeen.set(item.type, seen);
      const suffix = typeCounts.get(item.type) > 1 ? ` ${seen}` : "";
      let displayLabel = `${item.label} · ${item.type}${suffix}`;
      let serial = 2;
      while (usedLabels.has(displayLabel.toLowerCase())) {
        displayLabel = `${item.label} · ${item.type} ${serial}`;
        serial += 1;
      }
      item.displayLabel = displayLabel;
      usedLabels.add(displayLabel.toLowerCase());
    }
  }
  return allItems;
}

function tokenAt(text, caret) {
  const match = /(?:^|[\s(])@([^\s@]*)$/u.exec(text.slice(0, caret));
  if (!match) return null;
  return {
    query: match[1].toLowerCase(),
    start: caret - match[1].length - 1,
    end: caret,
  };
}

function filterMentionItems(items, query) {
  const needle = String(query || "").toLowerCase();
  return items
    .filter((item) => (item.displayLabel || item.label).toLowerCase().startsWith(needle))
    .slice(0, 8);
}

function selectedMentionIds(items, text) {
  const chosen = new Map();
  const entries = items
    .map((item) => ({ item, label: item.displayLabel || item.label }))
    .sort((left, right) => right.label.length - left.label.length);
  const isStart = (index) => index === 0 || /[\s(]/u.test(text[index - 1]);
  const isEnd = (index) => index >= text.length || /[\s.,!?]/u.test(text[index]);
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== "@" || !isStart(index)) continue;
    const remainder = text.slice(index + 1).toLowerCase();
    const match = entries.find(({ label }) => {
      const end = index + 1 + label.length;
      return remainder.startsWith(label.toLowerCase()) && isEnd(end);
    });
    if (match) {
      chosen.set(match.item.type + ":" + match.item.id, match.item);
      index += match.label.length;
    }
  }
  return chosen;
}

export function mountRoomMentions({ box, toolbar, app, conversationId, roomId }) {
  const host = make("div", "room-mention-host");
  const list = make("div", "room-mention-list");
  list.id = "room-mention-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Room mentions");
  list.hidden = true;
  host.append(list);
  toolbar.before(host);
  box.setAttribute("aria-controls", list.id);
  const mentionButton = make("button", "room-mention-trigger", "@");
  mentionButton.type = "button";
  mentionButton.setAttribute("aria-label", "Mention an agent or skill");
  mentionButton.title = "Mention an agent or skill";
  const modelPicker = toolbar.querySelector(".model-picker");
  if (modelPicker) toolbar.insertBefore(mentionButton, modelPicker);
  else toolbar.append(mentionButton);

  let items = [];
  let matches = [];
  let active = 0;
  let range = null;
  let disposed = false;
  const chosen = new Map();

  function close() {
    list.hidden = true;
    range = null;
    matches = [];
    active = 0;
    box.removeAttribute("aria-activedescendant");
  }

  function sync() {
    const current = selectedMentionIds(items, box.value);
    for (const key of chosen.keys()) {
      if (!current.has(key)) chosen.delete(key);
    }
    for (const [key, item] of current) chosen.set(key, item);
  }

  function choose(index) {
    const item = matches[index];
    if (!item || !range) return;
    const label = item.displayLabel || item.label;
    box.setRangeText(`@${label} `, range.start, range.end, "end");
    chosen.set(`${item.type}:${item.id}`, item);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    close();
    box.focus();
  }

  function render() {
    list.replaceChildren(
      ...matches.map((item, index) => {
        const label = item.displayLabel || item.label;
        const row = make("button", "room-mention-option", `@${label}`);
        row.type = "button";
        row.id = `room-mention-option-${index}`;
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(index === active));
        row.append(
          make("small", "", item.type === "skill" ? "Skill" : "Agent"),
          make("span", "", item.description),
        );
        row.addEventListener("mousedown", (event) => {
          event.preventDefault();
          choose(index);
        });
        return row;
      }),
    );
    list.hidden = matches.length === 0;
    if (!list.hidden) {
      box.setAttribute("aria-activedescendant", `room-mention-option-${active}`);
    } else {
      box.removeAttribute("aria-activedescendant");
    }
  }

  function refresh() {
    if (disposed) return;
    sync();
    const next = tokenAt(box.value, box.selectionStart ?? box.value.length);
    if (!next) {
      close();
      return;
    }
    range = next;
    matches = filterMentionItems(items, next.query);
    active = Math.min(active, Math.max(0, matches.length - 1));
    render();
  }

  function openPicker() {
    const caret = box.selectionStart ?? box.value.length;
    box.focus();
    box.setRangeText("@", caret, caret, "end");
    box.dispatchEvent(new Event("input", { bubbles: true }));
    refresh();
  }

  function onKeyDown(event) {
    if (list.hidden) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      active = (active + direction + matches.length) % matches.length;
      render();
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      choose(active);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  }

  const onInput = refresh;
  const onCursor = refresh;
  box.addEventListener("input", onInput);
  box.addEventListener("keyup", onCursor);
  box.addEventListener("click", onCursor);
  box.addEventListener("keydown", onKeyDown, true);
  mentionButton.addEventListener("click", openPicker);

  const ready = Promise.all([
    app.roomLibrary("snapshot", { roomId }),
    app.roomSkills("snapshot", { conversationId }),
  ])
    .then(([snapshot, skills]) => {
      if (disposed) return true;
      items = normalizeItems(snapshot, skills, roomId);
      sync();
      refresh();
      return true;
    })
    .catch(() => {
      if (!disposed) {
        items = [];
        close();
      }
      return false;
    });

  return {
    ready,
    get mentions() {
      sync();
      return {
        agents: [...chosen.values()]
          .filter((item) => item.type === "agent")
          .map((item) => item.id),
        skills: [...chosen.values()]
          .filter((item) => item.type === "skill")
          .map((item) => item.id),
      };
    },
    dispose() {
      disposed = true;
      close();
      box.removeEventListener("input", onInput);
      box.removeEventListener("keyup", onCursor);
      box.removeEventListener("click", onCursor);
      box.removeEventListener("keydown", onKeyDown, true);
      mentionButton.removeEventListener("click", openPicker);
      host.remove();
    },
  };
}

export { filterMentionItems, normalizeItems, selectedMentionIds, tokenAt };
