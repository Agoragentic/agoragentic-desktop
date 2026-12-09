"use strict";
const LOOKUPS=["knowledge.search","knowledge.latest_brief","workspace.snapshot","connections.snapshot"];
// Local inference can select among read-only local lookups. Operations with external effects have explicit routes.
async function routeWorkspaceRequest(text,tools,runner,signal=AbortSignal.timeout(150000),context={}){
  const direct=await tools.route(text,{signal,context});
  if(direct)return direct;
  const request=String(text).trim();
  const brief=request.match(/^(?:please\s+)?(?:prepare|create|run|write|generate)\s+(?:(?:a|an|my|the)\s+)?(?:workspace |agent |project )?brief\b[\s:,-]*(.*)$/i);
  if(brief){const result=await tools.execute("agent.run_brief",{goal:brief[1]||request},context);return {name:"agent.run_brief",result,sources:result.note?["note:"+result.note]:[]};}
  if(!/\b(projects?|tasks?|handoffs?|knowledge|notes?|workspace|schedule|connections?|briefs?|my work|open loops?|receipts?)\b/i.test(request))return null;
  const model=await runner();
  const allowed=LOOKUPS.map(name=>({name,description:tools.catalog().find(t=>t.name===name)?.description}));
  let selection;
  try{
    const raw=await model.complete([{role:"system",content:"Choose one local lookup if the question needs the user's private workspace, else none. Return JSON with name and optional search query. Options: "+JSON.stringify(allowed)},{role:"user",content:request.slice(0,1500)}],signal);
    selection=JSON.parse(String(raw).trim().replace(/^\x60{3}(?:json)?\s*/i,"").replace(/\s*\x60{3}$/,""));
  }catch{return null;}
  if(!LOOKUPS.includes(selection?.name))return null;
  const result=await tools.execute(selection.name,{query:String(selection.query||"").slice(0,150),signal},context);
  return {name:selection.name,result,sources:result.items?.map(x=>x.ref||x.id).filter(Boolean).slice(0,8)||[selection.name]};
}
module.exports={routeWorkspaceRequest};
