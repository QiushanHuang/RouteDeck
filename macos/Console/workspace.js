"use strict";

// Only the gateway owns live traffic. Drafts and undo live here on this Mac.
// Keep persistence and network transitions independent of the view lifecycle.
const copy = value => JSON.parse(JSON.stringify(value));
const emptyDraft = () => ({
  mode:"keep", vpn:"", rows:{}, groups:{"我的设备":"","影音娱乐":"","智能家居":"","访客":""},
  defaultTarget:"", skip:[]
});
const sameJSON = (a,b) => JSON.stringify(a) === JSON.stringify(b);
function normalizeDraft(saved) {
  const draft = {...emptyDraft(), ...copy(saved || {})};
  if (!draft.groups || !draft.rows || !Array.isArray(draft.skip)) throw Error("本机方案格式异常，已停止写入。");
  for (const [ip,row] of Object.entries(draft.rows)) {
    ipv4(ip);
    if (!row || typeof row!=="object" || Array.isArray(row)) throw Error("无法读取设备记录 "+ip);
    row.sites ||= [];
    row.name ||= "";
    row.group ||= "";
    row.target ||= "";
  }
  return draft;
}

function addObserved(draft,home) {
  for (const device of home?.devices.devices || []) {
    if (protectedAddresses.has(device.ip) || home.devices.gateway===device.ip || Object.hasOwn(draft.rows,device.ip)) continue;
    draft.rows[device.ip]={mac:device.mac||"",name:"",group:"",target:"",sites:[],registered:false};
  }
}

function nextHistory(db,draft,label) {
  const entries = db.history || [];
  return [{draft:copy(draft),label,time:new Date().toLocaleString("zh-CN",{hour12:false})},...entries].slice(0,12);
}

