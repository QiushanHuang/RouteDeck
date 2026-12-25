const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const consoleDir=path.join(__dirname,"../macos/Console");
const layer=vm.createContext({TextEncoder});
for(const filename of ["plan.js","workspace.js"]){
  vm.runInContext(readFileSync(path.join(consoleDir,filename),"utf8"),layer,{filename});
}
const NetworkWorkspace=vm.runInContext("NetworkWorkspace",layer);
const {buildPlan,gatewayFingerprint}=require("../macos/Console/plan");
const clone=structuredClone;
const ips=["192.0.2.4","192.0.2.6","192.0.2.8"];
function mock(){
  const mac={installed:true,writable:true,revision:"m1",rules:[{kind:"suffix",enabled:true,value:"work.example",route:"direct"}]};
  const devices=ips.map((ip,i)=>({ip,mac:"02:00:00:00:00:0"+i,recent:true}));
  const home={
    online:true,mode:"rule",tun:true,nodes:["A","B"],
    devices:{devices,deviceSites:true,lanCIDR:"192.0.2.0/24",supported:true,gateway:"192.0.2.1",mode:"rule",policy:{enabled:false},revision:"1"},
    rules:{mode:"rule",plan:{},revision:"1",rules:["MATCH,DIRECT"],targets:["DIRECT","REJECT","VPN"]}
  };
  const f={mac,home,shell:{gateway:"ready",local:"ready"},db:{},calls:[],macFail:false};
  f.assign=(i,target)=>{
    const a=clone(f.home.rules.plan.assignments||[]).filter(d=>d.ip!==ips[i]);
    if(target)a.push({...devices[i],target,sites:[]});
    f.install({assignments:a,domains:home.rules.plan.domains||[]});
  };
  f.install=data=>{
    const rows=Object.fromEntries(data.assignments.map(a=>[a.ip,a]));
    const p=buildPlan(home,mac,{rows,groups:{},mode:"snapshot",domains:data.domains,gatewayFingerprint:gatewayFingerprint(home)});
    home.rules.plan={prefix:p.prefix,domains:p.domains,assignments:p.assignments};
    home.rules.revision=home.devices.revision=String(+home.rules.revision+1);
  };
  f.call=async(op,payload)=>{
    f.calls.push(op);
    if(op==="mac"){if(f.macFail)throw Error("mac offline");return clone(mac)}
    if(op==="shellState")return clone(f.shell);
    if(op==="read")return clone(f.db);
    if(op==="save"){
      if(f.diskError||f.finalDiskError&&!payload.pending)throw Error("disk failure");
      f.db=clone(payload);return true;
    }
    if(op==="snapshot"){if(f.offline)throw Error("off");return clone(home)}
    if(op==="validate"){
      const old=clone(home.rules);
      f.install(payload.plan);const prefix=home.rules.plan.prefix;
      home.rules=old;home.devices.revision=old.revision;
      return {revision:payload.revision,prefix:f.badValidation?[]:prefix};
    }
    if(op==="apply"){
      assert.ok(f.db.pending,"receipt must precede the external write");
      if(f.denied)throw Object.assign(Error("rejected"),{status:422});
      if(!f.drop)f.install(payload.plan);
      if(f.interrupt)f.offline=true;
      if(f.lost||f.drop)throw Error("connection lost");
      return {revision:home.rules.revision};
    }
    if(op==="legacyCheck")return {valid:true,revision:payload.revision};
    if(op==="legacySave"){home.rules.rules=clone(payload.rules);return {}}
    throw Error(op);
  };
  f.model=new NetworkWorkspace(f.call);
  return f;
}
const assign=(w,i,target="VPN")=>w.edit(d=>{d.rows[ips[i]].registered=true;d.rows[ips[i]].target=target});
test("cold launch and offline work never call the gateway",async()=>{
  const f=mock();f.shell.gateway="idle";
  const w=f.model;await w.update();
  w.edit(d=>d.groups.TV="DIRECT");await w.save();
  assert.deepEqual(f.calls,["read","shellState","mac","save"]);
  assert.equal(w.home,null);assert.equal(w.dirty,false);
});
test("change only one device with Mac offline retains other assignments and public domains",async()=>{
  const f=mock(),w=f.model;
  f.install({assignments:[{...f.home.devices.devices[1],target:"B",sites:[]}],domains:["DOMAIN,home.example,VPN"]});
  f.macFail=true;await w.update();
  assign(w,0);const preview=await w.validate();assert.equal(preview.plan.diff.devices.length,1);
  await w.submit(preview);
  assert.equal(f.home.rules.plan.assignments.length,2);assert.equal(f.home.rules.plan.domains[0],"DOMAIN,home.example,VPN");
  assert.equal(w.db.history.length,2);assert.equal(w.dirty,false);assert.ok(!w.pending);
});
test("refresh after external change blocks old draft and preserves it for undo",async()=>{
  const f=mock(),w=f.model;await w.update();assign(w,0);await w.save();
  f.assign(2,"A");await w.update();
  assert.equal(w.stale,true);
  await assert.rejects(w.validate(),/网关方案/);
  w.loadLive();assert.equal(w.draft.rows[ips[2]].target,"A");assert.equal(w.stale,false);
  w.undo();assert.equal(w.stale,true);assert.equal(w.draft.rows[ips[0]].target,"VPN");
  assert.ok(!f.calls.includes("apply"));
});
test("external change after validation blocks submit even if command was already confirmed",async()=>{
  const f=mock(),w=f.model;await w.update();assign(w,0);
  const plan=await w.validate();f.assign(2,"B");
  await assert.rejects(w.submit(plan),/已更新/);assert.ok(!f.calls.includes("apply"));
});
test("identity changes during review block the same IP",async()=>{
  const f=mock(),w=f.model;await w.update();assign(w,0);
  const plan=await w.validate();f.home.devices.devices[0].mac="aa:aa:aa:aa:aa:aa";
  await assert.rejects(w.submit(plan),/MAC/);assert.ok(!f.calls.includes("apply"));
});
test("validate disagreement and failed local writes never mutate the gateway",async()=>{
  const f=mock(),w=f.model;await w.update();assign(w,0);
  f.badValidation=true;await assert.rejects(w.validate(),/不一致/);
  f.badValidation=false;const review=await w.validate();
  f.diskError=true;await assert.rejects(w.submit(review),/disk/);assert.ok(!f.calls.includes("apply"));
  assert.equal(w.dirty,true);assert.ok(!w.pending);
});
test("lost reply after commit only triggers read-back",async()=>{
  const f=mock(),w=f.model;await w.update();assign(w,0);f.lost=true;
  assert.match(await w.submit(await w.validate()),/重新读取/);assert.ok(!w.pending);
  assert.equal(f.calls.filter(x=>x==="apply").length,1);
});
test("pending request survives restart, no second submission or edits before reconciliation",async()=>{
  const f=mock(),w=f.model;await w.update();assign(w,0);f.interrupt=true;
  await assert.rejects(w.submit(await w.validate()),/待核对/);assert.ok(w.pending);
  const second=new NetworkWorkspace(f.call);await second.update();
  assert.throws(()=>assign(second,1));await assert.rejects(second.validate());
  f.offline=false;await second.update();
  assert.ok(!second.pending);assert.equal(second.db.history.length,2);
  assert.equal(f.calls.filter(x=>x==="apply").length,1);
});
test("write with no evidence of commit stays pending until explicitly closed",async()=>{
  const f=mock(),w=f.model;await w.update();assign(w,0);f.drop=true;
  await assert.rejects(w.submit(await w.validate()),/待核对/);await w.update();
  assert.ok(w.pending);await w.archivePending();assert.ok(!w.pending);
  assert.equal(w.draft.rows[ips[0]].target,"VPN");
  assert.equal(f.calls.filter(x=>x==="apply").length,1);
});
test("failure to save read-back keeps prior receipt available for retry",async()=>{
  const f=mock(),w=f.model;await w.update();assign(w,0);f.finalDiskError=true;
  await assert.rejects(w.submit(await w.validate()),/disk/);
  assert.ok(w.pending&&f.db.pending);f.finalDiskError=false;await w.update();assert.ok(!w.pending);
});
test("explicitly denied save unwinds receipt but retains draft",async()=>{
  const f=mock(),w=f.model;await w.update();assign(w,0);f.denied=true;
  await assert.rejects(w.submit(await w.validate()),/rejected/);
  assert.ok(!w.pending);assert.equal(w.draft.rows[ips[0]].target,"VPN");
});
test("a later Mac edit never silently changes domains in device-only updates",async()=>{
  const f=mock(),w=f.model;await w.update();w.edit(d=>d.mode="all");
  const preview=await w.validate();f.mac.revision="m2";
  await assert.rejects(w.submit(preview),/本机规则/);
  await w.update();await w.submit(await w.validate());
  f.mac.rules[0].value="changed.example";f.mac.revision="m3";await w.update();
  assign(w,1);const next=await w.validate();assert.equal(next.plan.domains[0],"DOMAIN-SUFFIX,work.example,DIRECT");
  assert.equal(next.plan.requiresMac,false);
});
test("withdrawal and history use a frozen server plan, with a fresh review before restore",async()=>{
  const f=mock(),w=f.model;f.assign(0,"A");await w.update();
  w.edit(d=>{d.rows[ips[0]].name="电视"});await w.save();
  await w.submit(await w.validate(true));
  assert.equal(w.draft.rows[ips[0]].name,"电视");assert.equal(f.home.rules.plan.assignments.length,0);
  const old=w.db.history.find(x=>x.label==="应用前");
  w.restore(old);assert.equal(f.home.rules.plan.assignments.length,0);
  await w.submit(await w.validate());assert.equal(f.home.rules.plan.assignments[0].target,"A");
});
test("legacy gateway remembers and withdraws exactly its managed prefix",async()=>{
  const f=mock(),w=f.model;delete f.home.rules.plan;await w.update();assign(w,0);
  await w.submit(await w.validate());assert.ok(w.legacy.prefix.length);
  assert.ok(f.home.rules.rules.includes("SRC-IP-CIDR,"+ips[0]+"/32,VPN"));
  await w.submit(await w.validate(true));assert.deepEqual(f.home.rules.rules,["MATCH,DIRECT"]);
});
test("undo to the clean state does not show a false unsaved warning",async()=>{
  const f=mock(),w=f.model;await w.update();assign(w,0);w.undo();
  assert.equal(w.dirty,false);
  w.undo(true);assert.equal(w.dirty,true);
  await w.save();w.undo();assert.equal(w.dirty,true);w.undo(true);assert.equal(w.dirty,false);
});
