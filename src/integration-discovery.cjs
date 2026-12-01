"use strict";
function searchIntegrations({query="",offset=0}={}) {
  if(typeof query!=="string" || query.length>160 || !Number.isSafeInteger(offset) || offset<0)throw Error("Invalid integration search.");
  const source=require("./upstream-integrations.json");
  const needle=query.trim().toLowerCase();
  const matches=source.entries.filter(row=>[row.id,row.name,row.path].some(s=>String(s||"").toLowerCase().includes(needle)));
  return {version:source.version,commit:source.commit,repository:source.repository,total:matches.length,catalogSize:source.entries.length,offset,
    entries:matches.slice(offset,offset+10).map(row=>({id:row.id,name:row.name,status:row.status,path:row.path,disposition:row.disposition,
      authority:"Discovery only",executable:false})),next:offset+10<matches.length?offset+10:null};
}
module.exports={searchIntegrations};