class NetworkWorkspace {
  constructor(call) {
    this.call=call;
    this.db={};
    this.draft=emptyDraft();
    this.ready=false;
    this.baseline=null;
    this.undoStack=[];
    this.redoStack=[];
    this.errors={};
    this.shell={local:"loading",gateway:"idle"};
    this.home=null;
    this.mac=null;
    this.activity=null;
    this.dirty=false;
    this.loadedAt=null;
    this.writing=false;
    this.recovery="";
  }
  get pending(){return this.db.pending}
  get legacy(){return this.db.legacy}
  get current(){return this.home ? gatewayPlan(this.home,this.legacy) : null}
  get fingerprint(){return this.home ? gatewayFingerprint(this.home,this.legacy) : ""}
  get stale() {
    if(!this.home)return false;
    if(this.draft.gatewayFingerprint) return this.draft.gatewayFingerprint!==this.fingerprint;
    return this.current.prefix.length>0;
  }
  readPlan() {
    if(!this.home)return {plan:null,error:""};
    try {
      if (this.stale) throw Error("网关方案与草稿的起点不同，请先核对。");
      return {plan:buildPlan(this.home,this.mac,this.draft,this.legacy),error:""};
    } catch(e){return {plan:null,error:e.message}}
  }
  async start() {
    if(this.ready)return;
    const db=await this.call("read");
    if(!db || typeof db!=="object" || Array.isArray(db))throw Error("无法读取本机方案。");
    this.draft=normalizeDraft(db.draft);
    this.db=db;
    this.baseline=copy(this.draft);
    this.ready=true;
  }
  async receive(op) {
    try {
      const value=await this.call(op);
      delete this.errors[op];
      return value;
    } catch (e) { this.errors[op]=e.message;return null }
  }
  async update({activity=false}={}) {
    await this.start();
    this.recovery="";
    const shell=await this.receive("shellState");
    if(shell){
      this.shell=shell;
      protectedAddresses.clear();
      for(const host of [shell.gatewayHost,shell.backupHost])if(host)protectedAddresses.add(host);
    }
    const [mac, home, stats] = await Promise.all([
      this.shell.local==="ready"?this.receive("mac"):null,
      this.shell.gateway==="ready"?this.receive("snapshot"):null,
      activity&&this.shell.local==="ready"?this.receive("macActivity"):null
    ]);
    this.mac=mac;
    if(activity||!mac)this.activity=stats;
    this.loadedAt=new Date();
    await this.acceptHome(home);
  }
  async acceptHome(home) {
    this.home=home;
    delete this.errors.overlay;
    if(!home)return;
    if (this.pending) {
      if (planMatches(home,this.pending)) {
        await this.complete(home);
        this.recovery="已核对上一次提交，并记录恢复版本。";
      } else {
        this.recovery="上次提交仍未核对。原草稿已保留。";
      }
    }
    try {
      if (!this.db.draft && !this.dirty && !this.pending && !this.draft.gatewayFingerprint) {
        this.draft=draftFromGateway(home,this.draft,this.legacy);
      } else if(!this.draft.gatewayFingerprint && !this.current.prefix.length) {
        this.draft.gatewayFingerprint=this.fingerprint;
      }
      addObserved(this.draft,home);
      void this.current;
      if(!this.dirty)this.baseline=copy(this.draft);
      else {
        addObserved(this.baseline,home);
        if(!this.baseline.gatewayFingerprint&&this.draft.gatewayFingerprint&&!this.current.prefix.length)
          this.baseline.gatewayFingerprint=this.draft.gatewayFingerprint;
      }
    } catch(e) {this.errors.overlay=e.message}
  }
  edit(transform) {
    if(!this.ready || this.pending || this.writing)throw Error("请先完成上次操作。");
    const next=copy(this.draft);
    transform(next);
    if(sameJSON(next,this.draft))return false;
    this.undoStack.push(this.draft);
    if(this.undoStack.length>25)this.undoStack.shift();
    this.redoStack=[];
    this.draft=next;
    this.dirty=!sameJSON(this.draft,this.baseline);
    return true;
  }
  undo(redo=false){
    if(this.pending||this.writing)return;
    const [from,to]=redo?[this.redoStack,this.undoStack]:[this.undoStack,this.redoStack];
    if(!from.length)return;
    to.push(this.draft);
    this.draft=from.pop();
    addObserved(this.draft,this.home);
    this.dirty=!sameJSON(this.draft,this.baseline);
  }
  loadLive(){
    if(!this.home)throw Error("请先连接家庭网关。");
    const next=draftFromGateway(this.home,this.draft,this.legacy);
    this.edit(d=>{for(const key of Object.keys(d))delete d[key];Object.assign(d,next)});
  }
  restore(item) {
    const next=normalizeDraft(item.draft);
    if (this.home) next.gatewayFingerprint=this.fingerprint;
    else delete next.gatewayFingerprint;
    addObserved(next,this.home);
    this.edit(d=>{for(const key of Object.keys(d))delete d[key];Object.assign(d,next)});
  }
  async persist(next) {
    if(!this.ready)throw Error("本机草稿尚未读入。");
    const data=copy(next);
    // Leave storage headroom for a pending receipt even with large rule sets.
    while(data.history?.length>2 && new TextEncoder().encode(JSON.stringify(data)).length>1750000)data.history.pop();
    await this.call("save",data);
    this.db=data;
    this.baseline=copy(data.draft);
    this.dirty=false;
  }
  async save() {
    if(this.pending)throw Error("请先核对上次提交。");
    await this.persist({...this.db,draft:this.draft});
  }
  async validate(clear=false) {
    if(!this.ready||this.pending)throw Error("仍有未确认的写入，请先核对。");
    if(!this.home)throw Error("请先登录家庭网关。");
    if(!clear && this.stale)throw Error("网关方案已变化，请先核对。");
    const next=copy(this.draft);
    const plan=buildPlan(this.home,this.mac,next,this.legacy,{clear});
    if(!plan.diff.changed)throw Error("没有需要应用的网络变更。名称和分组可以直接保存在本机。");
    const result=await this.call(plan.legacy?"legacyCheck":"validate",plan.payload);
    if(result.revision && result.revision!==plan.payload.revision)throw Error("校验时网关已变化，请刷新。");
    if(plan.legacy ? !result.valid : !sameJSON(result.prefix,plan.prefix))throw Error("校验结果与待应用规则不一致。");
    return {plan,next,clear,revision:this.mac?.revision,fingerprint:this.fingerprint};
  }
  async submit(review) {
    if(this.pending||this.writing)throw Error("仍有待核对的提交。");
    this.writing=true;
    try {
      const {plan,next,clear,revision,fingerprint}=review;
      if(!sameJSON(next,this.draft))throw Error("草稿已变化，请重新预览。");
      const [before,mac]=await Promise.all([this.call("snapshot"),plan.requiresMac?this.call("mac"):null]);
      if(plan.requiresMac && mac.revision!==revision)throw Error("本机规则已更新，请刷新后重新预览。");
      if(before.rules.revision!==plan.payload.revision || gatewayFingerprint(before,this.legacy)!==fingerprint)
        throw Error("家庭配置已更新，请刷新后重新预览。");
      const checked=buildPlan(before,mac,next,this.legacy,{clear});
      if(!sameJSON(checked.payload,plan.payload)||!sameJSON(checked.warnings,plan.warnings))
        throw Error("设备状态或方案已变化，请重新预览。");
      const prior=frozenDraft(before,this.db.applied||this.draft,this.legacy);
      const {prefix,domains,assignments,legacy,protectedPlan}=plan;
      const pending={prefix,domains,assignments,legacy,protectedPlan,clear,prior,
        base:legacy?plan.base:[],draft:next,revision:before.rules.revision};
      // Only send after a durable receipt containing the previous state exists.
      await this.persist({...this.db,pending,draft:next});
      let failure=null;
      try {await this.call(legacy?"legacySave":"apply",plan.payload)}
      catch(e){failure=e}
      const after=await this.receive("snapshot");
      this.home=after;
      if(after && planMatches(after,pending)){
        await this.complete(after);
        return failure?"提交响应中断，已重新读取并确认网关配置。":"已核对网关保存的方案。";
      }
      if(failure && [400,401,403,404,409,413,422,429].includes(failure.status) &&
         after && gatewayFingerprint(after,this.legacy)===fingerprint){
        const db={...this.db};
        delete db.pending;
        await this.persist(db);
        throw failure;
      }
      throw Error((failure?.message||"回读与预览不一致")+"。提交结果待核对，已暂停后续写入。");
    } finally {this.writing=false}
  }
  async complete(home){
    const p=this.pending;
    const legacy=p.legacy&&p.prefix.length?{prefix:p.prefix}:null;
    const nextDB={...this.db,legacy};
    const after=draftFromGateway(home,p.draft||this.draft,legacy);
    const confirmed=p.clear?after:normalizeDraft(p.draft||after);
    // Subsequent device-only edits must not silently copy a new Mac ruleset.
    if(["all","custom","snapshot","independent"].includes(confirmed.mode)){
      confirmed.mode="keep";
      delete confirmed.domains;
    }
    confirmed.gatewayFingerprint=gatewayFingerprint(home,legacy);
    if(p.prior)nextDB.history=nextHistory(nextDB,p.prior,"应用前");
    nextDB.applied=frozenDraft(home,confirmed,legacy);
    nextDB.history=nextHistory(nextDB,nextDB.applied,p.clear?"撤销后":"已应用");
    // Older releases allowed editing while a request was pending.
    const preserve=this.dirty || (p.draft&&this.db.draft&&!sameJSON(p.draft,this.db.draft));
    const next=preserve?this.draft:confirmed;
    nextDB.draft=next;
    delete nextDB.pending;
    await this.persist(nextDB);
    this.draft=next;
    this.undoStack=[];this.redoStack=[];
  }
  async archivePending(){
    if(!this.pending||!this.home)throw Error("请先刷新家庭网关。");
    const home=await this.call("snapshot");
    this.home=home;
    if(planMatches(home,this.pending)){await this.complete(home);return}
    const next={...this.db,draft:this.draft};
    if(this.pending.prior)next.history=nextHistory(next,this.pending.prior,"提交前");
    delete next.pending;
    await this.persist(next);
  }
}

if(typeof module!=="undefined")module.exports={NetworkWorkspace,emptyDraft};
