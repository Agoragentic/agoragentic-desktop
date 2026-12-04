"use strict";

const MAX_WIRE_BYTES = 2 * 1024 * 1024;
const MAX_TEXT = 120_000;

function isCompletionStream(response) {
  return /^text\/event-stream(?:\s*;|$)/i.test(response.headers?.get?.("content-type") || "");
}

async function readCompletionStream(response, { signal, onText } = {}) {
  signal?.throwIfAborted();
  if (!response.body?.getReader) throw Error("The model returned no readable stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "", dataLines = [], text = "", usage;
  let totalBytes = 0, ended = false, markedDone = false, finishedChoice = false;
  const cancel = () => { void reader.cancel().catch(() => {}); };

  function consumeEvent() {
    if (!dataLines.length) return;
    const data = dataLines.join("\n");
    dataLines = [];
    if (data === "[DONE]") { markedDone = true; return; }
    let packet;
    try { packet = JSON.parse(data); }
    catch { throw Error("The model returned invalid streaming data."); }
    if (packet?.error) throw Error("The model stopped streaming with an error.");
    if (packet?.usage && typeof packet.usage === "object") usage = packet.usage;
    if (!Array.isArray(packet?.choices)) return;
    const choice = packet.choices.find(item => item?.index === 0) || (packet.choices.length === 1 && packet.choices[0]?.index === undefined ? packet.choices[0] : null);
    if (choice?.finish_reason === "error") throw Error("The model stopped streaming with an error.");
    if (choice?.finish_reason) finishedChoice = true;
    const delta = choice?.delta?.content;
    if (typeof delta !== "string" || !delta) return;
    if (text.length + delta.length > MAX_TEXT) throw Error("The model response is too large.");
    signal?.throwIfAborted();
    text += delta;
    onText?.(delta);
  }

  function consumeLines() {
    let index = buffer.indexOf("\n");
    while (!markedDone && index >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, "");
      buffer = buffer.slice(index + 1);
      if (!line) consumeEvent();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
      index = buffer.indexOf("\n");
    }
  }

  signal?.addEventListener("abort", cancel, { once: true });
  try {
    signal?.throwIfAborted();
    while (!markedDone) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) {
        ended = true;
        buffer += decoder.decode() + "\n\n";
        consumeLines();
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > MAX_WIRE_BYTES) throw Error("The model stream is too large.");
      buffer += decoder.decode(value, { stream: true });
      consumeLines();
    }
    if (!markedDone && !finishedChoice) throw Error("The model disconnected before completing its reply.");
    signal?.throwIfAborted();
    return { choices: [{ message: { content: text } }], ...(usage ? { usage } : {}) };
  } finally {
    signal?.removeEventListener("abort", cancel);
    if (!ended) cancel();
    reader.releaseLock();
  }
}

module.exports = { isCompletionStream, readCompletionStream };
