"use strict";

async function bridge(op,data={}){
  const result=await window.webkit.messageHandlers.manager.postMessage({op,data});
  if(result?.error)throw Object.assign(Error(result.error),{status:result.status||0});
  return result;
}

const model = new NetworkWorkspace(bridge);
const pages={
  overview:{title:"网络总览",icon:"layout-dashboard",draw:renderOverview},
  nodes:{title:"出口节点",icon:"route",draw:renderNodes},
  devices:{title:"设备分流",icon:"monitor-smartphone",draw:renderDevices},
  groups:{title:"设备分组",icon:"folders",draw:renderGroups},
  rules:{title:"网站规则",icon:"globe",draw:renderRules},
  history:{title:"历史与恢复",icon:"rotate-ccw-clock",draw:renderHistory}
};
const ui={
  page:"overview",query:"",filter:"all",group:"",selected:new Set(),nodeScope:"",nodeGroup:"",macGroup:"personal",
  nodeChoice:"",ruleFilter:"all",draftScope:"draft",busy:false,queued:false,plan:null,error:"",live:null,
  activityAt:0
};

async function task(work,message=""){
  if(ui.busy)return;
  ui.busy=true;
  $("#workspace").inert=true;
  $("#workspace").setAttribute("aria-busy","true");
  if(message)notify(message,false,true);
  try{
    const response=await work();
    if(message)notify("");
    if(typeof response==="string")notify(response);
    return response;
  }catch(e){
    if(message)notify("");
    reportError(e);
  }finally{
    ui.busy=false;
    $("#workspace").inert=false;
    $("#workspace").removeAttribute("aria-busy");
    if(ui.queued&&!sheet.open){ui.queued=false;queueMicrotask(()=>refresh())}
  }
}

function refresh(explicit=false){
  if(sheet.open||ui.busy){ui.queued=true;return}
  return task(async()=>{
    try {
      await model.update({activity:ui.page==="overview"});
      if(ui.page==="overview")ui.activityAt=Date.now();
      render();
      return model.recovery||(explicit?"已刷新状态，保留当前草稿。":"");
    }catch(e){render();throw e}
  },explicit?"正在刷新…":"");
}

function saveDraft(){
  return task(async()=>{
    await model.save();render();return "草稿已保存到本机，网关配置未变。";
  },"正在保存…");
}

function go(page,params={}){
  if(!pages[page])return;
  notify("");
  Object.assign(ui,{page,query:"",filter:"all",group:"",ruleFilter:"all",selected:new Set(),nodeChoice:"",draftScope:"draft"},params);
  render(false);
  main.focus({preventScroll:true});
  if(page==="overview"&&Date.now()-ui.activityAt>60000)refresh();
}
function change(fn,message){
  if(model.edit(fn)){
    render();
    if(message)notify(message);
  }
}
function changeAndClose(fn,message){
  const changed=model.edit(fn);
  closeSheet(true);
  render();
  if(changed&&message)notify(message);
}
function homeAction(){
  return bridge(model.shell.gateway==="ready"?"home":"gatewayLogin");
}

