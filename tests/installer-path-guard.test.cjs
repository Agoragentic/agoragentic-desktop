"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const { test } = require("node:test");
const { spawnSync } = require("node:child_process");
const os = require("node:os");
const compiler = process.env.NSIS_COMPILER;

test("assembled page callback preserves custom update paths and rejects a removed guard", { skip: process.platform !== "win32" || !compiler }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-path-guard-"));
  const nsisRoot = path.dirname(path.dirname(compiler));
  const templateRoot = path.join(root, "node_modules", "app-builder-lib", "templates", "nsis");
  const template = fs.readFileSync(path.join(templateRoot, "assistedInstaller.nsh"), "utf8");
  const normalizer = template.match(/Function instFilesPre[\s\S]*?FunctionEnd/)[0];
  const include = fs.readFileSync(path.join(root, "build", "installer.nsh"), "utf8");
  const cases = [[1,"D:\\fixture-custom"],[1,"D:\\fixture\\Agoragentic Desktop"],[0,"D:\\fixture-parent"],[0,"D:\\fixture\\Agoragentic Desktop"]];
  const expected = [cases[0][1],cases[1][1],cases[2][1]+"\\Agoragentic Desktop",cases[3][1]];
  function execute(label, source) {
    const generatedInclude = path.join(dir,label+".nsh");
    fs.writeFileSync(generatedInclude,source);
    const executable = path.join(dir,label+".exe");
    const nsi = [
      '!include "'+path.join(nsisRoot,"Include","MUI2.nsh")+'"',
      '!include "'+path.join(templateRoot,"include","StrContains.nsh")+'"',
      '!define APP_FILENAME "Agoragentic Desktop"', '!define VERSION "0.19.6"',
      '!define allowToChangeInstallationDirectory', 'Var updateMode',
      "!define isUpdated '$updateMode == 1'", 'Name "Path callback qualification"',
      'OutFile "'+executable+'"', 'RequestExecutionLevel user', 'SilentInstall silent',
      '!include "'+generatedInclude+'"', normalizer,
      '!define MUI_PAGE_CUSTOMFUNCTION_PRE instFilesPre', '!insertmacro customPageAfterChangeDir',
      '!define SELECTED_PRE "${MUI_PAGE_CUSTOMFUNCTION_PRE}"', '!insertmacro MUI_PAGE_INSTFILES',
      'Section', ...cases.flatMap(([mode,target],i)=>[
        'StrCpy $updateMode '+mode, 'StrCpy $INSTDIR "'+target+'"', 'Call ${SELECTED_PRE}',
        'FileOpen $4 "$EXEDIR\\'+label+'-'+i+'.txt" w', 'FileWrite $4 "$INSTDIR"', 'FileClose $4'
      ]), 'SectionEnd'
    ].join("\n");
    const input = path.join(dir,label+".nsi"); fs.writeFileSync(input,nsi);
    const built = spawnSync(compiler,["/V2",input],{encoding:"utf8",windowsHide:true,timeout:60000});
    assert.equal(built.status,0,built.stdout+ built.stderr);
    const ran = spawnSync(executable,["/S"],{windowsHide:true,timeout:30000});
    assert.equal(ran.status,0);
    return cases.map((_,i)=>fs.readFileSync(path.join(dir,label+'-'+i+'.txt'),"utf8"));
  }
  try {
    assert.deepEqual(execute("guarded",include),expected);
    const mutant=include.replace('${IfNot} ${isUpdated}\n        Call instFilesPre\n      ${EndIf}', 'Call instFilesPre').replace('${IfNot} ${isUpdated}\r\n        Call instFilesPre\r\n      ${EndIf}', 'Call instFilesPre');
    assert.notEqual(mutant,include,"mutation must remove the actual guard");
    assert.notDeepEqual(execute("unguarded",mutant),expected,"removed update guard must be caught");
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
