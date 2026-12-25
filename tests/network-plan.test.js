const {test}=require("node:test");
const assert=require("node:assert/strict");
const {buildPlan}=require("../macos/Console/plan.js");
const home={online:true,nodes:["Japan"],rules:{targets:["DIRECT","REJECT","VPN"],rules:["DOMAIN,x.com,DIRECT","MATCH,DIRECT"],revision:"1",plan:{}},
devices:{policy:{enabled:false},supported:true,mode:"rule",lanCIDR:"192.0.2.0/24",gateway:"192.0.2.1",devices:[{ip:"192.0.2.5",mac:"aa"}]}};
const mac={installed:true,writable:true,rules:[{kind:"process",value:"foo",enabled:true},{kind:"domain",value:"x.com",route:"vpn",enabled:true}]};
const draft={rows:{"192.0.2.5":{group:"TV",target:"Japan",mac:"aa"},"192.0.2.6":{group:"TV"},"192.0.2.7":{}},groups:{TV:"VPN"},defaultTarget:"DIRECT",mode:"all",vpn:"VPN"};
test("device > group > default, personal processes excluded",()=>{
  const p=buildPlan(home,mac,draft);
  assert.deepEqual(p.assignments.map(x=>x.target),["Japan","VPN","DIRECT"]);
  assert.equal(p.conflicts.length,1);
  assert.deepEqual(p.domains,["DOMAIN,x.com,VPN"]);
  assert.ok(p.prefix[0].startsWith("IP-CIDR"));
});
test("selective and independent modes",()=>{
  assert.deepEqual(buildPlan(home,mac,{...draft,mode:"custom",skip:["DOMAIN,x.com"]}).domains,[]);
  assert.deepEqual(buildPlan(home,null,{...draft,mode:"independent"}).domains,[]);
});
test("reject identity drift, foreign IP, gateway, white list",()=>{
  for(const ip of ["192.0.2.5","192.0.2.1","192.0.2.255","192.0.2.0","203.0.113.4","bad"])
    assert.throws(()=>buildPlan(home,mac,{...draft,rows:{[ip]:{mac:"bb"}}}));
  assert.throws(()=>buildPlan({...home,devices:{...home.devices,policy:{enabled:true}}},mac,draft));
});
test("legacy only uses groups and protects existing rules",()=>{
  const old=structuredClone(home);delete old.rules.plan;
  assert.throws(()=>buildPlan(old,mac,draft));
  const p=buildPlan(old,mac,{...draft,rows:{}});
  old.rules.rules=p.payload.rules;
  assert.deepEqual(buildPlan(old,mac,{...draft,rows:{}},p).payload,p.payload);
  old.rules.rules[0]="changed";
  assert.throws(()=>buildPlan(old,mac,{...draft,rows:{}},p));
});
test("discovery alone never enrolls devices",()=>{
  const p=buildPlan(home,mac,{...draft,rows:{"192.0.2.8":{registered:false}}});
  assert.equal(p.assignments.length,0);
});
test("per-device sites precede fallback, specific first, no cross-device spill",()=>{
  const h=structuredClone(home); h.devices.deviceSites=true;
  const sites=[{domain:"example.com",target:"DIRECT"},{domain:"a.example.com",target:"Japan"}];
  const d={...draft,rows:{"192.0.2.5":{sites,target:"VPN"},"192.0.2.6":{target:"DIRECT"}}};
  const p=buildPlan(h,mac,d);
  assert.deepEqual(p.prefix.slice(6,10),["AND,((SRC-IP-CIDR,192.0.2.5/32),(DOMAIN-SUFFIX,a.example.com)),Japan","AND,((SRC-IP-CIDR,192.0.2.5/32),(DOMAIN-SUFFIX,example.com)),DIRECT","SRC-IP-CIDR,192.0.2.5/32,VPN","SRC-IP-CIDR,192.0.2.6/32,DIRECT"]);
  assert.throws(()=>buildPlan(home,mac,d));
  sites[0].domain="evil,REJECT";assert.throws(()=>buildPlan(h,mac,d));
});

const {
  devicePolicy, deviceIdentity, gatewayPlan, gatewayFingerprint, draftFromGateway, planMatches,
} = require("../macos/Console/plan.js");

