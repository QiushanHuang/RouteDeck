"use strict";

function details(p,title,lines,open=false){
  if(!lines.length)return;
  const block=el(p,"details","more-info");
  block.open=open;
  el(block,"summary","",title+" · "+lines.length);
  el(block,"pre","",lines.join("\n"));
}
function liveSummary(p,live){
  const stats=div(p,"inline stats");
  metric(stats,number(live.assignments.length),"设备分流");
  metric(stats,number(live.assignments.reduce((n,a)=>n+a.sites.length,0)),"网站例外");
  metric(stats,number(live.domains.length),"公共域名");
}
function renderHistory(p){
  const {home,db}=model;
  const card=div(p,"card settings-block");
  const title=div(card,"inline wrapping");
  heading(title,"网关当前方案",home?"新连接会按网关保存的规则处理。":"连接后可读取当前方案。");
  if(ui.live){
    button(title,"载入网关方案",reviewStale,"","download").disabled=!!model.pending;
    liveSummary(card,ui.live);
    const line=div(card,"inline wrapping");
    pageLink(line,"查看已配置设备",()=>go("devices",{filter:"live"}));
    const undo=button(line,ui.live.migrationRequired?"撤销旧版兼容规则…":"撤销网关方案…",()=>reviewPlan(true),"link danger-ink push");
    undo.disabled=!!model.pending||!ui.live.prefix.length;
    details(card,"当前托管规则",ui.live.prefix);
  }else if(!home)button(card,"连接网关",homeAction,"soft");
  const current=div(p,"card settings-block");
  const row=div(current,"inline wrapping");
  heading(row,"本机草稿",model.dirty?"本次改动尚未保存。":"设备备注和分组保存在这台 Mac 上。");
  button(row,"还原已保存草稿",()=>ask("载入已保存的草稿？","当前编辑会留在撤销记录中，不会写入网关。","载入草稿",()=>{
    model.edit(d=>{for(const key of Object.keys(d))delete d[key];Object.assign(d,normalizeDraft(db.draft));addObserved(d,model.home)});
    render();
  })).disabled=!db.draft||!!model.pending||!model.dirty;
  const sub=div(p,"inline subhead");heading(sub,"本机操作记录","恢复只会载入草稿，预览确认后才会写入网关。");
  const list=div(p,"card table");
  if(!db.history?.length){empty(list,"暂无记录","应用时会记录变更前后的方案，最多保留 12 份。","file-clock");return}
  for(const item of db.history){
    const entry=div(list,"inline history-row");
    entry.append(icon("rotate-ccw-clock",17));
    const info=div(entry,"grow");
    el(info,"strong","",item.label||"旧版草稿");
    hint(info,item.time);
    const draft=item.draft;
    const affected=Object.keys(draft.rows||{}).filter(ip=>draft.rows[ip].registered!==false&&
      (devicePolicy(draft,ip).target||draft.rows[ip].sites?.length)).length;
    span(entry,affected+" 台单独分流","muted");
    if(draft.mode==="snapshot")span(entry,draft.domains.length+" 条域名","muted");
    button(entry,"载入…",()=>ask("把这个版本载入草稿？",box=>{
      el(box,"strong","",item.time);
      hint(box,"使用此版本的设备分流与网站规则覆盖当前草稿。网关配置暂时不变，可撤销本次载入。");
      if(draft.mode!=="snapshot")banner(box,"旧版记录没有冻结公共域名。若选择导入，将使用当前的本机域名规则。","warn");
      details(box,"历史域名",draft.domains||[]);
    },"载入草稿",()=>{
      model.restore(item);go("devices");notify("已载入历史草稿，请核对设备地址和变更。");
    })).disabled=!!model.pending||!home;
  }
}

