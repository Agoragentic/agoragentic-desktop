import {avatarElement} from "./avatar-gen.js";
const colors=["#e7815d","#6cc3ff","#b89aff","#69d1ac","#ffd166","#e997b2","#8fe3cf","#c7d2fe"];
export function agentAvatar({name,portrait=0,avatarSerial=1,avatarSeed,working=false,talking=false}) {
  if (Number.isSafeInteger(avatarSeed) && avatarSeed > 0) {
    const wrap=document.createElement("span");wrap.className="agent-avatar is-generated";wrap.title=name||"Agent";wrap.setAttribute("aria-label",wrap.title);
    const art=avatarElement(avatarSeed,wrap.title,{working,talking});art.setAttribute("aria-hidden","true");wrap.append(art);return wrap;
  }
  const serial=Number.isSafeInteger(avatarSerial)&&avatarSerial>0?avatarSerial:1;
  const wrap=document.createElement("span");wrap.className="agent-avatar";wrap.title=name||"Agent";wrap.setAttribute("aria-label",wrap.title);
  const tile=document.createElement("span");tile.className="agent-portrait portrait-"+(Number.isInteger(portrait)&&portrait>=0&&portrait<=5?portrait:0);
  const glint=document.createElement("span");glint.className="portrait-glint";tile.append(glint);tile.setAttribute("aria-hidden","true");
  const crest=document.createElement("canvas");crest.className="agent-crest";crest.width=32;crest.height=32;crest.setAttribute("aria-hidden","true");
  const ctx=crest.getContext("2d");
  if(ctx){
    ctx.fillStyle=colors[(serial-1)%colors.length];ctx.fillRect(0,0,32,32);ctx.fillStyle="#142234";
    // An invertible bit pattern keeps each crest distinct across the full serial range.
    const mask=(BigInt(serial)*0x16e3c57bd12f71n)&((1n<<53n)-1n);
    for(let i=0;i<53;i++) if((mask>>BigInt(i))&1n)ctx.fillRect(2+i%8*3.5,3+Math.floor(i/8)*3.6,3.4,3.5);
  }
  wrap.append(tile,crest);return wrap;
}
