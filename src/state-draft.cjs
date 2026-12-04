"use strict";

// Copy only changed branches. No draft or returned mutable value escapes.
function stateDraft(base) {
  const nodes = new WeakMap(), proxies = new WeakMap(), revocations = [];
  const object = v => v !== null && typeof v === "object";
  function change(n) {
    if (n.copy) return;
    n.copy = Array.isArray(n.base) ? n.base.slice() : { ...n.base };
    for (const p of n.parents) change(p);
  }
  function wrap(value, parent) {
    if (!object(value) || proxies.has(value)) return value;
    let n = nodes.get(value);
    if (!n) {
      n = { base: value, copy: null, children: new Map(), assigned: new Set(), parents: new Set() };
      nodes.set(value, n);
      const revocable = Proxy.revocable(Array.isArray(value) ? [] : {}, {
        get(_, key) {
          const item = (n.copy || n.base)[key];
          if (!object(item)) return item;
          const proxy = wrap(item, n);
          n.children.set(key, { value: item, proxy }); return proxy;
        },
        set(_, key, item) {
          if (key === "__proto__") throw Error("Invalid state property.");
          const current = n.copy || n.base;
          if (Object.is(current[key], item) && Object.hasOwn(current, key)) return true;
          change(n); n.copy[key] = item; n.assigned.add(key); n.children.delete(key); return true;
        },
        deleteProperty(_, key) {
          if (!Object.hasOwn(n.copy || n.base, key)) return true;
          change(n); delete n.copy[key]; n.assigned.add(key); n.children.delete(key); return true;
        },
        has: (_, key) => key in (n.copy || n.base),
        ownKeys: () => Reflect.ownKeys(n.copy || n.base),
        getOwnPropertyDescriptor(_, key) {
          const d = Object.getOwnPropertyDescriptor(n.copy || n.base, key);
          if (d && object(d.value)) { const proxy = wrap(d.value, n); n.children.set(key, { value: d.value, proxy }); d.value = proxy; }
          return d && { ...d, configurable: !(key === "length" && Array.isArray(value)) };
        },
        defineProperty() { throw Error("State transactions require ordinary assignments."); },
        setPrototypeOf() { throw Error("State prototypes cannot change."); },
      });
      n.proxy = revocable.proxy; revocations.push(revocable.revoke);
      proxies.set(n.proxy, n);
    }
    if (parent) n.parents.add(parent);
    return n.proxy;
  }
  const finished = new WeakMap();
  function finish(n) {
    if (!n.copy) return n.base;
    if (finished.has(n)) return finished.get(n);
    const out = n.copy; finished.set(n, out);
    for (const key of n.assigned) if (Object.hasOwn(out, key)) out[key] = detach(out[key]);
    for (const [key, child] of n.children) if (out[key] === child.value) out[key] = finish(proxies.get(child.proxy));
    return out;
  }
  function detach(value, seen = new WeakMap()) {
    if (!object(value)) return value;
    if (proxies.has(value)) return finish(proxies.get(value));
    if (nodes.get(value)?.copy) return finish(nodes.get(value));
    if (seen.has(value)) return seen.get(value);
    const out = Array.isArray(value) ? [] : {}; seen.set(value, out);
    for (const key of Object.keys(value)) Object.defineProperty(out, key, { value: detach(value[key], seen), enumerable: true, configurable: true, writable: true });
    return out;
  }
  const draft = wrap(base);
  return { draft, finish: () => finish(proxies.get(draft)), result: value => structuredClone(detach(value)), revoke: () => revocations.forEach(revoke => revoke()) };
}
module.exports = { stateDraft };
