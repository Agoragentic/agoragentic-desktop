"use strict";
// Desktop checks generated skill summaries for a recurring eight-word phrase.
// The compatibility check exercises the upstream Loopers grader on the same samples.
function repeatsPassage(value) {
  const words=value.match(/[^\p{White_Space}\u001c-\u001f]+/gu)||[];
  if(words.length<40)return false;
  const windows=Array.from({length:words.length-7},(_,i)=>words.slice(i,i+8).join(" ")).sort();
  return windows.some((phrase,i)=>i>=4 && phrase===windows[i-4]);
}
async function reviewSynthesis(generate){
  for(let attempt=1;attempt<=2;attempt++){
    const text=await generate(attempt===2);
    if(typeof text!=="string" || !text.trim())throw Error("The lead agent returned an empty synthesis.");
    if(!repeatsPassage(text))return {text,attempts:attempt,check:"Repeated passages",outcome:attempt===1?"Passed":"Passed after a second draft"};
  }
  throw Error("Both drafts repeated the same passage. The skill run stopped before preparing a follow-up.");
}
module.exports={repeatsPassage,reviewSynthesis};
