"use strict";

// True Electron dictation smoke. It uses Chromium's deterministic fake audio
// device, Windows' offline SAPI bridge, and a disposable D: profile. No real
// microphone, model, account, or network service is used.
const { _electron: electron } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const output = (() => {
  const reports = path.join(root,"release",require("../package.json").version.split(".").slice(0,2).join(".")+"-verification");
  fs.mkdirSync(reports,{recursive:true});
  return fs.mkdtempSync(path.join(reports,"dictation-"));
})();
const profile = path.join(output, `profile-${Date.now()}-${process.pid}`);
const speech = path.join(output, "fake-speech.wav");
const speechA = path.join(output, "fake-speech-a.wav");
const speechB = path.join(output, "fake-speech-b.wav");
const executable = process.argv[2] ? path.resolve(process.argv[2]) : require("electron");
const appArgs = process.argv[2] ? [] : [root];

function writeFixture() {
  fs.mkdirSync(profile, { recursive: true });
  const now = new Date().toISOString();
  const room = { id: "dictation-room", name: "Dictation smoke", description: "Offline UI fixture", ownerAgentId: null, memberAgentIds: [], conversationIds: ["dictation-conversation"], createdAt: now, updatedAt: now };
  const state = {
    version: 1, setupComplete: true,
    settings: { provider: "server", endpoint: "http://127.0.0.1:9/v1", model: "fixture" },
    autopilot: { enabled: false, everEnabled: false, running: false, paused: true, steps: [], receipts: [], events: [], goal: "", cadenceMs: 1800000 },
    conversations: [{ id: "dictation-conversation", roomId: room.id, title: room.name, updated: now, messages: [{ role: "assistant", content: "Ready for an offline dictation test.", created: now }] }],
    workspace: { agents: [] }, roomLibrary: { rooms: [room], folders: [], pages: [], activity: [] },
    connections: { sources: [], records: [], activity: [] }, accounts: {}, composio: { pending: [], connections: [] },
    roomGoals: [], roomSkills: [], roomSkillRuns: [], tailnetPairings: [],
  };
  fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify(state, null, 2));
}

function createSpeechFixture(target, phrase) {
  fs.mkdirSync(output, { recursive: true });
  // Phrases are fixed test literals; they intentionally contain an SSML break.
  const ssml = phrase;
  const script = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Speech; $s=New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile('" + target.replace(/'/g, "''") + "'); $s.SpeakSsml(\"<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>" + ssml + "</speak>\"); $s.Dispose()";
  cp.execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { stdio: "pipe" });
  const stat = fs.statSync(target);
  assert.ok(stat.size > 20_000, "speech fixture was not generated");
}

