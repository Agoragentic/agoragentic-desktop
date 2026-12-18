// Work and chat share this mapping. Older saved runs have only a reason string.
export function resourceWaitLabel(reason, code) {
  const why = typeof reason === "string" ? reason : "";
  if (code === "foreground-priority" || /foreground work has priority/i.test(why)) return "Waiting for foreground work to finish";
  if (code === "server-busy" || /another background server request/i.test(why)) return "Waiting for a local server slot";
  if (/game mode/i.test(why)) return "Waiting for Game Mode headroom";
  if (/stale|telemetry|sample|fresh .*(?:data|evidence).*(?:unavailable|could not)/i.test(why)) return "Waiting for a fresh resource check";
  if (/gpu|vram|graphics/i.test(why)) return "Waiting for graphics memory";
  if (/engine|busy/i.test(why)) return "Waiting for the local engine";
  return "Waiting for memory";
}
