"use strict";
function checkWorkspaceRequest(event,webContents,entry,action,body) {
  if (!webContents || !event?.senderFrame || event.sender!==webContents ||
      event.senderFrame!==webContents.mainFrame || event.senderFrame.url!==entry)
    throw Error("Unexpected workspace frame.");
  if (typeof action!=="string" || !action.length || action.length>80 || !body ||
      typeof body!=="object" || Array.isArray(body) ||
      (Object.getPrototypeOf(body)!==Object.prototype && Object.getPrototypeOf(body)!==null))
    throw Error("Invalid workspace request.");
}
module.exports={checkWorkspaceRequest};
