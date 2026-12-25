"use strict";

// The persisted plan is an overlay. Gateway base rules are never imported as
// assignments or overwritten just because another Mac opened the console.
const privateRanges = ["10.0.0.0/8","172.16.0.0/12","192.168.0.0/16","127.0.0.0/8","169.254.0.0/16","224.0.0.0/4"];
const localRoutes = privateRanges.map(cidr=>"IP-CIDR,"+cidr+",DIRECT,no-resolve");
const protectedAddresses = new Set();
const sameLines = (a,b)=>a.length===b.length && a.every((v,i)=>v===b[i]);
const policyCopy = value=>JSON.parse(JSON.stringify(value));
const policyDomain = value=>String(value??"").trim().toLowerCase().replace(/[.]$/,"");
const policyMAC = value=>String(value||"").toLowerCase();

function ipv4(ip){
  if(typeof ip!=="string"||!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw Error("无效地址 "+ip);
  return ip.split(".").reduce((n,x)=>{
    if(+x>255 || String(+x)!==x) throw Error("无效地址 "+ip);
    return n*256+Number(x);
  },0);
}

// An unmanaged device still follows gateway-wide website rules. An empty
// target means no blanket source-IP rule; it does not mean DIRECT.
function devicePolicy(draft,ip,domain=""){
  const row=draft?.rows?.[ip];
  const group=row?.group||"";
  const chosen=(source,target="",domain="")=>({source,target,group,domain});
  if(!row||row.registered===false)return chosen("unmanaged");
  const host=policyDomain(domain);
  if(host){
    let best="";
    let winner;
    for(const site of row.sites||[]){
      const suffix=policyDomain(site.domain);
      if(suffix.length>best.length&&(host===suffix||host.endsWith("."+suffix))){
        best=suffix;
        winner=site.target;
      }
    }
    if(best)return chosen("site",winner,best);
  }
  if(row.target)return chosen("device",row.target);
  if(group&&Object.hasOwn(draft.groups||{},group)&&draft.groups[group])return chosen("group",draft.groups[group]);
  if(draft.defaultTarget)return chosen("default",draft.defaultTarget);
  return chosen("rules");
}

function deviceIdentity(home,ip,row){
  const devices=home?.devices?.devices||[];
  const expected=policyMAC(row?.mac);
  const here=devices.find(d=>d.ip===ip);
  const current=policyMAC(here?.mac);
  if(!expected)return {state:"unbound",ip,mac:current};
  if(current&&expected!==current)return {state:"changed",ip,mac:current};
  const other=devices.find(d=>d.ip!==ip&&policyMAC(d.mac)===expected&&(!here||(!here.recent&&d.recent)));
  if(other)return {state:"moved",ip:other.ip,mac:expected};
  return {state:current?"match":"offline",ip,mac:current};
}

function baseRules(home,record){
  const {rules}=home.rules;
  const prefix=record?.prefix||[];
  if(!prefix.length)return rules.slice();
  if(!Array.isArray(prefix)||!prefix.every((r,i)=>rules[i]===r)){
    throw Error("已管理的兼容规则发生外部变更，请先核对网关历史版本。");
  }
  return rules.slice(prefix.length);
}

function planPrefix(assignments,domains){
  const routes=assignments.flatMap(({ip,target,sites})=>[
    ...sites.map(s=>"AND,((SRC-IP-CIDR,"+ip+"/32),(DOMAIN-SUFFIX,"+s.domain+")),"+s.target),
    ...(target?["SRC-IP-CIDR,"+ip+"/32,"+target]:[])
  ]);
  return [...(routes.length?localRoutes:[]),...routes,...domains];
}

function canonicalAssignment(a){
  return {
    ip:a.ip,target:a.target||"",mac:policyMAC(a.mac),
    sites:(a.sites||[]).map(s=>({domain:s.domain,target:s.target})),
  };
}

function nativeOverlay(plan){
  const assignments=(plan.assignments||[]).map(canonicalAssignment);
  const domains=(plan.domains||[]).slice();
  const prefix=planPrefix(assignments,domains);
  if((plan.prefix&&!sameLines(prefix,plan.prefix))||new Set(assignments.map(a=>a.ip)).size!==assignments.length){
    throw Error("网关的设备记录与实际规则不一致，请先检查网关配置。");
  }
  return {assignments,domains,prefix};
}

function legacyOverlay(prefix){
  // Decode only our exact, locally recorded prefix, never a look-alike from
  // the user's base list. Older releases stored no MAC or site exceptions.
  const assignments=[],domains=[];
  for(const line of prefix){
    const source=/^SRC-IP-CIDR,([0-9.]+)\/32,([^,]+)$/.exec(line);
    if(source)assignments.push({ip:source[1],target:source[2],mac:"",sites:[]});
    else if(/^DOMAIN(?:-SUFFIX)?,[^,]+,[^,]+$/.test(line))domains.push(line);
  }
  if(!sameLines(planPrefix(assignments,domains),prefix)){
    throw Error("本机记录的兼容规则无法完整识别，请先核对历史版本。");
  }
  return {prefix:prefix.slice(),assignments,domains};
}

function gatewayPlan(home,record){
  const h=home.rules;
  const legacy=!Object.hasOwn(h,"plan");
  if(record?.prefix?.length){
    baseRules(home,record);
    // A modern server still treats an older client's prefix as base rules.
    // Remove that prefix separately through the old API before using /plan.
    const result={...legacyOverlay(record.prefix),legacy:true,migrationRequired:!legacy};
    if(!legacy)result.protectedPlan=nativeOverlay(h.plan);
    return result;
  }
  const overlay=legacy?legacyOverlay([]):nativeOverlay(h.plan);
  return {...overlay,legacy,migrationRequired:false};
}

// Exact, JSON-safe comparison of the managed overlay, independent of unrelated
// revision changes. The actual apply endpoint still requires a fresh revision.
function gatewayFingerprint(home,record){
  const p=gatewayPlan(home,record);
  return JSON.stringify([p.legacy,p.assignments,p.domains,p.protectedPlan||null]);
}

function draftFromGateway(home,previous={},record){
  const current=gatewayPlan(home,record);
  const prior=previous?.rows||{};
  const draft={...policyCopy(previous||{}),rows:{},mode:"keep",groups:{...previous?.groups},
    defaultTarget:previous?.defaultTarget||"",skip:[...(previous?.skip||[])],vpn:previous?.vpn||"",
    gatewayFingerprint:gatewayFingerprint(home,record)};
  const observed=home.devices?.devices||[];
  // The gateway stores the effective assignment only. Keep group inheritance
  // when it reproduces that assignment; drop stale defaults where an active
  // site-only exception otherwise gains an unintended catch-all.
  for(const a of current.assignments){
    const old=prior[a.ip];
    const changed=old?.mac&&a.mac&&policyMAC(old.mac)!==a.mac;
    const row=changed?{}:policyCopy(old||{});
    draft.rows[a.ip]={name:"",group:"",...row,registered:true,target:"",
      mac:current.legacy?row.mac||"":a.mac,sites:a.sites};
    if(!a.target){
      draft.defaultTarget="";
      if(row.group&&Object.hasOwn(draft.groups,row.group))draft.groups[row.group]="";
    }
  }
  for(const a of current.assignments){
    const row=draft.rows[a.ip];
    if(prior[a.ip]?.target===a.target||devicePolicy(draft,a.ip).target!==a.target)row.target=a.target;
  }
  for(const [ip,old] of Object.entries(prior)){
    if(Object.hasOwn(draft.rows,ip))continue;
    const passive=old.registered!==false&&!devicePolicy(previous,ip).target&&!old.sites?.length;
    draft.rows[ip]={...policyCopy(old),registered:passive,target:"",sites:[]};
  }
  for(const d of observed){
    if(protectedAddresses.has(d.ip)||d.ip===home.devices.gateway||Object.hasOwn(draft.rows,d.ip))continue;
    draft.rows[d.ip]={mac:d.mac||"",name:"",group:"",target:"",sites:[],registered:false};
  }
  return draft;
}

// Freeze server-confirmed content, not the local rule-selection recipe. The
// restore action binds a new revision baseline when it loads this draft.
function frozenDraft(home,draft,record){
  const frozen=draftFromGateway(home,draft,record);
  frozen.mode="snapshot";
  frozen.domains=gatewayPlan(home,record).domains;
  delete frozen.gatewayFingerprint;
  return frozen;
}

function siteRules(ip,row,allowed,supported){
  const sites=(row.sites||[]).map(s=>({domain:policyDomain(s.domain),target:s.target}));
  if(sites.length&&!supported)throw Error("逐设备网站分流需要升级家庭网关服务。可先保存草稿。");
  if(sites.length>32)throw Error(ip+" 最多设置 32 条网站规则");
  const seen=new Set();
  for(const {domain,target} of sites){
    if(domain.length>253||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:[.][a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(domain)){
      throw Error(ip+" 请填写英文域名，例如 example.com");
    }
    if(seen.has(domain))throw Error(ip+" 网站重复 "+domain);
    seen.add(domain);
    if(!allowed.has(target)||target.includes(","))throw Error(ip+" 网站出口已不可用");
  }
  return sites.sort((a,b)=>b.domain.length-a.domain.length);
}

function compileDevices(home,draft,legacy,warnings){
  const {devices:d,rules:h}=home;
  const allowed=new Set([...h.targets,...(legacy?[]:home.nodes||[])]);
  const [network,bits]=String(d.lanCIDR).split("/");
  if(!/^\d+$/.test(bits)||+bits>30)throw Error("网关没有提供可用的家庭网段。");
  const start=ipv4(network),end=start+2**(32-Number(bits))-1;
  const assignments=[];
  const bound=new Map();
  let routeCount=0;
  for(const [ip,row] of Object.entries(draft.rows)){
    if(row.registered===false)continue;
    const {target}=devicePolicy(draft,ip);
    const sites=siteRules(ip,row,allowed,d.deviceSites&&!legacy);
    if(!target&&!sites.length)continue;
    if(protectedAddresses.has(ip))throw Error("请勿覆盖受保护的固定地址");
    if(ipv4(ip)<=start||ipv4(ip)>=end||ip===d.gateway)throw Error("设备不在可用网段内 "+ip);
    if(target&&(!allowed.has(target)||target.includes(",")))throw Error("出口已不可用 "+target);
    const identity=deviceIdentity(home,ip,row);
    if(identity.state==="changed")throw Error(ip+" 的 MAC 地址发生变化，请重新确认设备。");
    if(identity.state==="moved")throw Error(ip+" 的设备现在位于 "+identity.ip+"，请先核对固定地址。");
    if(identity.state==="offline")warnings.push(ip+" 未在邻居表中发现，请确认地址仍属于这台设备。");
    if(identity.state==="unbound"){
      const observed=identity.mac?"当前 MAC 为 "+identity.mac:"当前设备未发现";
      warnings.push(ip+" 尚未绑定设备，"+observed+"，规则只按 IP 生效。");
    }
    const mac=policyMAC(row.mac);
    if(mac){
      if(bound.has(mac))throw Error(ip+" 与 "+bound.get(mac)+" 使用相同的 MAC 地址，请先核对。");
      bound.set(mac,ip);
    }
    routeCount+=sites.length+(target?1:0);
    assignments.push({ip,target,mac,sites});
  }
  if(assignments.length>128)throw Error("单次最多管理 128 台设备");
  if(routeCount>2000)throw Error("设备规则总数超过 2000 条，请减少网站例外。");
  return assignments;
}

function compileDomains(home,mac,draft,current){
  const mode=draft.mode||"keep";
  if(mode==="keep")return current.domains.slice();
  if(mode==="independent")return [];
  if(mode==="snapshot"){
    if(!Array.isArray(draft.domains)||draft.domains.length>500)throw Error("历史公共域名清单无效，最多 500 条。");
    return draft.domains.map((line,i)=>{
      const error="历史公共规则第 "+(i+1)+" 条的格式无效。";
      if(typeof line!=="string"||line.length>1024||/[\x00-\x1f\x7f]/.test(line))throw Error(error);
      const parts=line.split(",");
      const [kind,domain,target]=parts;
      if(parts.length!==3||!["DOMAIN","DOMAIN-SUFFIX"].includes(kind)||!domain||
         domain.length>253||!domain.split(".").every(label=>/^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i.test(label))||
         !target||target!==target.trim())throw Error(error);
      if(!home.rules.targets.includes(target))throw Error("历史公共规则中的策略组已不可用 "+target);
      return line;
    });
  }
  if(!["all","custom"].includes(mode))throw Error("请选择有效的域名同步方式。");
  if(!mac?.installed||!mac.writable)throw Error("请先在本机 Clash 安装并保存分流规则。");
  const domains=[];
  for(const rule of mac.rules){
    if(!rule.enabled||rule.kind==="process")continue;
    const key=(rule.kind==="suffix"?"DOMAIN-SUFFIX":"DOMAIN")+","+rule.value;
    // 3.x stored exclusions. New drafts list the selected domains explicitly,
    // so later additions to the local subscription cannot broaden an import.
    if(mode==="custom"&&(Array.isArray(draft.include)?!draft.include.includes(key):draft.skip?.includes(key)))continue;
    const target=rule.route==="direct"?"DIRECT":draft.vpn;
    if(!home.rules.targets.includes(target)||target==="REJECT"||(rule.route==="vpn"&&target==="DIRECT")){
      throw Error("请选择家庭 VPN 策略组");
    }
    domains.push(key+","+target);
  }
  if(!domains.length&&current.domains.length)throw Error("没有可导入的域名。若要移除公共规则，请明确选择移除已导入规则。");
  if(domains.length>500)throw Error("公共域名规则最多 500 条。");
  return domains;
}

function overlayDiff(prior,assignments,domains,legacy){
  const existing=new Map(prior.assignments.map(a=>[a.ip,a]));
  const proposed=new Map(assignments.map(a=>[a.ip,a]));
  const devices=[];
  for(const ip of new Set([...existing.keys(),...proposed.keys()])){
    const before=existing.get(ip)||null,after=proposed.get(ip)||null;
    const comparable=a=>JSON.stringify(a&&legacy?{...a,mac:""}:a);
    if(comparable(before)!==comparable(after))devices.push({ip,before,after});
  }
  const oldSet=new Set(prior.domains),newSet=new Set(domains);
  const addedDomains=domains.filter(s=>!oldSet.has(s));
  const removedDomains=prior.domains.filter(s=>!newSet.has(s));
  const orderChanged=!sameLines(prior.domains.filter(s=>newSet.has(s)),domains.filter(s=>oldSet.has(s)));
  return {changed:devices.length>0||!sameLines(domains,prior.domains),devices,addedDomains,removedDomains,orderChanged};
}

// Index the first rule per key instead of scanning up to 5,000 base rules
// for each of 500 imported domains on every UI edit.
function compareDomainRules(base,domains,conflicts,warnings){
  if(!domains.length)return;
  const existing=new Map(),suffixes=new Map();
  for(const line of base){
    if(!/^DOMAIN(?:-SUFFIX)?,/i.test(line))continue;
    const [kind,name,target]=line.split(",");
    const domain=policyDomain(name);
    const key=kind.toUpperCase()+","+domain;
    if(!existing.has(key))existing.set(key,{domain,line,target});
  }
  for(const line of domains){
    const [kind,name,target]=line.split(",");
    const domain=policyDomain(name);
    const old=existing.get(kind+","+domain);
    if(old&&old.target!==target)conflicts.push(old.line+" → "+target);
    if(kind==="DOMAIN-SUFFIX"&&!suffixes.has(domain))suffixes.set(domain,target);
  }
  if(!suffixes.size)return;
  const shadowed=[];
  for(const {domain,target} of existing.values()){
    // A broader shared suffix now appears ahead of a narrower base rule.
    let parent=domain;
    while(parent.includes(".")){
      parent=parent.slice(parent.indexOf(".")+1);
      if(suffixes.has(parent)&&suffixes.get(parent)!==target){
        shadowed.push(domain);
        break;
      }
    }
  }
  if(shadowed.length){
    warnings.push("公共后缀可能优先于 "+shadowed.length+" 条更具体的家庭规则，例如 "+shadowed.slice(0,3).join("、")+"。");
  }
}

function buildPlan(home,mac,draft,record,{clear=false}={}){
  if(!home?.rules||!home?.devices)throw Error("请先连接家庭网关。");
  const {devices:d,rules:h}=home;
  const current=gatewayPlan(home,record);
  const {legacy,migrationRequired}=current;
  const base=baseRules(home,record);
  if(migrationRequired&&!clear)throw Error("请先撤销旧版兼容规则，再应用新的设备方案。");
  if(d.missingDeviceAPI)throw Error("网关没有设备接口。请使用配套的 HomeGateway 1.3 服务。");
  if(d.policy?.enabled)throw Error("旧设备白名单仍在运行，请先在家庭网关核对并关闭白名单。");
  const ruleMode=[home.mode,h.mode,d.mode].every(mode=>!mode||String(mode).toLowerCase()==="rule");
  if(!home.online||(!clear&&(!d.supported||home.tun===false||!ruleMode)))throw Error("需要在线的 TUN 网关，并启用规则模式。");
  if([d.revision,home.stateRevision].some(r=>r&&r!==h.revision))throw Error("网关正在更新，请刷新后再预览。");
  if(!clear&&draft.gatewayFingerprint&&draft.gatewayFingerprint!==gatewayFingerprint(home,record)){
    throw Error("网关方案已被其他操作更改，请先载入网关方案或核对差异。");
  }
  const warnings=[],conflicts=[];
  const assignments=clear?[]:compileDevices(home,draft,legacy,warnings);
  if(!clear&&!draft.gatewayFingerprint&&current.assignments.some(a=>!assignments.some(b=>b.ip===a.ip))){
    throw Error("本机草稿缺少已部署的设备，请先载入网关方案再编辑。");
  }
  const domains=clear?[]:compileDomains(home,mac,draft,current);
  const diff=overlayDiff(current,assignments,domains,legacy);
  if(!clear&&!draft.gatewayFingerprint&&draft.mode==="independent"&&diff.removedDomains.length){
    throw Error("本机草稿没有记录这些网关规则，请先载入网关方案再编辑。");
  }
  compareDomainRules(base,domains,conflicts,warnings);
  const prefix=planPrefix(assignments,domains);
  if(legacy&&prefix.length+base.length>5000)throw Error("兼容模式下网关规则总数不能超过 5000 条。");
  const revision=h.revision;
  const requiresMac=!clear&&["all","custom"].includes(draft.mode);
  return {legacy,migrationRequired,prefix,conflicts,base,assignments,domains,diff,warnings,requiresMac,
    ...(migrationRequired?{protectedPlan:current.protectedPlan}:{}),
    payload:legacy?{revision,rules:prefix.concat(base)}:{revision,plan:{assignments,domains}}};
}

function planMatches(home,plan){
  if(!home?.rules||!plan||!Array.isArray(plan.prefix))return false;
  const h=home.rules;
  // A receipt may have travelled through Swift's JSON encoder and a restart.
  // Compare normalized assignments, not the serialized order of object keys.
  try{
    if(plan.legacy){
      const expected=plan.payload?.rules||plan.prefix.concat(plan.base||[]);
      if(!sameLines(h.rules,expected))return false;
      if(plan.protectedPlan){
        return JSON.stringify(nativeOverlay(h.plan))===JSON.stringify(nativeOverlay(plan.protectedPlan));
      }
      return true;
    }
    if(!h.plan)return false;
    const actual=nativeOverlay(h.plan);
    if(!sameLines(actual.prefix,plan.prefix))return false;
    // Older pending jobs kept only a prefix, so support their original contract.
    if(!plan.assignments)return true;
    const expected=nativeOverlay(plan);
    return JSON.stringify(actual)===JSON.stringify(expected);
  }catch{
    // An incomplete read-back must leave the recovery receipt untouched.
    return false;
  }
}

if(typeof module!=="undefined")module.exports={
  buildPlan,ipv4,baseRules,devicePolicy,deviceIdentity,gatewayPlan,
  draftFromGateway,gatewayFingerprint,planMatches,frozenDraft,protectedAddresses,
};
