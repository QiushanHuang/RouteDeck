const {test} = require("node:test");
const assert = require("node:assert/strict");
const {options,prepare,execute} = require("../macos/Console/node-control.js");

function fixture(scope="both",local="personal") {
  const home = {
    at:70,online:true,mode:"rule",stateRevision:"h1",
    rules:{revision:"h1",targets:["Family","DIRECT"]},
    devices:{revision:"h1",mode:"rule"},
    groups:[{type:"Selector",name:"Family",now:"A",all:["DIRECT","A","B","C","Alias","B"]}],
    nodes:["A","B","C"]
  };
  const mac = {revision:"m1",core:{online:true,mode:"Rule",
    personal:{name:"Personal",select:true,selected:"C",nodes:["DIRECT","B","C","D","Alias"]},
    default:{name:"Default",select:true,selected:"D",nodes:["A","B","D"]}
  }};
  const config = {scope,group:"Family",name:"B",local,home,mac};
  const writes=[],reads=[],delays=[];
  const h=home.groups[0],m=mac.core[local];
  const hook = {};
  const call = async (op,body) => {
    const read = ["mac","snapshot"].includes(op);
    (read ? reads : writes).push(read ? op : [op,body]);
    const run = () => {
      if (op === "snapshot") {home.at++;return structuredClone(home)}
      if (op === "mac") return structuredClone(mac);
      if (op === "select") {
        assert.equal(body.group,h.name);
        h.now = body.node;
        return {selected:h.now};
      }
      assert.equal(op,local === "default" ? "macDefaultNode" : "macNode");
      m.selected = body.name;
      return {ok:true};
    };
    return hook[op] ? hook[op](run,body) : run();
  };
  const plan = prepare(config);
  const go = () => execute(call,plan,{wait:async ms=>{delays.push(ms)}});
  return {home,mac,h,m,config,plan,call,go,writes,reads,delays,hook};
}

test("same-name intersection excludes aliases, reserved actions and duplicates",()=>{
  const {config,home,mac,plan}=fixture();
  assert.deepEqual(options(config),["B","C"]);
  assert.deepEqual(options({...config,local:"default"}),["A","B"]);
  assert.deepEqual(options({...config,scope:"home",mac:null}),["DIRECT","A","B","C","Alias"]);
  assert.deepEqual(options({...config,scope:"mac",home:null}),mac.core.personal.nodes);
  assert.throws(()=>prepare({...config,name:"Alias"}));
  home.groups[0].now="changed";
  mac.core.personal.name="new";
  assert.ok([plan,plan.home,plan.mac].every(Object.isFrozen));
  assert.equal(plan.home.from,"A");
  assert.equal(plan.mac.group,"Personal");
});

test("single scopes never inspect or change the other endpoint",async()=>{
  for(const [scope,local,op] of [["home","personal","select"],["mac","personal","macNode"],["mac","default","macDefaultNode"]]){
    const f=fixture(scope,local);
    if(scope==="home")f.mac.core.online=false;else f.home.online=false;
    const result=await f.go();
    assert.equal(result.status,"success");
    assert.equal(result[scope].current,"B");
    assert.equal(result[scope==="home"?"mac":"home"],null);
    assert.deepEqual(f.writes.map(w=>w[0]),[op]);
    assert.deepEqual(f.reads,scope==="home" ? ["snapshot","snapshot","snapshot"] : ["mac","mac"]);
  }
});

test("preflight rejects stale, offline and non-selectable controls without a write",async()=>{
  for(const change of [
    f=>f.h.now="C", f=>f.m.selected="B", f=>f.m.name="Replacement",
    f=>f.m.select=false,f=>f.home.online=false,f=>f.mac.core.online=false,
    f=>f.home.mode="direct",f=>f.mac.core.mode="global",f=>f.h.type="Fallback",
    f=>f.home.nodes=["A"],f=>f.h.all=["A"],f=>f.m.nodes=["C"],
    f=>f.mac.revision="m2",f=>f.home.stateRevision="h2",f=>f.home.rules.targets=[]
  ]){
    const f=fixture();
    change(f);
    const result=await f.go();
    assert.equal(result.status,"blocked",change.toString());
    assert.deepEqual(f.writes,[]);
  }
});

test("cached gateway samples are waited out both before and after a write",async()=>{
  const f=fixture();
  let repeats=0;
  let cache=structuredClone(f.home);
  f.hook.snapshot=run=>{
    if(repeats++%3<2)return structuredClone(cache);
    cache=run();
    return cache;
  };
  assert.equal((await f.go()).status,"success");
  assert.deepEqual(f.writes,[["select",{group:"Family",node:"B"}],["macNode",{name:"B"}]]);
  assert.deepEqual(f.delays,[500,900,500,900,500,900]);
});

