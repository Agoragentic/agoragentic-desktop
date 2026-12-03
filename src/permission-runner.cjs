"use strict";
// Permission checks must never queue behind the tool turn they are deciding.
// A busy local engine means the existing approval card asks the owner instead.
function createPermissionRunner({getState, localBusy, getLocalRunner, runnerFor}) {
  return async agentId => {
    const state=getState();
    const choice=(agentId && state.personalAgents?.agents?.find(a=>a.id===agentId)?.model) || state.settings;
    if (!choice?.provider || choice.provider === "starter") return null;
    if (choice.provider === "library") {
      if (localBusy()) return null;
      const size=Number(String(choice.model || "").match(/(\d+(?:\.\d+)?)b/i)?.[1] || 0);
      return size >= 8 ? getLocalRunner(null,false,{...choice,resourceFallback:false}) : null;
    }
    if (choice.provider === "server") return getLocalRunner(null,false,{...choice,resourceFallback:false});
    return runnerFor(null,choice);
  };
}
module.exports={createPermissionRunner};
