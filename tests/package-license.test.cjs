"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {finished} = require("node:stream/promises");
const asar = require("@electron/asar");
const {verifyPackage, runtimeFiles} = require("../scripts/verify-package.cjs");
const {generate} = require("../scripts/generate-component-manifest.cjs");

for (const mac of [false, true]) {
  test(`project license survives packaging and tampering is rejected (${mac ? "macOS" : "Windows"})`, async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agora-license-"));
    t.after(() => fs.rmSync(root, {recursive:true, force:true}));
    const source = path.join(root, "source"), input = path.join(root, "input"), app = path.join(root, "app");
    const resources = path.join(app, mac ? "Resources" : "resources");
    const write = (base, file, value) => {
      const dest = path.join(base,file);
      fs.mkdirSync(path.dirname(dest), {recursive:true});
      fs.writeFileSync(dest, value);
    };
    for (const dir of ["src","ui"]) fs.mkdirSync(path.join(source,dir), {recursive:true});
    fs.mkdirSync(resources, {recursive:true});
    if (mac) {
      write(app,"Info.plist","fixture");
      fs.mkdirSync(path.join(app,"MacOS"));
    }
    for (const name of ["LICENSE","NOTICE"]) {
      const value = fs.readFileSync(path.join(__dirname,"..",name));
      write(source,name,value);
      write(input,name,value);
    }
    for (const base of [source,input]) write(base,"package.json",JSON.stringify({name:"fixture",version:"0.0.0",dependencies:{"@fixture/example":"1.0.0","@base-org/account":"2.6.0"}}));
    write(source,"package-lock.json",JSON.stringify({name:"fixture",version:"0.0.0",lockfileVersion:3,packages:{"":{name:"fixture",version:"0.0.0"},"node_modules/@fixture/example":{version:"1.0.0",license:"MIT",integrity:"synthetic"},"node_modules/@base-org/account":{version:"2.6.0",license:"Apache-2.0",integrity:"synthetic"}}}));
    write(source,"THIRD-PARTY-NOTICES.txt","fixture notices");
    for(const folder of ["official-memory","risk-fork"])fs.mkdirSync(path.join(source,"src",folder),{recursive:true});
    for(const base of [source,input]){
      write(base,"src/upstream-integrations.json",JSON.stringify({repository:"fixture",commit:"fixture",version:"0.0.0",entries:[]}));
      write(base,"node_modules/@fixture/example/package.json",JSON.stringify({name:"@fixture/example",version:"1.0.0"}));
      write(base,"node_modules/@base-org/account/package.json",JSON.stringify({name:"@base-org/account",version:"2.6.0"}));
      write(base,"node_modules/@base-org/account/dist/base-account.min.js","/* inert synthetic SDK */");
      write(base,"node_modules/@base-org/account/LICENSE","synthetic SDK license");
    }
    const manifest=generate(source);
    for(const base of [source,input])write(base,"src/component-manifest.json",manifest);
    for (const [dir,name] of runtimeFiles(mac)) {
      write(source,`vendor/${dir}/${name}`,"inert fixture");
      write(resources,`${dir}/${name}`,"inert fixture");
    }
    const outside = mac ? resources : app;
    write(source,"licenses/OpenIntelligentUI-LICENSE.txt","fixture notice");
    write(outside,"licenses/OpenIntelligentUI-LICENSE.txt","fixture notice");
    for (const name of ["inter-OFL.txt","jetbrainsmono-OFL.txt","spacegrotesk-OFL.txt"]) {
      write(source,`ui/${name}`,"fixture font notice");
      write(outside,`licenses/fonts/${name}`,"fixture font notice");
    }
    const archive = path.join(resources,"app.asar");
    const pack = async () => {
      asar.uncache(archive);
      // @electron/asar returns its writable stream after calling end(); await
      // the actual close/finish rather than racing the first verifier read.
      const output = await asar.createPackage(input,archive);
      await finished(output);
      asar.uncache(archive);
    };
    await pack();
    assert.equal(verifyPackage(app,source).platform,mac ? "darwin" : "win32");
    for (const relative of ["node_modules/@base-org/account/dist/base-account.min.js","node_modules/@base-org/account/LICENSE"]) {
      const original = fs.readFileSync(path.join(input,relative));
      fs.unlinkSync(path.join(input,relative)); await pack();
      assert.throws(() => verifyPackage(app,source), undefined, "missing Coinbase asset must fail");
      write(input,relative,"changed asset with valid ASAR integrity"); await pack();
      assert.throws(() => verifyPackage(app,source), /Coinbase browser asset differs/, "SDK mismatch must fail independently of ASAR integrity");
      write(input,relative,original);
    }
    for (const name of ["LICENSE","NOTICE"]) {
      const original = fs.readFileSync(path.join(input,name));
      fs.unlinkSync(path.join(input,name));
      await pack();
      assert.throws(() => verifyPackage(app,source), undefined, `missing ${name} rejected`);
      write(input,name,"wrong license but valid ASAR integrity");
      await pack();
      assert.throws(() => verifyPackage(app,source), /Source differs from archive|Project license differs/, `changed ${name} rejected`);
      write(input,name,original);
    }
    await pack();
    assert.equal(verifyPackage(app,source).version,"0.0.0");
    write(input,"node_modules/@fixture/example/package.json",JSON.stringify({name:"@fixture/example",version:"2.0.0"}));
    await pack();
    assert.throws(()=>verifyPackage(app,source),/Packaged dependency differs/,"valid ASAR with incompatible runtime package must fail");
    write(input,"node_modules/@fixture/example/package.json",JSON.stringify({name:"@fixture/example",version:"1.0.0",dependencies:{"zod-to-json-schema":"1.0.0"},optionalDependencies:{"other-platform-native":"1.0.0"}}));
    await pack();
    assert.throws(()=>verifyPackage(app,source),/Missing packaged dependency zod-to-json-schema/,"a valid ASAR with a missing transitive dependency must fail before launch");
    write(input,"node_modules/zod-to-json-schema/package.json",JSON.stringify({name:"zod-to-json-schema",version:"1.0.0",peerDependencies:{zod:"1.0.0"}}));
    await pack();
    assert.throws(()=>verifyPackage(app,source),/Missing packaged dependency zod required/,"a required peer must resolve within the archive");
    write(input,"node_modules/zod-to-json-schema/node_modules/zod/package.json",JSON.stringify({name:"zod",version:"1.0.0",dependencies:{"@fixture/example":"1.0.0"},peerDependencies:{"optional-peer":"1.0.0"},peerDependenciesMeta:{"optional-peer":{optional:true}}}));
    await pack();
    assert.equal(verifyPackage(app,source).dependencyPackages,4,"nested, hoisted and cyclic resolution works; missing optional dependencies are permitted");
    write(input,"package.json",JSON.stringify({name:"fixture",version:"0.0.0"}));
    await pack();
    assert.throws(()=>verifyPackage(app,source),/dependency declarations differ/,"pruned root metadata cannot bypass the dependency walk");
  });
}
