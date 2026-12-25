"use strict";
const number = n=>Number.isFinite(n)?n.toLocaleString("zh-CN"):"—";
function scopeCard(parent,label,glyph,status,online,tone){
  const card=el(parent,"section","card scope "+tone);
  const head=div(card,"inline");
  const mark=div(head,"scope-icon");mark.append(icon(glyph,21));
  el(head,"h2","grow",label);
  const badge=tag(head,status,online?"green":"neutral");
  badge.prepend(span(null,"","dot "+(online?"positive":"")));
  const content=div(card,"scope-content");
  const foot=div(card,"scope-foot");
  return {card,content,foot};
}
function pair(p,label,value){
  const row=div(p,"pair");
  span(row,label,"muted");
  span(row,value,"weight clip").title=value;
}
function pageLink(parent,title,onClick){
  const b=button(parent,title,onClick,"link");
  b.append(icon("chevron-right",14));return b;
}
function renderOverview(p){
  const {mac,home,shell,activity}=model;
  const core=mac?.core;
  const localOK=!!core?.online;
  const remoteOK=!!home?.online;
  const scopes=div(p,"scope-grid");
  const local=scopeCard(scopes,"本机 Clash","laptop",localOK?friendly(core.mode):shell.local==="loading"?"连接中":"未连接",localOK,"local");
  if(localOK){
    pair(local.content,"默认出口",friendly(core.default?.selected||"由订阅决定"));
    pair(local.content,"个人规则",friendly(core.personal?.selected||"无个人策略组"));
    const meta=div(local.content,"inline tiny muted");
    span(meta,"TUN "+(core.tun?"开启":"关闭"));
    span(meta,core.applied?"个人规则已生效":"个人规则未确认生效",core.applied?"":"warning-ink");
  }else{
    hint(local.content,shell.local==="loading"?"正在连接本机记录服务…":model.errors.mac||"本机 Clash 未连接，仍可独立管理家庭网关。");
  }
  if(shell.local==="failed")button(local.foot,"重试本机连接",()=>bridge("localRetry"),"soft");
  else pageLink(local.foot,"本机规则",()=>bridge("local"));
  if(localOK)pageLink(local.foot,"切换节点",()=>go("nodes",{nodeScope:"mac"}));
  const phase=shell.gateway;
  const remote=scopeCard(scopes,"家庭网关","router",remoteOK?friendly(home.mode||home.devices.mode):({login:"待登录",connecting:"连接中",failed:"连接失败",ready:"未就绪"})[phase]||"未连接",remoteOK,"home");
  if(home){
    const primary=home.groups.find(g=>g.type==="Selector");
    if(primary)pair(remote.content,primary.name,friendly(primary.now));
    else if(!home.online)hint(remote.content,"网关内核离线，以下是缓存记录。");
    const devices=home.devices.devices;
    pair(remote.content,"设备记录",devices.length+" 台 · "+devices.filter(d=>d.recent).length+" 台最近可见");
    const meta=div(remote.content,"inline tiny muted");
    span(meta,"TUN "+(home.tun===true?"开启":home.tun===false?"关闭":"未知"));
    span(meta,(ui.live?.assignments.length??"—")+" 台单独分流");
    if(home.managerVersion)span(meta,"v"+home.managerVersion);
    pageLink(remote.foot,"网关连接",()=>bridge("home",{page:"connections"}));
    if(remoteOK)pageLink(remote.foot,"切换节点",()=>go("nodes",{nodeScope:"home"}));
  }else{
    const msg=({failed:"管理连接中断。请重新连接，或检查网关管理服务。",connecting:"正在连接家庭网络…",login:"请先完成网关登录，再返回查看设备和规则。"})[phase];
    el(remote.content,"p","explanation",model.errors.snapshot||msg||"连接后查看家庭设备与策略。已应用的规则由网关独立执行。");
    button(remote.foot,phase==="login"?"继续登录":phase==="failed"?"重新连接":"连接家庭网关",homeAction,"primary","link-2").disabled=phase==="connecting";
  }
  if(home&&core?.tun&&home.tun){
    banner(p,"本机和家庭网关均开启 TUN。若本机流量经过家庭网关，请核对是否重复代理。","warn","查看设备",()=>go("devices",{query:shell.localIP||""}));
  }
  const activityCard=div(p,"card activity");
  const head=div(activityCard,"inline");
  heading(head,"本机连接");
  span(head,"最近 1 小时","muted tiny");
  pageLink(head,"打开看板",()=>bridge("localConnections"));
  if(activity&&Number.isFinite(activity.events)){
    if(activity.recording===false)hint(activityCard,"当前采集已停止，下面显示之前的记录。");
    const area=div(activityCard,"activity-detail");
    const counts=div(area,"inline counts");
    metric(counts,number(activity.events),"连接事件");
    metric(counts,number(activity.targets),"不同目标");
    const dist=div(area,"grow distribution");
    const bar=div(dist,"bar");
    const legend=div(dist,"legend");
    for(const [id,label] of [["direct","直连"],["vpn","代理"],["other","其他"],["failed","失败"]]){
      if(activity[id]>0){
        const part=div(bar,id);part.style.flexGrow=activity[id];part.title=label+" "+activity[id];
      }
      const key=div(legend,"inline tight");span(key,"","dot "+id);span(key,label+" "+number(activity[id]));
    }
  }else hint(activityCard,model.errors.macActivity||"记录服务连接后，将显示直连、代理及失败事件的分布。");
  const table=div(p,"card live-card");
  const top=div(table,"inline section-title");
  heading(top,ui.live&&ui.live.assignments.length?"网关当前方案":"家庭策略");
  if(ui.live?.domains.length)span(top,ui.live.domains.length+" 条公共域名","tiny muted");
  pageLink(top,"管理设备",()=>go("devices"));
  if(ui.live?.assignments.length){
    for(const a of ui.live.assignments.slice(0,4)){
      const row=model.draft.rows[a.ip];
      const info=deviceData(a.ip,row||{mac:a.mac});
      const line=button(table,"",()=>{go("devices",{query:a.ip});if(row)editDevice(a.ip)},"summary-device");
      if(a.mac&&row?.mac&&!same(a.mac,row.mac))info.name="待核对设备";
      deviceName(line,info,{compact:true});
      routeText(line,a.target);
      span(line,a.sites.length?a.sites.length+" 条网站例外":"无例外","tiny muted");
      line.append(icon("chevron-right"));
    }
    if(ui.live.assignments.length>4)pageLink(div(table,"more"),"查看全部 "+ui.live.assignments.length+" 台",()=>go("devices",{filter:"live"}));
  }else{
    const links=div(table,"shortcuts");
    for(const [id,glyph,title,body] of [["groups","folders","按组管理","共用一个出口"],["rules","globe","网站规则","查看与同步域名"],["history","rotate-ccw-clock","历史与恢复","查阅已应用方案"]]){
      const b=button(links,"",()=>go(id),"shortcut");
      b.append(icon(glyph,19));
      const label=div(b,"grow");span(label,title,"weight");hint(label,body);
      b.append(icon("chevron-right",14));
    }
  }
}