function liveGateway(){
  const live=structuredClone(home);
  live.devices.deviceSites=true;
  live.devices.devices.push({ip:"192.0.2.8",mac:"dd"});
  live.rules.plan={
    assignments:[{ip:"192.0.2.5",target:"VPN",mac:"aa",sites:[{domain:"video.test",target:"Japan"}]}],
    domains:["DOMAIN,x.com,VPN","DOMAIN-SUFFIX,org.test,DIRECT"],
    prefix:[
      ...["10.0.0.0/8","172.16.0.0/12","192.168.0.0/16","127.0.0.0/8","169.254.0.0/16","224.0.0.0/4"]
        .map(cidr=>"IP-CIDR,"+cidr+",DIRECT,no-resolve"),
      "AND,((SRC-IP-CIDR,192.0.2.5/32),(DOMAIN-SUFFIX,video.test)),Japan",
      "SRC-IP-CIDR,192.0.2.5/32,VPN","DOMAIN,x.com,VPN","DOMAIN-SUFFIX,org.test,DIRECT"
    ],
  };
  return live;
}

test("displayed source follows the same winner as the compiled rules",()=>{
  const ip="192.0.2.5",d=structuredClone(draft),r=d.rows[ip];
  r.sites=[{domain:"video.test",target:"VPN"},{domain:"cdn.video.test",target:"DIRECT"}];
  assert.equal(devicePolicy(d,ip,"img.CDN.VIDEO.TEST.").target,"DIRECT");
  assert.equal(devicePolicy(d,ip,"img.video.test").source,"site");
  assert.equal(devicePolicy(d,ip,"notvideo.test").source,"device");
  r.target="";
  assert.equal(devicePolicy(d,ip).source,"group");
  assert.equal(devicePolicy(d,ip).target,"VPN");
  d.groups.TV="";
  assert.equal(devicePolicy(d,ip).source,"default");
  d.defaultTarget="";
  assert.equal(devicePolicy(d,ip).source,"rules");
  r.registered=false;
  assert.equal(devicePolicy(d,ip,"video.test").source,"unmanaged");
  assert.equal(devicePolicy(d,"192.0.2.252").source,"unmanaged");
});

test("prefer current gateway policies, do not enroll discovered neighbors or change shared domains",()=>{
  const h=liveGateway(),baseline=structuredClone(h),old=structuredClone(draft);
  old.rows["192.0.2.5"].name="平板";
  const d=draftFromGateway(h,old,null);
  assert.equal(d.mode,"keep");
  assert.equal(d.rows["192.0.2.8"].registered,false);
  assert.equal(d.rows["192.0.2.5"].name,"平板");
  assert.equal(d.gatewayFingerprint,gatewayFingerprint(h));
  const p=buildPlan(h,null,d);
  assert.deepEqual(p.domains,h.rules.plan.domains);
  assert.equal(p.requiresMac,false);
  assert.equal(p.diff.changed,false);
  assert.deepEqual(p.prefix,h.rules.plan.prefix);
  assert.equal(planMatches(h,p),true);
  d.rows["192.0.2.5"].sites[0].target="DIRECT";
  const changed=buildPlan(h,null,d);
  assert.deepEqual(changed.diff.addedDomains,[]);
  assert.deepEqual(changed.diff.removedDomains,[]);
  assert.equal(changed.diff.devices.length,1);
  assert.equal(changed.diff.devices[0].before.sites[0].target,"Japan");
  assert.equal(changed.diff.devices[0].after.sites[0].target,"DIRECT");
  assert.deepEqual(h,baseline);
  assert.deepEqual(old.rows["192.0.2.5"].target,"Japan");
});

test("loading a site-only gateway assignment suppresses stale group and default fallback",()=>{
  const h=liveGateway(),old=structuredClone(draft);
  h.rules.plan.assignments[0].target="";
  h.rules.plan.prefix.splice(7,1);
  const d=draftFromGateway(h,old);
  assert.equal(devicePolicy(d,"192.0.2.5").source,"rules");
  assert.equal(devicePolicy(d,"192.0.2.5","video.test").source,"site");
  assert.equal(buildPlan(h,null,d).diff.changed,false);
});

