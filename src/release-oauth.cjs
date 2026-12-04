"use strict";
function applyPublisherOAuth(pkg,env){
 const id=String(env.DESKTOP_GOOGLE_CLIENT_ID||"").trim(),secret=String(env.DESKTOP_GOOGLE_CLIENT_SECRET||"").trim();
 if(!id&&!secret)return false;
 if(!/^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(id)||!secret||secret.length>1024||/[\r\n]/.test(secret))throw Error("Supply a valid Google Desktop OAuth client ID and client secret together.");
 pkg.agoragentic??={};pkg.agoragentic.oauth??={};Object.assign(pkg.agoragentic.oauth,{googleClientId:id,googleClientSecret:secret});return true;
}
module.exports={applyPublisherOAuth};