function nav(){
  const bar=$("#navigation");
  bar.replaceChildren();
  for(const [id,page] of Object.entries(pages)){
    if(id==="overview"||id==="devices"||id==="history"){
      el(bar,"h2","nav-group",{overview:"运行状态",devices:"家庭策略",history:"方案管理"}[id]);
    }
    const b=button(bar,page.title,()=>go(id),"nav-item",page.icon);
    b.dataset.tab=id;
    if(ui.page===id)b.setAttribute("aria-current","page");
    if(id==="devices"&&model.home){
      const count=Object.keys(model.draft.rows).length;
      if(count)span(b,String(count),"nav-count");
    }
  }
  const ends=$("#endpoints");ends.replaceChildren();
  const local=model.shell.local, remote=model.shell.gateway;
  for(const [name,status,ready,action] of [
    ["本机",model.mac?.core.online?"在线":local==="loading"?"连接中":local==="failed"?"重试":"未连接",model.mac?.core.online,()=>bridge(local==="failed"?"localRetry":"localConnections")],
    ["网关",model.home?.online?"在线":({idle:"连接",failed:"重试",login:"登录",connecting:"连接中",ready:"未就绪"})[remote]||"未连接",model.home?.online,homeAction]
  ]){
    const b=button(ends,"",action,"endpoint");
    span(b,"","dot "+(ready?"positive":""));
    span(b,name,"grow");span(b,status,"tiny");b.append(icon("chevron-right",13));
    labelFor(b,name+" · "+status);
  }
}
function pageTitle(){
  const head=$("#top");head.replaceChildren();
  el(head,"h1","",pages[ui.page].title);
  const actions=div(head,"inline");
  actions.id="pageTools";
  if(ui.page==="overview"){
    const label=model.loadedAt?model.loadedAt.toLocaleTimeString("zh-CN",{hour12:false}):"";
    if(label)span(actions,"更新于 "+label,"tiny muted");
  }
  const refreshButton=iconButton(head,"refresh-cw","刷新状态 (⌘R)",()=>refresh(true));
  refreshButton.id="refresh";
}
function context(){
  const box=$("#context");
  box.replaceChildren();
  if(!model.ready){
    banner(box,"未能读取本机方案。为保护原草稿，写入已暂停。","danger","重新读取",()=>refresh(true));return;
  }
  if(model.pending){
    banner(box,"上次提交的结果待核对，后续写入已暂停。","warn","核对提交",pendingDialog);return;
  }
  if(model.errors.overlay){
    banner(box,model.errors.overlay,"danger","网关面板",homeAction);return;
  }
  if(model.home&&model.stale){
    banner(box,"网关上的方案与草稿起点不同，已暂停应用。","warn","核对差异",reviewStale);
    return;
  }
  if(ui.live?.migrationRequired){
    banner(box,"网关仍有旧版兼容规则。可在历史与恢复中查看和撤销。","warn","查看",()=>go("history"));return;
  }
  if(!model.home&&["devices","groups","rules","history"].includes(ui.page)){
    banner(box,(model.errors.snapshot?model.errors.snapshot+"。":"")+"未连接网关，当前仅编辑本机草稿。","info","连接网关",homeAction);return;
  }
  if(ui.error&&ui.page!=="nodes"){
    if(model.home?.devices.policy?.enabled)banner(box,ui.error,"warn","查看白名单",()=>bridge("home",{page:"devices"}));
    else if(ui.page!=="rules"&&/域名|VPN 策略组|本机 Clash/.test(ui.error))banner(box,ui.error,"warn","检查网站规则",()=>go("rules"));
    else banner(box,ui.error,"warn");
  }
}
function bottom(){
  const footer=$("#actions");footer.replaceChildren();
  const diff=ui.plan?.diff,changed=diff?.changed;
  const enabled=!!model.home&&!model.pending&&!model.errors.overlay&&!ui.error&&!model.stale;
  if(!model.ready||(!model.dirty&&!changed&&!model.pending&&!["devices","groups","rules"].includes(ui.page))){
    footer.hidden=true;
    return;
  }
  footer.hidden=false;
  const info=div(footer,"inline tight grow");
  const label=model.pending?"提交待核对":model.dirty?"未保存草稿":changed?"已保存 · 待应用":model.db.draft?"草稿已保存":"本机草稿";
  span(info,"","dot "+(model.pending||model.dirty||changed?"caution":""));
  span(info,label,"weight");
  if(changed){
    const changes=[];
    if(diff.devices.length)changes.push(diff.devices.length+" 台设备");
    if(diff.addedDomains.length||diff.removedDomains.length||diff.orderChanged)changes.push("全家网站规则");
    span(info,changes.join(" · "),"tiny muted footer-details");
  }
  if(model.pending){button(footer,"核对提交",pendingDialog,"primary");return}
  if(ui.page==="nodes"){
    if(model.dirty)button(footer,"保存草稿",saveDraft);
    button(footer,"查看家庭草稿",()=>go("devices"),"link","chevron-right");
    return;
  }
  iconButton(footer,"undo-2","撤销上一步",()=>{model.undo();render()}).disabled=!model.undoStack.length;
  iconButton(footer,"undo-2","重做",()=>{model.undo(true);render()},"redo").disabled=!model.redoStack.length;
  const save=button(footer,"保存草稿",saveDraft);
  save.id="save";save.disabled=!model.dirty;
  const preview=button(footer,"预览变更",()=>reviewPlan(false),"primary");
  preview.id="preview";preview.disabled=!enabled||!changed;
  preview.title=ui.error||(!model.home?"连接家庭网关后可预览":!changed?"当前没有网络变更":"先校验，再确认应用到家庭网关");
}
function render(preserveScroll=true){
  const scroll=preserveScroll?main.scrollTop:0;
  const active=document.activeElement;
  const focusKey=preserveScroll&&!sheet.open&&active?.getAttribute("aria-label");
  const fromContent=main.contains(active);
  const {plan,error}=model.readPlan();
  ui.plan=plan;ui.error=error;ui.live=null;
  try{ui.live=model.current}catch(e){model.errors.overlay=e.message}
  nav();pageTitle();context();
  main.replaceChildren();
  if(model.ready)pages[ui.page].draw(main,$("#pageTools"));
  else empty(main,"方案读取失败","请确认本机数据文件可读取。","triangle-alert");
  bottom();
  main.scrollTop=scroll;
  if(focusKey&&fromContent)main.querySelector('[aria-label="'+CSS.escape(focusKey)+'"]')?.focus({preventScroll:true});
}
window.refreshConsole=()=>refresh(true);
window.resumeConsole=()=>refresh();
window.networkStateChanged=state=>{
  const before=model.shell;
  model.shell=state;
  if(state.local!==before.local||state.gateway!==before.gateway||state.endpoint!==before.endpoint){
    if(state.pane==="console")refresh();
  }
};
window.focusConsoleSearch=()=>{
  if(sheet.open)return;
  if(!main.querySelector("[data-search]"))go("devices");
  const input=main.querySelector("[data-search]");
  input?.focus();input?.select();
};
window.hasUnsavedChanges=()=>!!(model.dirty||model.writing||sheetState?.isDirty?.());
sheet.addEventListener("close",()=>{if(ui.queued&&!ui.busy&&!sheet.open){ui.queued=false;refresh()}});
document.addEventListener("keydown",e=>{
  if(sheet.open||ui.busy||!e.metaKey||e.altKey||e.ctrlKey)return;
  const key=e.key.toLowerCase();
  if(key==="s"&&!e.shiftKey){e.preventDefault();if(model.dirty&&!model.pending)saveDraft()}
  if(key==="z"&&!e.target.closest("input,textarea,[contenteditable]")){e.preventDefault();model.undo(e.shiftKey);render()}
});