test("manual, offline, changed and moved identities are distinct; moved address cannot be reused",()=>{
  const h=liveGateway();
  const ip="192.0.2.5";
  assert.equal(deviceIdentity(h,ip,{mac:"AA"}).state,"match");
  assert.equal(deviceIdentity(h,ip,{}).state,"unbound");
  assert.equal(deviceIdentity(h,ip,{mac:"bb"}).state,"changed");
  const d=draftFromGateway(h,draft);
  h.devices.devices.shift();
  assert.equal(deviceIdentity(h,ip,{mac:"aa"}).state,"offline");
  assert.ok(buildPlan(h,null,d).warnings.some(w=>w.includes(ip)));
  h.devices.devices.push({ip:"192.0.2.11",mac:"AA"});
  const moved=deviceIdentity(h,ip,{mac:"aa"});
  assert.equal(moved.state,"moved");
  assert.equal(moved.ip,"192.0.2.11");
  assert.throws(()=>buildPlan(h,null,d),/192.0.2.11/);
});

test("read-back includes MAC changes even when the exact runtime prefix is unchanged",()=>{
  const h=liveGateway(),d=draftFromGateway(h,draft),p=buildPlan(h,null,d);
  const changed=structuredClone(h);
  changed.rules.plan.assignments[0].mac="bb";
  changed.devices.devices[0].mac="bb";
  assert.equal(planMatches(changed,p),false);
  assert.notEqual(gatewayFingerprint(h),gatewayFingerprint(changed));
  d.rows["192.0.2.5"].mac="bb";
  h.devices.devices[0].mac="bb";
  const rebound=buildPlan(h,null,d);
  assert.ok(rebound.diff.changed);
  assert.equal(rebound.diff.devices[0].after.mac,"bb");
  assert.equal(planMatches(changed,rebound),true);
});

test("another controller's change cannot be silently overwritten; unrelated base edits are retained",()=>{
  const h=liveGateway(),d=draftFromGateway(h,draft);
  d.rows["192.0.2.5"].target="REJECT";
  const changed=structuredClone(h);
  changed.rules.plan.assignments[0].target="DIRECT";
  changed.rules.plan.prefix[7]="SRC-IP-CIDR,192.0.2.5/32,DIRECT";
  changed.rules.revision="new";
  assert.throws(()=>buildPlan(changed,null,d),/网关/);
  assert.throws(()=>buildPlan(h,null,{...draft,rows:{}}),/网关/);
  const unrelated=structuredClone(h);
  unrelated.rules.rules.unshift("DOMAIN,a.test,REJECT");
  unrelated.rules.revision="new";
  const p=buildPlan(unrelated,null,d);
  assert.equal(p.payload.revision,"new");
  assert.deepEqual(p.base,unrelated.rules.rules);
  const clear=buildPlan(h,null,d,null,{clear:true});
  assert.deepEqual(clear.payload.plan,{assignments:[],domains:[]});
  assert.equal(clear.diff.devices[0].after,null);
  assert.deepEqual(clear.diff.removedDomains,h.rules.plan.domains);
  assert.equal(clear.requiresMac,false);
});

test("legacy recovery recognizes only a known matching prefix; upgrade can clear just that prefix",()=>{
  const old=structuredClone(home);
  delete old.rules.plan;
  const d={...draft,rows:{"192.0.2.5":{target:"VPN",mac:"aa"}}};
  const p=buildPlan(old,mac,d);
  old.rules.rules=p.payload.rules;
  const record={prefix:p.prefix};
  assert.deepEqual(gatewayPlan(old,record).domains,p.domains);
  assert.equal(gatewayPlan(old,record).assignments[0].target,"VPN");
  assert.equal(planMatches(old,p),true);
  const restored=draftFromGateway(old,d,record);
  assert.equal(buildPlan(old,null,restored,record).diff.changed,false);
  const upgraded=structuredClone(old);
  upgraded.rules.plan={};
  assert.equal(gatewayPlan(upgraded,record).migrationRequired,true);
  assert.throws(()=>buildPlan(upgraded,null,restored,record),/兼容/);
  const remove=buildPlan(upgraded,null,restored,record,{clear:true});
  assert.ok(remove.legacy);
  assert.deepEqual(remove.payload.rules,home.rules.rules);
  upgraded.rules.rules=remove.payload.rules;
  assert.equal(planMatches(upgraded,remove),true);
  const clean=buildPlan(upgraded,mac,d);
  assert.equal(clean.legacy,false);
  assert.deepEqual(clean.base,home.rules.rules);
  const unknown=structuredClone(old);
  unknown.rules.rules[0]="DOMAIN,x.net,REJECT";
  assert.throws(()=>gatewayPlan(unknown,record),/变更/);
});

