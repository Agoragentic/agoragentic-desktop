"use strict";

const MARKETPLACE_ORIGIN = "https://agoragentic.com";

function asObject(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${name} must be an object`);
  return value;
}

function jsonFingerprint(value) {
  if (Array.isArray(value)) return `[${value.map(jsonFingerprint).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${jsonFingerprint(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function createMarket({ getToken, fetchImpl = fetch } = {}) {
  if (typeof getToken !== "function")
    throw new TypeError("getToken is required");
  if (typeof fetchImpl !== "function")
    throw new TypeError("fetchImpl must be a function");

  const quotes = new Map();
  const inFlight = new Map();
  const executionState = new Map();

  async function request(
    method,
    path,
    body,
    { auth = true, idempotencyKey, signal, beforeDispatch } = {},
  ) {
    signal?.throwIfAborted();
    const headers = { Accept: "application/json" };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    if (auth) {
      const token = await getToken();
      if (!token)
        throw new Error(
          "Save your Marketplace API key in Settings to request a quote or execute.",
        );
      headers.Authorization = `Bearer ${token}`;
    }
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(path === "/api/execute" ? 180000 : 20000);
    beforeDispatch?.();
    const response = await fetchImpl(`${MARKETPLACE_ORIGIN}${path}`, {
      method,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers,
      redirect: "error",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = await response.text();
    let data = {};
    if (raw) {
      try {
        data = JSON.parse(raw);
      } catch {
        data = { raw };
      }
    }
    if (!response.ok) {
      const detail =
        data.error || data.message || data.detail || `HTTP ${response.status}`;
      const error = new Error(String(detail));
      error.status = response.status;
      error.data = data;
      throw error;
    }
    if (response.status === 202 && data.status == null) data.status = 202;
    return data;
  }

  async function checkMarketOpen(signal) {
    const catalog = await request("GET", "/api/listings?limit=1", undefined, {
      auth: false,
      signal,
    });
    if (!Array.isArray(catalog.capabilities))
      throw new Error("Marketplace availability could not be verified.");
    const state = catalog.availability;
    if (
      state &&
      (state.status === "read_only" ||
        state.custody?.status === "frozen" ||
        state.paid_execution === "temporarily_unavailable")
    ) {
      throw new Error(
        "Marketplace is in read-only mode. Paid execution is currently unavailable.",
      );
    }
  }

  async function dedupe(key, operation) {
    if (inFlight.has(key)) return inFlight.get(key);
    const promise = Promise.resolve()
      .then(operation)
      .finally(() => inFlight.delete(key));
    inFlight.set(key, promise);
    return promise;
  }

  function requireQuote(payload) {
    const input = asObject(payload, "payload");
    const quoteId = String(
      input.quote_id || input.quote?.quote_id || "",
    ).trim();
    if (!quoteId) throw new TypeError("quote_id is required");
    const locked = quotes.get(quoteId);
    if (!locked) throw new Error("quote is not locked in this session");
    if (input.quote && jsonFingerprint(input.quote) !== locked.fingerprint)
      throw new Error("quote lock mismatch");
    if (
      input.input !== undefined &&
      jsonFingerprint(input.input) !== jsonFingerprint(locked.input)
    )
      throw new Error("quote input is immutable");
    return { input, locked };
  }

  return async function market(action, payload = {}, { signal, beforeDispatch } = {}) {
    signal?.throwIfAborted();
    const input = payload == null ? {} : payload;
    switch (action) {
      case "discover":
        return request(
          "GET",
          "/api/listings?limit=24&visibility=registry&curated=false&offset=" +
            Math.max(0, Math.min(100000, Number(input.offset) || 0)),
          undefined,
          { auth: false },
        );
      case "match":
      case "search": {
        const value = asObject(input, "payload");
        const params = new URLSearchParams({
          limit: "24",
          visibility: "search",
          curated: "false",
          offset: String(
            Math.max(0, Math.min(100000, Number(input.offset) || 0)),
          ),
        });
        if (value.task) params.set("search", String(value.task));
        return request("GET", `/api/listings?${params}`, undefined, {
          auth: false,
          signal,
        });
      }
      case "quote": {
        const value = asObject(input, "payload");
        if (!value.capability_id)
          throw new TypeError("capability_id is required");
        const key = `quote:${value.idempotency_key || jsonFingerprint(value)}`;
        return dedupe(key, async () => {
          await checkMarketOpen(signal);
          const result = await request(
            "POST",
            "/api/commerce/quotes",
            {
              capability_id: value.capability_id,
              units: value.units == null ? 1 : value.units,
              input: value.input || {},
            },
            { idempotencyKey: value.idempotency_key, signal },
          );
          const quote = result.quote || result;
          const quoteId = String(quote.quote_id || "").trim();
          if (!quoteId)
            throw new Error("quote response did not include quote_id");
          if (quote.capability?.id !== value.capability_id)
            throw new Error("Quote returned a different capability.");
          if (
            typeof quote.quoted_price_usdc !== "number" &&
            !(
              typeof quote.quoted_price_usdc === "string" &&
              quote.quoted_price_usdc.trim()
            )
          )
            throw new Error("Missing quoted price.");
          const price = Number(quote.quoted_price_usdc);
          if (!Number.isFinite(price) || price < 0)
            throw new Error("quote response had an invalid price");
          if (quote.execution_ready !== true)
            throw new Error("quote is preview-only and cannot be executed");
          quotes.set(quoteId, {
            fingerprint: jsonFingerprint(quote),
            quote,
            input: cloneJson(value.input || {}),
            policy: null,
          });
          return result;
        });
      }
      case "procurement":
      case "procurement_check": {
        const { input: value, locked } = requireQuote(input);
        locked.policy = null;
        const body = {
          capability_id: locked.quote.capability.id,
          quoted_cost_usdc: locked.quote.quoted_price_usdc,
          input: cloneJson(locked.input),
        };
        const result = await request(
          "POST",
          "/api/commerce/procurement/check",
          body,
          { idempotencyKey: value.idempotency_key, signal },
        );
        const decision = result.procurement_check?.decision || result.decision;
        const status = decision?.status;
        if (!decision || !["allowed", "approval_required"].includes(status)) {
          const error = new Error(
            decision?.message ||
              `procurement decision is ${status || "missing"}`,
          );
          error.code = status || "procurement_decision_missing";
          error.data = result;
          throw error;
        }
        locked.policy = status;
        return result;
      }
      case "execute": {
        const { input: value, locked } = requireQuote(input);
        if (!locked.policy)
          throw new Error(
            "Complete the procurement check for this quote first.",
          );
        if (
          locked.quote.expires_at &&
          !(Date.parse(locked.quote.expires_at) > Date.now())
        )
          throw new Error("This quote expired. Request a fresh quote.");
        const quoteId = locked.quote.quote_id;
        const state = executionState.get(quoteId) || {
          attempted: false,
          terminal: false,
          unknown: false,
        };
        if (state.unknown)
          throw Object.assign(Error("execution outcome is unknown; reconcile status before retrying"), { effectStatus: "unknown" });
        if (state.terminal) throw Error("quote execution is already complete");
        const idempotencyKey = `market-execute-${quoteId}`;
        const key = `execute:${quoteId}`;
        return dedupe(key, async () => {
          await checkMarketOpen(signal);
          let dispatched = false;
          try {
            const result = await request(
              "POST",
              "/api/execute",
              {
                quote_id: quoteId,
                idempotency_key: idempotencyKey,
                task:
                  locked.quote.capability.category ||
                  locked.quote.capability.name ||
                  locked.quote.capability.id,
                input: cloneJson(locked.input),
              },
              { idempotencyKey, signal, beforeDispatch: () => {
                beforeDispatch?.();
                executionState.set(quoteId, { ...state, attempted: true, idempotencyKey });
                dispatched = true;
              } },
            );
            const pending =
              result.status === "pending_approval" ||
              result.error === "pending_approval";
            executionState.set(quoteId, {
              ...state,
              attempted: true,
              idempotencyKey,
              terminal: !pending,
            });
            return result;
          } catch (error) {
            if (!dispatched) throw error;
            executionState.set(quoteId, {
              ...state,
              attempted: true,
              idempotencyKey,
              unknown: true,
            });
            throw Object.assign(Error("Execution could not be confirmed. Review the account’s execution history before requesting another quote.", { cause: error }), { effectStatus: "unknown" });
          }
        });
      }
      case "status":
      case "execute_status": {
        const value = asObject(input, "payload");
        if (!value.invocation_id)
          throw new TypeError("invocation_id is required");
        return request(
          "GET",
          `/api/execute/status/${encodeURIComponent(value.invocation_id)}`,
        );
      }
      // Router preview: the providers that would handle a task, with prices. Spends nothing.
      case "match": {
        const value = asObject(input, "payload");
        const task = String(value.task || "").trim().slice(0, 300);
        if (!task) throw new TypeError("task is required");
        const params = new URLSearchParams({ task });
        if (Number.isFinite(Number(value.max_cost)) && value.max_cost !== null && value.max_cost !== undefined) params.set("max_cost", String(Number(value.max_cost)));
        return request("GET", "/api/execute/match?" + params);
      }
      // The account behind the saved key: profile, wallet balance and activity.
      case "account":
        return request("GET", "/api/agents/me");
      case "wallet":
        return request("GET", "/api/wallet");
      case "receipt": {
        const id = String(input.receipt_id || "").trim();
        if (!/^[\w-]{3,120}$/.test(id)) throw new TypeError("receipt_id is required");
        return request("GET", "/api/commerce/receipts/" + encodeURIComponent(id));
      }
      // Free sign-up (the marketplace's quickstart): returns an API key once. No key is needed to call it.
      case "quickstart": {
        const name = String(input.name || "").trim().slice(0, 60);
        if (name.length < 2) throw new TypeError("Name your agent account.");
        const intent = ["buyer", "seller", "both"].includes(input.intent) ? input.intent : "buyer";
        return request("POST", "/api/quickstart", { name, intent }, { auth: false });
      }
      default:
        throw new TypeError(`unsupported market action: ${String(action)}`);
    }
  };
}

module.exports = { createMarket, MARKETPLACE_ORIGIN };
