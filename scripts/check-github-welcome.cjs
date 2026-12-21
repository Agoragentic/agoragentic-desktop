"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

// Use the real welcome card in an isolated unsigned profile. Never start OAuth.
async function checkGithubWelcome(page, out) {
  const card = page.locator(".chat-page .github-welcome .github-flow");
  const button = card.getByRole("button", { name:"Sign in to GitHub", exact:true });
  await button.waitFor({state:"visible"});
  await button.scrollIntoViewIfNeeded();
  const original = await page.evaluate(()=>document.documentElement.getAttribute("data-theme"));
  const results = {};
  try {
    for (const theme of ["light", "dark"]) {
      await page.evaluate(value=>{document.documentElement.dataset.theme=value;},theme);
      const states = {};
      for (const state of ["normal","hover","focus","disabled"]) {
        await page.mouse.move(1,1);
        await button.evaluate(el=>el.blur());
        if (state === "hover") await button.hover();
        if (state === "focus") {
          await page.keyboard.press("Tab");
          await button.focus();
        }
        if (state === "disabled") await button.evaluate(el=>{el.disabled=true;});
        await button.evaluate(async el=>{
          await new Promise(resolve=>requestAnimationFrame(resolve));
          await Promise.allSettled(el.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished));
        });
        const measured = await button.evaluate(el=>{
          const css = getComputedStyle(el);
          const rgb = value => value.match(/[\d.]+/g).map(Number);
          const lum = color => rgb(color).slice(0,3).reduce((v,channel,i)=>{
            const c = channel/255;
            return v + [.2126,.7152,.0722][i]*(c<=.04045 ? c/12.92 : ((c+.055)/1.055)**2.4);
          },0);
          const fg = lum(css.color), bg = lum(css.backgroundColor);
          return {
            contrast: (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05),
            opaque: css.opacity==="1" && rgb(css.backgroundColor).length===3 && rgb(css.color).length===3,
            hover:el.matches(":hover"), focus:el.matches(":focus-visible") && css.outlineStyle!=="none",
            fits:el.scrollWidth<=el.clientWidth && el.scrollHeight<=el.clientHeight,
          };
        });
        const message = theme+" "+state+" "+JSON.stringify(measured);
        assert.ok(measured.opaque && measured.fits && measured.contrast>=4.5,message);
        if (state==="hover") assert.ok(measured.hover,message);
        if (state==="focus") assert.ok(measured.focus,message);
        states[state] = Number(measured.contrast.toFixed(2));
        if (out && state==="normal") await card.screenshot({path:path.join(out,"github-welcome-"+theme+".png")});
      }
      await button.evaluate(el=>{el.disabled=false;});
      results[theme] = states;
    }
  } finally {
    await button.evaluate(el=>{el.disabled=false;});
    await page.evaluate(prev=>{
      if (prev===null) document.documentElement.removeAttribute("data-theme");
      else document.documentElement.dataset.theme=prev;
    },original);
  }
  console.log("GitHub welcome contrast",JSON.stringify(results));
  return results;
}
module.exports = { checkGithubWelcome };