test("diff shows order-only changes to shared rules and makes dependent snapshots explicit",()=>{
  const h=liveGateway(),d=draftFromGateway(h,draft);
  d.mode="all"; d.vpn="VPN";
  const rules=[{kind:"suffix",route:"direct",value:"org.test",enabled:true},mac.rules[1]];
  const p=buildPlan(h,{...mac,rules},d);
  assert.ok(p.diff.changed&&p.diff.orderChanged&&p.requiresMac);
  assert.deepEqual(p.diff.addedDomains,[]);
  assert.deepEqual(p.diff.removedDomains,[]);
  assert.throws(()=>buildPlan(h,null,d),/本机/);
});

test("site-only route and constraints mirror deployed compiler limits",()=>{
  const h=structuredClone(home);h.devices.deviceSites=true;
  const d={...draft,rows:{},mode:"independent",defaultTarget:""};
  const sites=Array.from({length:32},(_,i)=>({domain:"v"+i+".test",target:"Japan"}));
  d.rows["192.0.2.7"]={sites};
  assert.equal(buildPlan(h,null,d).assignments[0].target,"");
  for(let i=8;i<72;i++) d.rows["192.0.2."+i]={sites};
  assert.throws(()=>buildPlan(h,null,d),/2000/);
});

const {frozenDraft}=require("../macos/Console/plan.js");
test("history restores the confirmed policy even if the Mac or shared selection changed later",()=>{
  const h=liveGateway(),prior=draftFromGateway(h,draft);
  prior.mode="all";
  prior.vpn="VPN";
  prior.rows["192.0.2.5"].name="设备";
  const frozen=frozenDraft(h,prior);
  assert.equal(frozen.mode,"snapshot");
  assert.equal(frozen.gatewayFingerprint,undefined);
  assert.equal(frozen.rows["192.0.2.5"].name,"设备");
  assert.equal(frozen.rows["192.0.2.5"].group,"TV");
  assert.equal(frozen.rows["192.0.2.5"].target,"");
  assert.equal(frozen.rows["192.0.2.8"].registered,false);
  assert.deepEqual(frozen.domains,h.rules.plan.domains);
  prior.rows["192.0.2.5"].target="REJECT";
  prior.rows["192.0.2.5"].sites[0].domain="edited.local";
  const rebound=frozenDraft(h,prior);
  const later=structuredClone(h);
  later.rules.plan={};
  const p=buildPlan(later,null,rebound);
  assert.equal(p.requiresMac,false);
  assert.deepEqual(p.prefix,h.rules.plan.prefix);
  assert.deepEqual(p.payload.plan.assignments,h.rules.plan.assignments);
  assert.deepEqual(buildPlan(later,{...mac,rules:[]},frozen).prefix,h.rules.plan.prefix);
});

test("reject a historical domain record with stale or invalid target, kind, separators or value",()=>{
  const h=liveGateway(),d=frozenDraft(h,draft);
  for(const bad of ["DOMAIN,a.test,NotHere","DOMAIN,a.test,Japan","PROCESS-NAME,foo,VPN",
    "DOMAIN,a.test,VPN,no-resolve","DOMAIN,https://a.test,VPN","DOMAIN,a.test,VPN\n",
    "DOMAIN-SUFFIX,,DIRECT","DOMAIN-SUFFIX,*.test,DIRECT",null,{},32]){
    assert.throws(()=>buildPlan(h,null,{...d,domains:[bad]}));
  }
  assert.throws(()=>buildPlan(h,null,{...d,domains:null}));
  assert.throws(()=>buildPlan(h,null,{...d,domains:Array(501).fill("DOMAIN,ok.test,DIRECT")}));
  assert.deepEqual(buildPlan(h,null,{...d,domains:[]}).domains,[]);
});

test("recovered receipts ignore object key order but reject altered metadata and malformed prefixes",()=>{
  const h=liveGateway(),p=buildPlan(h,null,draftFromGateway(h,draft));
  const sorted=value=>Array.isArray(value)?value.map(sorted):value&&typeof value==="object"
    ?Object.fromEntries(Object.keys(value).sort().map(k=>[k,sorted(value[k])])):value;
  const receipt=sorted(p);
  assert.equal(planMatches(h,receipt),true);
  assert.equal(gatewayFingerprint(h),gatewayFingerprint(sorted(h)));
  receipt.assignments[0].mac="bb";
  assert.equal(planMatches(h,receipt),false);
  h.rules.plan.prefix.pop();
  assert.equal(planMatches(h,p),false);
  assert.throws(()=>gatewayPlan(h),/不一致/);
});

