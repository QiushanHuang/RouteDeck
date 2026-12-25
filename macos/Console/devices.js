"use strict";
function identify(){
  return task(async()=>{
    if(!model.home)throw Error("请先登录家庭网关。");
    const names=await bridge("identify");
    const live=await bridge("snapshot");
    await model.acceptHome(live);
    let count=0;
    model.edit(d=>{
      for(const info of live.devices.devices){
        const row=d.rows[info.ip],detected=names[info.ip];
        if(!row||!detected||!row.mac||!same(row.mac,info.mac))continue;
        row.detected=detected;count++;
      }
    });
    render();
    return count?"已匹配 "+count+" 台设备的广播信息，可在详情中核对。":"未匹配到设备广播，可在设备详情中手动备注。";
  },"正在识别局域网设备…");
}
function addAddress(){
  let fieldIP;
  const {body}=panel("添加设备",{watchEdits:true,accept:"添加到列表",onAccept:()=>{
    const ip=fieldIP.value.trim();
    const n=ipv4(ip);
    const lan=model.home?.devices.lanCIDR;
    if(lan){
      const [start,bits]=lan.split("/");
      if(n<=ipv4(start)||n>=ipv4(start)+2**(32-Number(bits))-1)throw Error("请选择家庭网段 "+lan+" 内的设备地址。");
    }
    if(protectedAddresses.has(ip)||ip===model.home?.devices.gateway)throw Error("请勿添加主路由、NAS 或网关。");
    if(Object.hasOwn(model.draft.rows,ip))throw Error("列表中已有这台设备。");
    changeAndClose(d=>{d.rows[ip]={name:"",registered:false,mac:"",group:"",target:"",sites:[]}});
    go("devices",{query:ip});editDevice(ip);
  }});
  fieldIP=field(formBlock(body,"IPv4 地址"),"设备 IP","",null,"例如 192.0.2.36",15);
  hint(body,"添加后可填写备注。只有启用管理并应用方案，才会改变设备分流。");
  fieldIP.focus();
}
function knownDevices(){
  const list=Object.entries(model.draft.rows).map(([ip,r])=>deviceData(ip,r));
  const live=new Map((ui.live?.assignments||[]).map(a=>[a.ip,a]));
  const changes=new Set(ui.plan?.diff.devices.map(a=>a.ip)||[]);
  for(const d of list){d.live=live.get(d.ip);d.changed=changes.has(d.ip)}
  return list;
}
function renderDevices(p,tools){
  const canEdit=!model.pending;
  button(tools,"添加设备",addAddress,"","plus").disabled=!canEdit;
  const identifyButton=button(tools,"识别设备",identify,"soft","radar");
  identifyButton.disabled=!model.home||!!model.home.devices.missingDeviceAPI||!canEdit;
  identifyButton.title=model.home?"读取 Bonjour 广播以匹配名称和型号":"连接网关后识别";
  const list=knownDevices();
  const active=list.filter(x=>x.registered);
  const alerts=list.filter(x=>x.alert).length;
  const counts=div(p,"device-status inline");
  el(counts,"strong","","管理 "+active.length+" / "+list.length+" 台");
  if(ui.live)span(counts,"网关已配置 "+ui.live.assignments.length+" 台","muted");
  if(alerts)button(counts,alerts+" 台需核对",()=>{ui.filter="alerts";ui.query="";ui.group="";render()},"link warning-ink","triangle-alert");
  const pick=div(counts,"push inline");
  button(pick,"试算网站",inspectDomain,"link","route").disabled=!list.length;
  if(model.home&&!model.home.devices.deviceSites)banner(p,"当前网关暂不支持单台网站例外，可以先保存草稿。");
  const toolsRow=div(p,"toolbar");
  search(toolsRow,"查找名称、型号、IP 或 MAC",ui.query,q=>{ui.query=q;drawRows()});
  select(toolsRow,"筛选设备",[["all","全部设备"],["managed","已管理"],["live","网关已配置"],["other","未管理"],["sites","有网站例外"],["alerts","地址需核对"]],ui.filter,x=>{ui.filter=x;drawRows()});
  select(toolsRow,"筛选分组",[["","所有分组"],["~","未分组"],...entries(Object.keys(model.draft.groups))],ui.group,x=>{ui.group=x;drawRows()});
  const slot=div(p,"device-list");
  const isVisible=d=>{
    const term=ui.query.trim().toLowerCase();
    const matches=({all:true,managed:d.registered,live:!!d.live,other:!d.registered,sites:!!d.row.sites?.length,alerts:d.alert})[ui.filter];
    const group=ui.group===""||(ui.group==="~"?!d.row.group:ui.group===d.row.group);
    return group&&matches&&(!term||[d.name,d.ip,d.row.type,d.modelLabel,d.row.mac,d.current?.mac,d.row.group,d.policy.target,d.row.detected?.name].join(" ").toLowerCase().includes(term));
  };
  for(const id of ui.selected)if(!model.draft.rows[id])ui.selected.delete(id);
  function drawRows(){
    slot.replaceChildren();
    const visible=list.filter(isVisible).sort((a,b)=>Number(b.alert)-Number(a.alert)||Number(b.registered)-Number(a.registered)||Number(!!b.current?.recent)-Number(!!a.current?.recent)||ipv4(a.ip)-ipv4(b.ip));
    if(ui.selected.size){
      const batch=div(slot,"inline bulk");
      span(batch,"已选 "+ui.selected.size+" 台","weight");
      const hidden=[...ui.selected].filter(ip=>!visible.some(d=>d.ip===ip)).length;
      if(hidden)span(batch,"含已筛去 "+hidden+" 台","tiny");
      button(batch,"批量调整",()=>batchDevices([...ui.selected]),"primary push","sliders-horizontal").disabled=!canEdit;
      button(batch,"取消选择",()=>{ui.selected.clear();drawRows()},"link");
    }
    const table=div(slot,"card table");
    if(!visible.length){
      if(!list.length){
        empty(table,"暂无设备",model.home?"手动添加固定地址，或等待设备产生网络活动。":"连接网关后读取可见设备。","monitor-smartphone",model.home?"添加设备":"连接网关",model.home?addAddress:homeAction);
      }else empty(table,"没有匹配的设备","清除筛选条件后可查看全部设备。","search","清除筛选",()=>go("devices"));
      return;
    }
    const header=div(table,"device-row table-head");
    const selectedCount=visible.filter(d=>ui.selected.has(d.ip)).length;
    const all=check(header,"选择当前筛选结果",selectedCount===visible.length,checked=>{
      for(const d of visible)checked?ui.selected.add(d.ip):ui.selected.delete(d.ip);
      drawRows();
    });
    all.indeterminate=!!selectedCount&&selectedCount<visible.length;
    for(const label of ["设备 · "+visible.length,"分组","草稿出口 / 来源","网关已配置","例外",""])span(header,label);
    for(const d of visible){
      const {ip,row,policy}=d;
      const line=div(table,"device-row"+(ui.selected.has(ip)?" picked":""));
      check(line,"选择 "+d.name,ui.selected.has(ip),v=>{v?ui.selected.add(ip):ui.selected.delete(ip);drawRows()});
      const link=button(line,"",()=>editDevice(ip),"open-device");
      labelFor(link,"编辑 "+d.name+" "+ip);
      deviceName(link,d);
      span(line,row.group||"未分组","clip muted").title=row.group||"未分组";
      const source=d.alert?"身份待核对":policy.source==="rules"?"":routeSource(policy);
      const output=routeText(line,policy.target,source,"家庭规则");
      if(d.changed)output.classList.add("modified");
      if(!d.registered)output.classList.add("muted");
      if(ui.live){
        const different=d.live?.mac&&row.mac&&!same(row.mac,d.live.mac);
        routeText(line,d.live?.target,different?"MAC 不符":d.live?.sites?.length?d.live.sites.length+" 条例外":"","家庭规则");
      }else span(line,"未读取","muted tiny");
      span(line,row.sites?.length?(d.registered?String(row.sites.length):"停用"):"—","muted center");
      line.append(icon("chevron-right",16));
      line.addEventListener("click",e=>{if(!e.target.closest("input,button"))editDevice(ip)});
    }
  }
  drawRows();
}
function editDevice(ip){
  const original=model.draft.rows[ip];
  if(!original)return;
  const r=copy(original);
  r.sites ||= [];
  const {identity,current,alert,name}=deviceData(ip,r);
  const {body,extra,ok}=panel(name,{drawer:true,sub:ip+" · "+(current?.recent?"最近可见":current?"邻居缓存":"未发现"),accept:"更新草稿",isDirty:()=>!sameJSON(original,r),
    onAccept:()=>{
      r.name=r.name.trim();r.model=(r.model||"").trim();
      if(r.registered!==false){
        if(alert)throw Error("请先核对设备身份，或暂停这条旧记录。");
        if(r.sites.length>32)throw Error("单台设备最多 32 条网站例外。");
        const seen=new Set();
        for(const s of r.sites){
          s.domain=s.domain.trim().toLowerCase().replace(/[.]$/,"");
          if(!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:[.][a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(s.domain)||s.domain.length>253)
            throw Error("请输入英文域名，例如 example.com。");
          if(seen.has(s.domain))throw Error("重复的网站 "+s.domain);
          seen.add(s.domain);
        }
      }
      changeAndClose(d=>d.rows[ip]=r,"设备设置已加入草稿。");
    }});
  ok.disabled=!!model.pending;
  if(alert){
    const moved=identity.state==="moved";
    banner(body,moved?"同一 MAC 出现在 "+identity.ip+"，请先确认路由器的固定地址。":"当前 IP 的 MAC 已改变。请核对后重新登记，避免把旧策略交给另一台设备。","warn");
    if(!moved)button(body,"按新设备重新登记",()=>ask("清除旧身份和例外？","将清除本机草稿中的旧备注、分组和出口。网关现有规则在确认应用前仍保留。","重新登记",()=>{
      change(d=>d.rows[ip]={name:"",mac:current.mac,group:"",target:"",sites:[],registered:false});editDevice(ip);
    }),"soft").disabled=!!model.pending;
  }
  const meta=div(body,"identity");
  const art=div(meta,"device-icon large");art.append(icon(deviceData(ip,r).kind,22));
  const info=div(meta,"grow");
  el(info,"strong","",alert?"原登记 · "+deviceTitle(r,ip):r.detected?.name||"设备信息");
  hint(info,"MAC "+(r.mac||"未绑定")+(r.detected?.model?" · "+r.detected.model:""));
  if(current?.mac&&!same(current.mac,r.mac))hint(info,"当前 MAC "+current.mac);
  if(!r.mac&&current?.mac){
    button(meta,"记录当前 MAC",e=>{r.mac=current.mac;e.currentTarget.disabled=true;hint(info,"将记录 "+r.mac)},"soft");
  }
  const fields=div(body,"form-grid");
  field(formBlock(fields,"名称备注"),"设备备注",r.name,v=>r.name=v,r.detected?.name||"例如 客厅电视");
  select(formBlock(fields,"类型"),"设备类型",[["","自动识别"],...entries(Object.keys(iconForType))],r.type||"",v=>r.type=v);
  field(formBlock(body,"型号"),"型号",r.model,v=>r.model=v,r.detected?.model||"未广播型号，可手动填写");
  const activate=div(body,"inline section-cut");
  heading(activate,"参与设备分流","关闭后保留本机设置，仍遵循家庭网站规则。");
  const register=check(activate,"参与设备分流",r.registered!==false,v=>{r.registered=v;drawSettings()},"switch");
  if(alert&&r.registered===false)register.disabled=true;
  const details=div(body);
  function drawSettings(){
    details.replaceChildren();
    if(r.registered===false)return;
    const set=div(details,"form-grid");
    select(formBlock(set,"所属分组"),"所属分组",[["","未分组"],...entries(Object.keys(model.draft.groups))],r.group,v=>{r.group=v;drawSettings()});
    const projected={...model.draft,rows:{[ip]:r}};
    const inherit=model.draft.groups[r.group]||model.draft.defaultTarget;
    select(formBlock(set,"单台出口"),ip+" 出口",exitOptions("继承 · "+labelExit(inherit),[r.target]),r.target,v=>{r.target=v;drawSettings()});
    const policy=devicePolicy(projected,ip);
    const resolved=div(details,"resolution");
    resolved.append(icon("route",16));span(resolved,routeSource(policy));resolved.append(icon("arrow-right",14));el(resolved,"b","",labelExit(policy.target));
    const sh=div(details,"inline section-cut");
    heading(sh,"网站例外","包含子域名，优先匹配更具体的域名。");
    button(sh,"添加",()=>{
      r.sites.push({domain:"",target:"DIRECT"});drawSettings();details.querySelector(".site-row:last-child input")?.focus();
    },"soft","plus").disabled=r.sites.length>=32;
    if(policy.target==="REJECT"&&r.sites.some(s=>s.target!=="REJECT"))
      banner(details,"这些网站例外仍会放行。","warn");
    const sites=div(details);
    for(const [i,site] of r.sites.entries()){
      const line=div(sites,"inline site-row");
      field(line,"网站 "+(i+1),site.domain,v=>site.domain=v,"example.com",253);
      select(line,"网站 "+(i+1)+" 出口",exitOptions(null,[site.target]),site.target,v=>{site.target=v;drawSettings()});
      iconButton(line,"trash","删除网站 "+(i+1),()=>{r.sites.splice(i,1);drawSettings()});
    }
  }
  drawSettings();
  const binding=hint(body,"按 IPv4 匹配。请先在路由器固定此设备的地址。");
  binding.classList.add("bottom-hint");
  button(extra,"移除记录",()=>ask("移除这台设备？","移除本机备注与例外。应用后，此地址仍遵循家庭公共规则。重新发现时会显示为未管理。","移除",()=>{
    ui.selected.delete(ip);change(d=>{delete d.rows[ip]});
  },true),"link danger-ink").disabled=!!model.pending;
}
function batchDevices(ids){
  const deviceRows=ids.map(id=>deviceData(id,model.draft.rows[id]));
  let action="route", choice="", group="",enable=true;
  const affected=deviceRows.filter(d=>!d.registered);
  const {body}=panel("批量调整 "+ids.length+" 台设备",{watchEdits:true,accept:"更新草稿",onAccept:()=>{
    if(action!=="pause"&&deviceRows.some(d=>d.alert))throw Error("所选设备存在地址冲突，请先核对。");
    if(action==="route"&&!choice)throw Error("请选择要指定的出口。");
    ui.selected.clear();
    changeAndClose(d=>{
      for(const ip of ids){
        const row=d.rows[ip];
        if(action==="pause"){row.registered=false;continue}
        if(enable||action==="enable")row.registered=true;
        if(action==="route")row.target=choice;
        if(action==="inherit")row.target="";
        if(action==="group")row.group=group;
      }
    },"批量调整已加入草稿。");
  }});
  const box=div(body);
  function draw(){
    box.replaceChildren();
    select(formBlock(box,"操作"),"批量操作",[["route","指定相同出口"],["inherit","清除单台出口，恢复继承"],["group","移动分组"],["enable","参与管理"],["pause","暂停管理"]],action,v=>{action=v;draw()});
    if(action==="route")select(formBlock(box,"单台出口"),"批量出口",exitOptions("请选择出口"),choice,v=>choice=v);
    if(action==="group")select(formBlock(box,"目标分组"),"目标分组",[["","未分组"],...entries(Object.keys(model.draft.groups))],group,v=>group=v);
    if(affected.length&&!["enable","pause"].includes(action)){
      const label=el(box,"label","inline");
      check(label,"同时启用管理",enable,v=>enable=v);span(label,"同时让 "+affected.length+" 台未管理设备参与分流");
    }
    hint(box,action==="pause"?"暂停单台出口与例外，保留本机设置和家庭公共规则。":action==="group"?"保留单台出口和网站例外。单台指定优先于分组。":"保留每台设备的网站例外。");
    listPeople(box,ids);
  }
  draw();
}
function listPeople(p,ids){
  const box=div(p,"people");
  for(const ip of ids){
    const r=model.draft.rows[ip];
    const line=div(box,"inline");deviceName(line,deviceData(ip,r),{compact:true});
    span(line,labelExit(devicePolicy(model.draft,ip).target),"clip muted push");
  }
}

function renderGroups(p,tools){
  button(tools,"新建分组",()=>groupEditor(""),"primary","folder-plus").disabled=!!model.pending;
  const list=knownDevices();
  const defaultCard=div(p,"card settings-block");
  const line=div(defaultCard,"inline");
  const inheriting=list.filter(d=>d.registered&&!d.row.target&&!model.draft.groups[d.row.group]);
  heading(line,"已管理设备的默认出口","有 "+inheriting.length+" 台设备直接继承。单台指定和分组覆盖会保留。");
  select(line,"设备默认出口",exitOptions("按家庭网站规则",[model.draft.defaultTarget]),model.draft.defaultTarget,
    x=>change(d=>d.defaultTarget=x)).disabled=!!model.pending;
  const action=div(defaultCard,"inline group-quick");
  const selected=list.filter(d=>d.registered).map(d=>d.ip);
  button(action,"批量设置 "+selected.length+" 台",()=>batchDevices(selected),"link","sliders-horizontal").disabled=!selected.length||!!model.pending;
  button(action,"全部恢复继承",()=>ask("清除管理设备的出口覆盖？","将清除已管理设备的单台出口、所有分组出口和管理默认出口。网站例外、设备信息及分组关系保留。","更新草稿",()=>{
    change(d=>{
      d.defaultTarget="";
      for(const k of Object.keys(d.groups))d.groups[k]="";
      for(const r of Object.values(d.rows))if(r.registered!==false)r.target="";
    });
  }),"link").disabled=!!model.pending||(!model.draft.defaultTarget&&!Object.values(model.draft.groups).some(Boolean)&&!list.some(d=>d.registered&&d.row.target));
  const title=div(p,"inline subhead");
  heading(title,"分组出口");
  span(title,"先看网站例外，再看单台、分组和默认出口","tiny muted");
  const stack=div(p,"card group-table");
  const groups=Object.entries(model.draft.groups);
  if(!groups.length)empty(stack,"还没有分组","把使用相同网络策略的设备放进一组。","folders");
  for(const [g,choice] of groups){
    const members=list.filter(d=>d.row.group===g);
    const linked=members.filter(d=>d.registered&&!d.row.target);
    const block=div(stack,"group-row");
    const header=div(block,"inline");
    const mark=div(header,"device-icon");mark.append(icon("folders",18));
    const desc=div(header,"grow");
    el(desc,"h3","clip",g).title=g;
    hint(desc,members.length+" 台成员 · "+linked.length+" 台继承分组");
    select(header,g+" 的出口",exitOptions("继承 · "+labelExit(model.draft.defaultTarget),[choice]),choice,
      x=>change(d=>d.groups[g]=x)).disabled=!!model.pending;
    button(header,"编辑分组",()=>groupEditor(g),"","pencil").disabled=!!model.pending;
    if(members.length){
      const row=div(block,"inline members");
      for(const d of members.slice(0,4)){
        const b=button(row,d.name,()=>editDevice(d.ip),"member",d.kind);
        b.title=d.name+" · "+labelExit(d.policy.target)+" · "+routeSource(d.policy);
      }
      pageLink(row,"查看全部",()=>go("devices",{group:g}));
    }
  }
}
function groupEditor(g){
  const original=new Set(knownDevices().filter(d=>g&&d.row.group===g).map(d=>d.ip));
  const chosen=new Set(original);
  let input;
  const {body,extra}=panel(g?"编辑分组":"新建分组",{watchEdits:true,accept:"更新草稿",onAccept:()=>{
    const name=input.value.trim();
    if(!name||name==="~"||name.length>40||(name!==g&&name in model.draft.groups))throw Error("请填写不同的分组名，最多 40 个字符。");
    changeAndClose(d=>{
      const target=g?d.groups[g]:"";
      if(g!==name&&g)delete d.groups[g];
      d.groups[name]=target;
      for(const [ip,row] of Object.entries(d.rows)){
        if(chosen.has(ip)){
          row.group=name;
          if(!original.has(ip))row.registered=true;
        }else if(g&&row.group===g)row.group="";
      }
    });
  }});
  input=field(formBlock(body,"分组名称"),"分组名称",g,null,"例如 书房",40);
  hint(body,"新加入的设备将参与管理并离开原分组，保留单台出口与网站例外。移出后仍参与管理。");
  const roster=div(body,"people");
  const list=knownDevices();
  if(!list.length)hint(roster,"可以先创建分组，再添加设备。");
  for(const d of list){
    const line=el(roster,"label","inline");
    const mark=check(line,d.name,chosen.has(d.ip),v=>v?chosen.add(d.ip):chosen.delete(d.ip));
    mark.disabled=d.alert&&!original.has(d.ip);
    deviceName(line,d,{compact:true});
    span(line,d.row.group||"未分组","clip push muted");
  }
  if(g)button(extra,"删除分组",()=>ask("删除分组「"+g+"」？","其中 "+original.size+" 台设备会移到未分组，移除该组的出口覆盖。保留单台设置。","更新草稿",()=>{
    change(d=>{
      delete d.groups[g];for(const row of Object.values(d.rows))if(row.group===g)row.group="";
    });
  },true),"link danger-ink");
  input.focus();
}
function lookupDomain(rules,host){
  for(const line of rules||[]){
    const [type,domain,target]=line.split(",");
    const value=domain.toLowerCase();
    if(value===host||(type==="DOMAIN-SUFFIX"&&host.endsWith("."+value)))return {target,source:"公共域名 · "+domain};
  }
  return {target:"",source:"交由网关基础规则判断"};
}
function inspectDomain(){
  const {body}=panel("试算网站分流",{sub:"对照网关配置与本机草稿，不发送网络请求。",cancel:"关闭"});
  const list=knownDevices();
  const selected=select(formBlock(body,"设备"),"试算设备",list.map(d=>[d.ip,d.name+" · "+d.ip]),[...ui.selected][0]||list[0].ip,calculate);
  const host=field(formBlock(body,"网站域名"),"试算域名","",calculate,"例如 example.com",253);
  const result=div(body,"inspect");
  function calculate(){
    result.replaceChildren();
    const address=host.value.trim().toLowerCase().replace(/[.]$/,"");
    if(!address)return;
    if(model.home && (!model.home.online || model.home.mode==="direct" || model.home.mode==="global" || model.home.tun===false)){
      banner(result,"当前网关未处于可用的设备分流状态，以下仅为配置推演。","warn");
    }
    if(!/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(address)||/^[.0-9]+$/.test(address)||address.includes("..")){
      hint(result,"请填写英文域名，无需协议或路径。");return;
    }
    const ip=selected.value;
    for(const [title,source] of [["网关已配置",ui.live],["草稿预期",ui.plan]]){
      const line=div(result,"pair");span(line,title,"muted");
      if(!source){span(line,title==="草稿预期"&&ui.error?"待修正草稿":"未读取");continue}
      const active=source.assignments.find(a=>a.ip===ip);
      const decision=devicePolicy(title==="草稿预期"?model.draft:{rows:{[ip]:active}},ip,address);
      const match=decision.target?{target:decision.target,source:decision.source==="site"?"网站例外 · "+decision.domain:routeSource(decision)}:lookupDomain(source.domains,address);
      routeText(line,match.target,match.source,"家庭基础规则");
    }
  }
  hint(body,"只试算设备规则与公共域名。局域网直连、网关基础规则、DNS 解析和实际链路请结合网关连接记录核对。");
  host.focus();
}