async function main() {
  writeFixture();
  createSpeechFixture(speechA, "cobalt<break time='1400ms'/>meadow");
  createSpeechFixture(speechB, "quartz lantern");
  fs.copyFileSync(speechA, speech);
  const app = await electron.launch({
    executablePath: executable,
    args: ["--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${speech}%noloop`, ...appArgs],
    env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, ELECTRON_RUN_AS_NODE: undefined },
    timeout: 45_000,
  });
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(20_000);
    page.on("pageerror", error => errors.push(error.message));
    await page.waitForFunction(() => !!window.workspace);
    await page.getByRole("button", { name: "Dictation smoke", exact: true }).click();
    await page.getByRole("heading", { name: "Dictation smoke", exact: true }).waitFor();
    const box = page.getByRole("textbox").last();
    await box.fill("Left / Right");
    await box.evaluate((node) => { node.focus(); node.setSelectionRange(4, 4); });
    const before = await box.inputValue();
    const messagesBefore = await page.locator(".turn").count();
    // Uses fake devices throughout. A bare web permission request outside
    // a user-started session must fail even for this application's own frame.
    const idlePermission = await page.evaluate(async()=>{
      try {
        const stream=await navigator.mediaDevices.getUserMedia({audio:true});
        stream.getTracks().forEach(track=>track.stop());
        return "granted";
      } catch(error) { return error.name; }
    });
    assert.equal(idlePermission,"NotAllowedError");


    await page.getByRole("button", { name: "Dictate message", exact: true }).click();
    await page.getByRole("button", { name: "Finish dictation", exact: true }).waitFor();
    // Let Chromium's fake source provide both phrases and the 1.4s pause.
    await page.waitForTimeout(6_000);
    await page.getByRole("button", { name: "Finish dictation", exact: true }).click();
    try { await page.getByText("Dictation added to your draft.", { exact: true }).waitFor({ timeout: 30_000 }); }
    catch (error) { console.error("Dictation UI state:\n" + await page.locator("body").innerText()); throw error; }
    const after = await box.inputValue();
    assert.notEqual(after, before, "dictation did not change the draft");
    assert.match(after, /Left/);
    assert.match(after, /cobalt/i);
    assert.match(after, /meadow/i);
    assert.ok(after.toLowerCase().indexOf("cobalt") < after.indexOf("/"), "first record was not inserted at the caret");
    assert.ok(!before.toLowerCase().includes("cobalt") && !before.toLowerCase().includes("meadow"), "fixture keywords were already in the starting draft");
    assert.equal(await page.locator(".turn").count(), messagesBefore, "dictation sent a message unexpectedly");

    await page.screenshot({ path: path.join(output, "dictation-room-draft.png"), fullPage: true });

    // Replace the other side of the selection with a distinct second record.
    fs.copyFileSync(speechB, speech);
    const rightStart = after.lastIndexOf("Right");
    assert.ok(rightStart >= 0, "first record did not preserve the second selection target");
    await box.evaluate((node, start) => { node.focus(); node.setSelectionRange(start, start + 5); }, rightStart);
    await page.getByRole("button", { name: "Dictate message", exact: true }).click();
    await page.getByRole("button", { name: "Finish dictation", exact: true }).waitFor();
    await page.waitForTimeout(3_000);
    await page.getByRole("button", { name: "Finish dictation", exact: true }).click();
    try { await page.getByText("Dictation added to your draft.", { exact: true }).waitFor({ timeout: 30_000 }); }
    catch (error) { console.error("Second dictation UI state:\n" + await page.locator("body").innerText()); throw error; }
    const afterSecond = await box.inputValue();
    assert.match(afterSecond, /quartz/i);
    assert.match(afterSecond, /lantern/i);
    assert.doesNotMatch(afterSecond, /\/ Right\b/i, "second record did not replace the selected text");
    assert.ok(!before.toLowerCase().includes("quartz") && !before.toLowerCase().includes("lantern"), "second fixture keywords were already in the starting draft");

    // Explicit cancel must leave the draft untouched and stop the stream.
    await box.fill("Cancel stays unchanged");
    await page.getByRole("button", { name: "Dictate message", exact: true }).click();
    await page.getByRole("button", { name: "Finish dictation", exact: true }).waitFor();
    await page.getByRole("button", { name: "Discard dictation", exact: true }).click();
    await page.getByText("Dictation discarded.", { exact: true }).waitFor();
    assert.equal(await box.inputValue(), "Cancel stays unchanged");

    // Navigating away while recording exercises the session disposal path.
    await page.getByRole("button", { name: "Dictate message", exact: true }).click();
    await page.getByRole("button", { name: "Finish dictation", exact: true }).waitFor();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("heading", { name: /Settings/i }).waitFor();
    const voiceFiles = fs.existsSync(path.join(profile, "voice")) ? fs.readdirSync(path.join(profile, "voice")) : [];
    assert.deepEqual(voiceFiles, [], "a recording leaked after navigation");

    await page.locator('nav button[data-page="chat"]').click();
    await page.getByRole("button",{name:"Dictation smoke",exact:true}).click();
    assert.equal(await box.inputValue(),"Cancel stays unchanged");
    assert.equal(await page.locator(".turn").count(),messagesBefore);

    await page.setViewportSize({ width: 720, height: 760 });
    await page.screenshot({ path: path.join(output, "dictation-narrow.png"), fullPage: true });
    assert.deepEqual(errors, [], `renderer errors: ${errors.join("; ")}`);
    const report = { ok: true, offline: true, fakeMicrophone: true, permissionFlagOmitted: true, idlePermission, executable, messagesBefore, before, after, afterSecond, cancelPreservedDraft: true, navigationCleanedRecording: true, output };
    fs.writeFileSync(path.join(output, "report.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await app.close();
  }
}

main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
