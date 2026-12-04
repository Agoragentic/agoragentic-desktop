// Transient text belongs only to the live foreground request; it is never a receipt.
export function createReplyStream() {
  const requests = new Map();
  return {
    begin(id) { requests.set(id, { turnId:null, revision:0, text:"" }); },
    end(id) { requests.delete(id); },
    text(id) { return requests.get(id)?.text || ""; },
    accept(event) {
      const row = requests.get(event.conversationId);
      if (!row || (row.turnId && row.turnId !== event.turnId) || event.revision !== row.revision + 1 || typeof event.textDelta !== "string") return false;
      if (row.text.length + event.textDelta.length > 1024 * 1024) return false;
      row.turnId=event.turnId; row.revision=event.revision; row.text+=event.textDelta; return true;
    },
  };
}