test("unbound device preview changes if the guest leasing that IP changed",()=>{
  const h=structuredClone(home),d={...draft,rows:{"192.0.2.5":{target:"DIRECT"}}};
  const p=buildPlan(h,mac,d);
  h.devices.devices[0].mac="bb";
  assert.notDeepEqual(buildPlan(h,mac,d).warnings,p.warnings);
});

test("flipped controller order, exhausted leases, unavailable TUN and partial snapshots stop new writes",()=>{
  const h=liveGateway(),d=draftFromGateway(h,draft);
  h.devices.revision="other";
  assert.throws(()=>buildPlan(h,null,d),/更新/);
  h.devices.revision=h.rules.revision;
  h.devices.mode="direct";
  assert.throws(()=>buildPlan(h,null,d),/规则模式/);
  assert.deepEqual(buildPlan(h,null,d,null,{clear:true}).prefix,[]);
  h.devices.mode="rule";h.devices.supported=false;
  assert.throws(()=>buildPlan(h,null,d),/TUN/);
  h.devices.supported=true;
  d.rows["192.0.2.9"]={target:"DIRECT",mac:"aa"};
  assert.throws(()=>buildPlan(h,null,d));
});

test("upgraded gateway retains the native overlay while removing a historical legacy prefix",()=>{
  const h=liveGateway();
  const known={prefix:["DOMAIN-SUFFIX,legacy.org,DIRECT"]};
  h.rules.rules.unshift(...known.prefix);
  const p=buildPlan(h,null,{},known,{clear:true});
  assert.deepEqual(p.payload.rules,home.rules.rules);
  h.rules.rules=p.payload.rules;
  assert.equal(planMatches(h,p),true);
  h.rules.plan={};
  assert.equal(planMatches(h,p),false);
});

test("runtime drift blocks new changes even when the saved gateway file still says rule",()=>{
  const h=liveGateway(),d=draftFromGateway(h,draft);
  for(const patch of [{mode:"global"},{tun:false},{stateRevision:"outdated"}]){
    assert.throws(()=>buildPlan({...h,...patch},null,d));
  }
  assert.equal(buildPlan({...h,mode:"Rule",tun:true,stateRevision:"1"},null,d).diff.changed,false);
});

test("metadata from a different device at the same address does not silently follow the new occupant",()=>{
  const h=liveGateway(),d=draftFromGateway(h,draft);
  d.rows["192.0.2.5"].name="私人设备";
  d.rows["192.0.2.5"].detected={name:"PRIVATE"};
  h.rules.plan.assignments[0].mac="cc";
  h.devices.devices[0].mac="cc";
  const reloaded=draftFromGateway(h,d);
  assert.equal(reloaded.rows["192.0.2.5"].name,"");
  assert.equal(reloaded.rows["192.0.2.5"].detected,undefined);
  assert.equal(reloaded.rows["192.0.2.5"].group,"");
  assert.equal(buildPlan(h,null,reloaded).diff.changed,false);
});

test("same-domain conflicts keep first-match semantics and suffix shadows are visible separately",()=>{
  const h=structuredClone(home);
  h.rules.rules=["DOMAIN,x.COM,DIRECT","DOMAIN,x.com,REJECT","DOMAIN,admin.x.com,REJECT","DOMAIN,nox.com,REJECT","MATCH,DIRECT"];
  const plan=buildPlan(h,null,{...draft,mode:"snapshot",domains:["DOMAIN,x.com,VPN","DOMAIN-SUFFIX,x.com,VPN"],rows:{}});
  assert.deepEqual(plan.conflicts,["DOMAIN,x.COM,DIRECT → VPN"]);
  assert.ok(plan.warnings.some(w=>w.includes("admin.x.com")));
  assert.ok(!plan.warnings.some(w=>w.includes("nox.com")));
});
test("custom import only contains explicitly selected keys after local rules change",()=>{
  const snapshot={...mac,rules:[...mac.rules,{kind:"suffix",value:"new.example.org",route:"direct",enabled:true}]};
  const selected={...draft,mode:"custom",include:["DOMAIN,x.com"]};
  assert.deepEqual(buildPlan(home,snapshot,selected).domains,["DOMAIN,x.com,VPN"]);
  const live=structuredClone(home);
  live.rules.plan={domains:["DOMAIN,x.com,VPN"],assignments:[],prefix:["DOMAIN,x.com,VPN"]};
  assert.throws(()=>buildPlan(live,snapshot,{...selected,include:[]}),/明确选择/);
});
