// Local templates only. Clicking one edits the composer and never contacts an account.
export function starterChoices({ chat, attached, hosted }) {
  const choices = [];
  const add = (icon,label,prompt,source = false) => choices.push({icon,label,prompt,source});
  if (attached && !hosted) {
    add("checklist","Checklist from source","Turn the attached source into a checklist. Mark missing information and cite the relevant sections.");
    add("compare","Find open questions","Which questions does this source leave open? Quote the evidence for each.");
  } else if (chat?.githubRepo) {
    add("code","Find blockers","What’s blocked?");
    add("autopilot","Watch this repo","Watch this");
  } else if (chat?.roomId) {
    if (chat.starters?.savedSkill) add("work","Review last run","Review the last completed room result. List what changed, any gaps and the evidence. Do not run it again.");
    add("agents","Plan together","/plan Review our next release. Assign evidence gathering and a final check to separate room members.");
    add("checklist","Compare findings","Compare the members’ findings, cite their evidence and flag disagreements.");
  } else if (!hosted && !chat?.agentInbox) {
    if (chat?.starters?.calendar) add("knowledge","Prepare meeting brief","Prepare a one-page meeting brief from this selected source. Include the agenda, open decisions and source references.",true);
    if (chat?.starters?.mail) add("chat","Draft a reply","Draft a short reply to this selected message for my review. Leave it here without sending.",true);
    if (chat?.starters?.sources) add("source","Checklist from source","Turn this selected source into a checklist and point out missing information.",true);
  }
  add("checklist","Make a checklist","Build a checklist for reviewing a desktop release before sharing it with my team.");
  add("compare","Compare options","Compare local and hosted inference in a table. Include privacy, offline availability, and hardware requirements.");
  add("estimate","Estimate effort","Create an interactive estimate for 4 reviews at 15 minutes each, with 10 minutes of setup.");
  return choices.slice(0,3);
}
