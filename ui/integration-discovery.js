export function integrationDiscovery(app) {
  const panel=document.createElement("section");panel.className="panel stack";
  const heading=document.createElement("h2");heading.textContent="Integration directory";
  const label=document.createElement("label");label.className="field";label.textContent="Search registered integrations";
  const search=document.createElement("input");search.type="search";search.maxLength=160;
  const status=document.createElement("p");status.className="muted";status.setAttribute("role","status");
  const list=document.createElement("div"),footer=document.createElement("div");footer.className="row";
  const prev=document.createElement("button"),next=document.createElement("button");
  for(const b of [prev,next]){b.className="btn";b.type="button";}
  prev.textContent="Previous";next.textContent="Next";
  let epoch=0,offset=0;
  async function draw() {
    const turn=++epoch;prev.disabled=next.disabled=true;
    try{
      const result=await app.ecosystem("searchIntegrations",{query:search.value,offset});
      if(turn!==epoch)return;
      list.replaceChildren();status.textContent=result.total+" matches · catalog "+result.version+" · discovery only";
      for(const row of result.entries){
        const line=document.createElement("details"),title=document.createElement("summary"),body=document.createElement("p");
        line.className="note-fold";title.textContent=row.name+" · "+row.status;
        body.className="note-digest";body.textContent=row.path+" · "+row.disposition+" · source "+result.commit.slice(0,12);
        line.append(title,body);list.append(line);
      }
      prev.disabled=offset===0;next.disabled=result.next===null;
    }catch(e){if(turn===epoch){status.textContent=e.message;list.replaceChildren();}}
  }
  prev.onclick=()=>{offset=Math.max(0,offset-10);void draw();};next.onclick=()=>{offset+=10;void draw();};
  search.oninput=()=>{offset=0;void draw();};label.append(search);footer.append(prev,next);
  panel.append(heading,label,status,list,footer);void draw();return panel;
}