test("a recently cached choice newer than the dialog cannot mask a concurrent change",async()=>{
  const f=fixture("home");
  f.hook.snapshot=run=>{
    const sample=run();
    f.h.now="C";
    return sample;
  };
  const result=await f.go();
  assert.equal(result.status,"blocked");
  assert.equal(result.home.current,"C");
  assert.deepEqual(f.writes,[]);
});

test("old bridges allow delayed verification but no automatic compensation",async()=>{
  const f=fixture();
  f.home.at=null;
  f.hook.snapshot=()=>structuredClone(f.home);
  f.hook.macNode=()=>({error:"blocked",status:403});
  const result=await execute(f.call,prepare(f.config),{wait:async ms=>f.delays.push(ms)});
  assert.equal(result.status,"partial");
  assert.deepEqual(f.delays,[2300,2300,2300]);
  assert.equal(f.writes.length,2);
});

test("gateway sample stuck throughout preflight, or lost during readback",async()=>{
  const f=fixture();
  f.hook.snapshot=()=>structuredClone(f.home);
  assert.equal((await f.go()).status,"blocked");
  assert.deepEqual(f.writes,[]);
  const g=fixture();
  g.hook.select=run=>{g.hook.snapshot=()=>structuredClone(g.home);return run()};
  const result=await g.go();
  assert.equal(result.status,"uncertain");
  assert.equal(result.home.current,null);
  assert.equal(result.mac.current,"C");
  assert.equal(g.writes.length,1);
});

test("no-op selected groups are skipped, with final readback",async()=>{
  for(const [h,m,ops] of [["B","B",[]],["B","C",["macNode"]],["A","B",["select"]]]){
    const f=fixture();
    f.h.now=h;f.m.selected=m;
    const result=await execute(f.call,prepare(f.config),{wait:async()=>{}});
    assert.equal(result.status,ops.length ? "success" : "unchanged");
    assert.equal(result.ok,true);
    assert.deepEqual(f.writes.map(w=>w[0]),ops);
  }
});

test("response lost despite successful mutation is resolved by observation, no retries",async()=>{
  for(const op of ["select","macNode"]){
    const f=fixture();
    f.hook[op]=run=>{run();throw Error("timeout")};
    const result=await f.go();
    assert.equal(result.status,"success");
    assert.equal(result.home.current,"B");
    assert.equal(result.mac.current,"B");
    assert.equal(f.writes.length,2);
  }
});

test("a failed first write never starts a second, even when server misleadingly acknowledges",async()=>{
  for(const [ack,status] of [[{error:"blocked",status:422},"failed"],[{selected:"B"},"uncertain"]]){
    const f=fixture();
    f.hook.select=()=>ack;
    const result=await f.go();
    assert.equal(result.status,status);
    assert.equal(result.ok,false);
    assert.equal(f.writes.length,1);
  }
});

test("an explicit local refusal permits a verified reversal of our own home switch",async()=>{
  const f=fixture("both","default");
  f.hook.macDefaultNode=()=>{throw Object.assign(Error("refused"),{status:400})};
  const result=await f.go();
  assert.equal(result.status,"restored");
  assert.equal(result.home.current,"A");
  assert.equal(result.mac.current,"D");
  assert.equal(result.ok,false);
  assert.deepEqual(f.writes,[["select",{group:"Family",node:"B"}],["macDefaultNode",{name:"B"}],["select",{group:"Family",node:"A"}]]);
});

test("no blind reversal on timeout, another writer, missing original, or an unacknowledged write",async()=>{
  for(const condition of ["timeout","internal","mac changed","home changed","original missing","no ack","dropped"]){
    const f=fixture();
    if(condition==="no ack")f.hook.select=run=>{run();throw Error("lost")};
    f.hook.macNode=()=>{
      if(condition==="timeout")throw Error("timeout");
      if(condition==="internal")return {error:"disconnected",status:503};
      if(condition==="mac changed")f.m.selected="D";
      if(condition==="home changed")f.h.now="C";
      if(condition==="original missing")f.h.all=["B","C"];
      if(condition==="dropped")f.mac.core.online=false;
      return {error:"blocked",status:400};
    };
    const result=await f.go();
    assert.equal(result.status,condition==="dropped"?"uncertain":"partial",condition);
    assert.equal(f.writes.length,2,condition);
  }
});

test("unverified rollback never reports restoration",async()=>{
  const f=fixture();
  f.hook.macNode=()=>({error:"blocked",status:403});
  f.hook.select=(run,{node})=>node==="A"?{selected:"A"}:run();
  const result=await f.go();
  assert.equal(result.status,"partial");
  assert.equal(result.home.current,"B");
  assert.equal(f.writes.length,3);
});
