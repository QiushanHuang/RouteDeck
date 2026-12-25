"use strict";

function renderNodes(p,tools){
  const {home,mac}=model;
  const scope=ui.nodeScope ||= mac?.core.online?"mac":home?"home":"mac";
  const local=scope!=="home",family=scope!=="mac";
  if(family&&home)button(tools,"网关订阅",()=>bridge("home",{page:"subscriptions"}),"","arrow-up-right");
  const header=div(p,"inline wrapping");
  segments(header,"控制范围",[["mac","仅本机"],["home","仅家庭网关"],["both","两端一起"]],scope,chosen=>{
    ui.nodeScope=chosen;ui.query="";ui.nodeChoice="";ui.switchResult=null;render(false);
  });
  tag(header,"确认后立即切换","amber","clock-3");
  if(ui.switchResult)banner(p,ui.switchResult.message,ui.switchResult.ok?"info":"warn","关闭",()=>{ui.switchResult=null;render()});
  const controls=div(p,"selector-grid");
  const groupList=(home?.groups||[]).filter(g=>g.type==="Selector"&&availableGroups().includes(g.name));
  const localGroups=["personal","default"].filter(k=>mac?.core[k]?.select);
  if(!localGroups.includes(ui.macGroup))ui.macGroup=localGroups[0]||"personal";
  if(!groupList.some(g=>g.name===ui.nodeGroup))ui.nodeGroup=groupList[0]?.name||"";
  const chosenGroup=groupList.find(g=>g.name===ui.nodeGroup);
  const localGroup=mac?.core[ui.macGroup];
  function switchGroup(key,choice){ui[key]=choice;ui.nodeChoice="";ui.query="";ui.switchResult=null;render()}
  function groupControl(title,glyph,items,key,current){
    const c=div(controls,"card node-control");
    const head=div(c,"inline");head.append(icon(glyph,18));el(head,"h3","grow",title);
    select(head,title+"策略组",items,ui[key],v=>switchGroup(key,v)).disabled=!items.length;
    const summary=div(c,"inline");
    span(summary,"当前选择","muted tiny");span(summary,friendly(current),"weight clip").title=current||"";
    return c;
  }
  if(local){
    const control=groupControl("本机 Clash","laptop",localGroups.map(k=>[k,k==="personal"?mac.core[k].name:"默认 · "+mac.core[k].name]),"macGroup",localGroup?.selected);
    if(!localGroups.length)pageLink(control,"检查本机规则",()=>bridge("local"));
  }
  if(family){
    const control=groupControl("家庭网关","router",entries(groupList.map(g=>g.name)),"nodeGroup",chosenGroup?.now);
    if(!home)button(control,"连接家庭网关",homeAction,"soft","link-2");
  }
  const request={scope,group:ui.nodeGroup,local:ui.macGroup,home,mac};
  const choices=NodeControl.options(request);
  if(!choices.length){
    let reason=scope==="both"?"没有两端同名的节点，请检查订阅和选择的策略组。":"请选择有可用节点的策略组。";
    try{NodeControl.prepare({...request,name:""})}catch(e){if(!e.message.startsWith("目标已不在"))reason=e.message}
    empty(p,"当前无法切换",reason,"unplug");
    return;
  }
  if(scope==="both")hint(p,"仅显示两端同名的候选。请核对订阅来源，切换只改变所选策略组。");
  const toolsRow=div(p,"toolbar");
  search(toolsRow,"按名称查找节点",ui.query,q=>{ui.query=q;draw()});
  const count=span(toolsRow,"","muted tiny");
  const next=button(toolsRow,"确认切换…",()=>chooseNode(NodeControl.prepare({...request,name:ui.nodeChoice})),"primary push","arrow-right-left");
  const list=div(p,"node-grid");
  function draw(){
    const filtered=choices.filter(n=>n.toLowerCase().includes(ui.query.trim().toLowerCase()));
    count.textContent=filtered.length+" 个可选";
    if(!filtered.includes(ui.nodeChoice))ui.nodeChoice="";
    next.disabled=!ui.nodeChoice||!!model.pending||!NodeControl.prepare({...request,name:ui.nodeChoice}).changed;
    list.replaceChildren();
    if(!filtered.length)empty(list,"没有匹配的节点","请更换关键词。","search");
    for(const name of filtered){
      const selected=ui.nodeChoice===name;
      const a=local&&localGroup?.selected===name,b=family&&chosenGroup?.now===name;
      const item=button(list,"",()=>{
        ui.nodeChoice=name;draw();
        list.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
      },"choice"+(selected?" chosen":""));
      item.setAttribute("aria-pressed",String(selected));
      item.append(icon(selected?"circle-check":"globe",17));
      span(item,friendly(name),"grow clip weight").title=name;
      if(a||b)tag(item,scope!=="both"?"当前":a&&b?"两端":a?"本机":"家庭","green");
    }
  }
  draw();
}
function chooseNode(plan){
  const confirm=()=>{
    return task(async()=>{
      ui.switchResult=await NodeControl.execute(bridge,plan);
      ui.nodeChoice="";
      await model.update();
      render(false);
    },"正在切换并核对策略组…");
  };
  ask("切换到「"+friendly(plan.name)+"」？",body=>{
    for(const [name,side] of [["本机",plan.mac],["家庭网关",plan.home]]){
      if(side)pair(body,name+" · "+side.group,friendly(side.from)+" → "+friendly(plan.name));
    }
    if(plan.home)hint(body,"家庭网关中使用该策略组的所有设备都可能受到影响，包括由基础规则选中的设备。");
    if(plan.scope==="both")hint(body,"先切换家庭网关，再切换本机。若有一端未能确认，面板将分别列出结果。");
    hint(body,"节点选择会立即执行，独立于未应用的家庭草稿。");
  },"立即切换",confirm);
}