function pendingDialog(){
  const pending=model.pending;
  if(!pending)return;
  const {body,extra}=panel("核对上次提交",{accept:"重新读取",cancel:"稍后核对",onAccept:()=>{
    closeSheet(true);return refresh(true);
  }});
  hint(body,"网关可能已经保存。先刷新核对，面板不会自动重复提交。");
  details(body,"上次待写入的规则",pending.prefix||[]);
  if(!model.home)button(extra,"连接网关",()=>{closeSheet(true);homeAction()},"link");
  else{
    if(ui.live)details(body,"当前网关规则",ui.live.prefix);
    button(extra,"结束核对…",()=>ask("结束核对并保留草稿？","将再次读取网关。若仍不一致，会保留现有草稿并解除写入暂停，不会重新发送上次提交。","结束核对",()=>task(async()=>{
      await model.archivePending();render();return "已结束核对，请检查网关当前方案。";
    })),"link");
  }
}
function reviewStale(){
  if(!model.home||!ui.live)return;
  const {body}=panel("载入当前网关方案",{accept:"载入网关方案",onAccept:()=>{
    model.loadLive();closeSheet(true);render();notify("已载入网关方案。之前的草稿可以撤销找回。");
  }});
  liveSummary(body,ui.live);
  hint(body,"用网关已配置的出口和网站例外更新草稿。保留身份匹配的本机备注，无法对应的设置以网关为准。");
  const affected=[];
  for(const [ip,row] of Object.entries(model.draft.rows)){
    if(row.registered===false)continue;
    const live=ui.live.assignments.find(a=>a.ip===ip);
    const target=devicePolicy(model.draft,ip).target;
    if(target!==(live?.target||"")||!sameJSON(row.sites||[],live?.sites||[]))
      affected.push(deviceTitle(row,ip)+" · "+ip+"　"+labelExit(target)+" → "+labelExit(live?.target));
  }
  for(const a of ui.live.assignments){
    if(!model.draft.rows[a.ip]||model.draft.rows[a.ip].registered===false)affected.push(a.ip+" · 网关已配置 "+labelExit(a.target));
  }
  details(body,"涉及的设备",affected,true);
  details(body,"网关托管规则",ui.live.prefix);
}
function siteChanges(a,b){
  const before=new Map((a?.sites||[]).map(s=>[s.domain,s.target]));
  const after=new Map((b?.sites||[]).map(s=>[s.domain,s.target]));
  const result=[];
  for(const domain of new Set([...before.keys(),...after.keys()])){
    if(before.get(domain)!==after.get(domain))result.push(domain+"　"+labelExit(before.get(domain),"随设备")+" → "+labelExit(after.get(domain),"随设备"));
  }
  return result;
}
function scopeWarnings(plan,clear){
  const warnings=[...plan.warnings];
  if(!plan.legacy && plan.assignments.length && !ui.live?.assignments.length)
    warnings.push("开始按设备分流后，私有地址等保留网段的直连规则会优先匹配所有设备。");
  if(!plan.assignments.length&&ui.live?.assignments.length)
    warnings.push("将移除托管的内网直连前缀，恢复原有家庭规则。");
  if(plan.assignments.some(a=>a.target==="REJECT"&&a.sites.some(s=>s.target!=="REJECT")))
    warnings.push("部分设备虽设为拒绝连接，仍有单独放行的网站。");
  if(clear)warnings.push("撤销后原有的家庭基础规则继续生效。");
  if(plan.diff.devices.some(change=>change.ip===model.shell.localIP))
    warnings.push("包含本机的家庭出口。若本机也在代理，请注意重复分流。");
  return warnings;
}
async function reviewPlan(clear){
  const review=await task(()=>model.validate(clear),"正在校验网关候选配置…");
  if(!review)return;
  const {plan,next}=review;
  const {diff}=plan;
  const domains=diff.addedDomains.length||diff.removedDomains.length||diff.orderChanged;
  const {body,ok}=panel(clear?"撤销家庭网关方案":"应用到家庭网关",{
    sub:"网关校验通过 · 保留 "+plan.base.length+" 条基础规则",wide:true,
    accept:clear?"确认撤销":"确认应用",cancel:"返回编辑",onAccept:async()=>{
      closeSheet(true);
      await task(async()=>{
        try{return await model.submit(review)}finally{render()}
      },"正在提交并重新读取网关…");
    }
  });
  if(clear)ok.className="destructive";
  const counts=div(body,"inline stats");
  metric(counts,diff.devices.length,"设备变更");
  metric(counts,diff.addedDomains.length,"新增公共规则");
  metric(counts,diff.removedDomains.length,"移除公共规则");
  if(domains)banner(body,"公共规则影响所有按网站分流的设备，也包括未登记的设备。","warn");
  if(diff.orderChanged)hint(body,"部分域名规则的优先顺序发生变化。");
  for(const change of diff.devices){
    const {ip,before,after}=change;
    const d=next.rows[ip];
    const title=div(body,"change");
    const row=div(title,"inline");
    const who=div(row,"grow");
    el(who,"strong","",d?deviceTitle(d,ip):ip);
    hint(who,ip);
    span(row,labelExit(before?.target),"muted clip");row.append(icon("arrow-right",15));
    span(row,labelExit(after?.target),"clip weight");
    if(before&&after&&before.mac!==after.mac)hint(title,"登记 MAC · "+textOf(before.mac)+" → "+textOf(after.mac));
    for(const s of siteChanges(before,after))hint(title,s);
  }
  const warnings=scopeWarnings(plan,clear);
  details(body,"请核对",warnings,true);
  details(body,"覆盖的家庭规则",plan.conflicts,true);
  details(body,"新增公共域名",diff.addedDomains,diff.addedDomains.length<=5);
  details(body,"移除公共域名",diff.removedDomains,diff.removedDomains.length<=5);
  details(body,"新方案完整规则",plan.prefix);
  details(body,"变更前完整规则",ui.live?.prefix||[]);
  hint(body,"重新加载可能中断现有连接。管理台会在本机记录变更前的方案，便于恢复。");
}