function renderRules(p,tools){
  const {draft,mac,home}=model;
  const mode=draft.mode,source=["all","custom"].includes(mode);
  const frozen=mode==="snapshot";
  const incoming=mac?.rules||[];
  const current=ui.live?.domains||[];
  const allows=r=>r.kind!=="process"&&r.enabled;
  const key=r=>(r.kind==="suffix"?"DOMAIN-SUFFIX":"DOMAIN")+","+r.value;
  const chosen=new Set(draft.include||incoming.filter(r=>allows(r)&&!draft.skip.includes(key(r))).map(key));
  const included=r=>allows(r)&&(mode==="all"||(mode==="custom"&&chosen.has(key(r))));
  const modes=[["keep","保留网关现状"],["all","从本机导入全部"],["custom","从本机按需导入"],["independent","移除已导入规则"]];
  if(frozen)modes.push(["snapshot","历史版本"]);
  if(home)button(tools,"网关基础规则",()=>bridge("home",{page:"rules"}),"","arrow-up-right");
  button(tools,"本机规则",()=>bridge("local"),"","arrow-up-right");
  const config=div(p,"card settings-block");
  const headingRow=div(config,"inline wrapping");
  heading(headingRow,"公共域名",ui.live?"网关现有 "+current.length+" 条 · 另保留 "+home.rules.rules.length+" 条基础规则":"需连接网关以核对当前规则");
  select(headingRow,"公共域名模式",modes,mode,v=>{
    ui.ruleFilter="all";ui.query="";
    change(d=>{
      if(v==="custom"&&mode!=="custom"){
        const prior=new Set(current.map(line=>line.split(",").slice(0,2).join(",")));
        if(mode==="all")d.include=incoming.filter(allows).map(key);
        else if(!d.include)d.include=incoming.filter(r=>allows(r)&&prior.has(key(r))).map(key);
      }
      d.mode=v;
    });
  }).disabled=!!model.pending;
  const notes={
    keep:"仅调整设备时，保持当前家庭域名不变。",
    all:"把本机已启用的域名复制到家庭网关，替换上次导入的域名。进程规则只留在本机。",
    custom:"只复制勾选的域名，替换上次导入的域名。未勾选的本机规则不受影响。",
    independent:"应用后移除本面板导入的公共域名，保留设备设置和家庭基础规则。",
    snapshot:"载入历史记录中的域名和出口，不读取本机当前规则。"
  };
  hint(config,notes[mode]);
  if(source){
    const bar=div(config,"inline wrapping");
    span(bar,"本机 VPN 对应");
    select(bar,"家庭 VPN 策略组",[["","选择家庭策略组"],...entries(availableGroups())],draft.vpn,x=>change(d=>d.vpn=x)).disabled=!!model.pending;
    span(bar,"将导入 "+incoming.filter(included).length+" 条","muted tiny");
    if(!incoming.some(r=>included(r)&&r.route==="vpn"))bar.querySelector("select").disabled=true;
  }
  if(mode!=="keep")banner(p,"公共域名影响所有按网站分流的设备，包括未登记设备。单台例外和指定出口优先。","info");
  const tableData=source?incoming.map(r=>({key:key(r),name:r.value,rule:r,label:r.label,kind:r.kind==="process"?"进程":r.kind==="domain"?"精确":"后缀",target:r.route==="direct"?"DIRECT":draft.vpn,active:included(r)})):
    (frozen?draft.domains:current).map(line=>{const [kind,name,target]=line.split(",");return {name,kind:kind==="DOMAIN"?"精确":"后缀",target,active:mode!=="independent"}});
  if(!tableData.length){
    const need=source?"本机":!home?"网关":null;
    empty(p,need?"未读取到"+need+"规则":"当前没有导入的公共域名",need?"连接后可查看可用规则。":"可从上方选择导入范围，或仅使用原有家庭规则。","globe",need?"打开"+need:undefined,source?()=>bridge("local"):homeAction);
    return;
  }
  const line=div(p,"toolbar");
  search(line,"搜索域名或标签",ui.query,q=>{ui.query=q;draw()});
  if(source)select(line,"导入状态",[["all","全部规则"],["checked","将导入"],["local","仅本机"]],ui.ruleFilter,v=>{ui.ruleFilter=v;draw()});
  const amount=span(line,"","tiny muted");
  if(mode==="custom"){
    button(line,"全选当前结果",()=>batch(true),"link push").disabled=!!model.pending;
    button(line,"取消勾选",()=>batch(false),"link").disabled=!!model.pending;
  }
  const table=div(p,"card table");
  let visible=[];
  function batch(on){
    const keys=visible.filter(r=>allows(r.rule)).map(r=>r.key);
    change(d=>{for(const k of keys)on?chosen.add(k):chosen.delete(k);d.include=[...chosen]});
  }
  function draw(){
    table.replaceChildren();
    visible=tableData.filter(r=>{
      const filter=!source||ui.ruleFilter==="all"||(ui.ruleFilter==="checked"&&r.active)||(ui.ruleFilter==="local"&&!r.active);
      return filter&&[r.name,r.label,r.target].join(" ").toLowerCase().includes(ui.query.trim().toLowerCase());
    });
    amount.textContent=visible.length+" 条";
    if(!visible.length){empty(table,"没有匹配的规则","","search");return}
    const title=div(table,"rule-row table-head");
    for(const t of ["","域名 / 进程","匹配方式","家庭出口"])span(title,t);
    for(const r of visible){
      const row=el(table,"label","rule-row");
      if(source){
        const mark=check(row,"导入 "+r.name,r.active,v=>{
          if(v)chosen.add(r.key);else chosen.delete(r.key);
          change(d=>d.include=[...chosen]);
        });
        mark.disabled=mode!=="custom"||!allows(r.rule)||!!model.pending;
      }else row.append(icon("globe",14));
      routeText(row,r.name,r.label);
      span(row,r.kind,"muted");
      if(!r.active)span(row,source?"仅本机":"将移除","muted");
      else span(row,labelExit(r.target,"请选择策略组"),"clip weight").title=r.target;
    }
  }
  draw();
}
