"use strict";

const $ = selector => document.querySelector(selector);
const sheet = $("#sheet");
const main = $("#page");
const textOf = (value,fallback="—") => value == null || value === "" ? fallback : String(value);
const same = (a,b)=>String(a||"").toLowerCase()===String(b||"").toLowerCase();
const entries = values=>values.map(v=>[v,v]);
const labelFor = (control,text) => {control.setAttribute("aria-label",text);return control};
const names = {DIRECT:"直连",REJECT:"拒绝连接",rule:"规则模式",direct:"直连模式",global:"全局模式"};
const friendly = value=>Object.hasOwn(names,value)?names[value]:textOf(value);
const sourceLabel={site:"网站例外",device:"单台指定",group:"来自分组",default:"登记默认",rules:"家庭规则",unmanaged:"未管理"};
const iconForType={"手机":"smartphone","平板":"tablet","电脑":"laptop","手表":"watch","电视":"tv","音箱":"speaker","打印机":"printer","智能家居":"house-wifi","其他":"monitor-smartphone"};
const modelIcon = text => {
  for(const [re,icon] of [[/ipad|tablet|pad\b/i,"tablet"],[/iphone|phone|pixel|手机/i,"smartphone"],[/watch|手表/i,"watch"],[/macbook|laptop|imac|macmini|电脑/i,"laptop"],[/tv|电视/i,"tv"],[/homepod|音箱/i,"speaker"],[/print|打印/i,"printer"]]){
    if(re.test(text))return icon;
  }
  return "monitor-smartphone";
};
function icon(name,size=16){
  const ns="http://www.w3.org/2000/svg";
  const svg=document.createElementNS(ns,"svg");
  const attrs={viewBox:"0 0 24 24",width:size,height:size,fill:"none",stroke:"currentColor","stroke-width":"1.8","stroke-linecap":"round","stroke-linejoin":"round","aria-hidden":"true"};
  for(const [k,v] of Object.entries(attrs))svg.setAttribute(k,v);
  for(const [tag,props] of ICONS[name]||ICONS["circle-question-mark"]){
    const node=document.createElementNS(ns,tag);
    for(const [k,v] of Object.entries(props))node.setAttribute(k,v);
    svg.append(node);
  }
  return svg;
}
function el(parent,tag,cls="",text){
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text!=null)node.textContent=text;
  if(parent)parent.append(node);
  return node;
}
const div=(p,c="",s)=>el(p,"div",c,s);
const span=(p,s,c="")=>el(p,"span",c,s);
const hint=(p,s,c="")=>el(p,"p","hint "+c,s);
const heading=(p,text,sub)=>{
  const block=div(p,"grow");
  el(block,"h2","",text);
  if(sub)hint(block,sub);
  return block;
};
function button(p,label,handler,cls="",glyph=""){
  const b=el(p,"button",cls);
  b.type="button";
  if(glyph)b.append(icon(glyph));
  if(label)span(b,label);
  b.addEventListener("click",event=>{
    try{
      const task=handler(event);
      if(task?.catch)task.catch(reportError);
    }catch(e){reportError(e)}
  });
  return b;
}
function iconButton(p,name,label,action,cls=""){
  const b=button(p,"",action,"icon-btn "+cls,name);
  b.title=label;
  return labelFor(b,label);
}
function tag(p,text,tone="",symbol){
  const chip=span(p,"","tag "+tone);
  if(symbol)chip.append(icon(symbol,13));
  span(chip,text);
  return chip;
}
function select(p,label,list,value,change,cls=""){
  const s=labelFor(el(p,"select",cls),label);
  for(const option of list){
    if(option.options){
      const group=el(s,"optgroup");
      group.label=option.label;
      for(const [key,name] of option.options)group.append(new Option(name,key));
    }else s.append(new Option(option[1],option[0]));
  }
  if(value&&![...s.options].some(o=>o.value===value))s.append(new Option("不可用 · "+value,value));
  s.value=value??"";
  if(change)s.onchange=()=>{try{change(s.value)}catch(e){reportError(e)}};
  return s;
}
function field(p,name,value="",change=null,placeholder=name,limit=60){
  const input=labelFor(el(p,"input"),name);
  input.type="text";input.placeholder=placeholder;input.value=value||"";
  input.maxLength=limit;input.autocomplete="off";input.spellcheck=false;
  if(change)input.oninput=()=>change(input.value);
  return input;
}
function formBlock(p,name){
  const block=el(p,"label","control");
  span(block,name,"control-label");
  return block;
}
function check(p,name,on,change,cls=""){
  const input=labelFor(el(p,"input",cls),name);
  input.type="checkbox";
  input.checked=!!on;
  if(change)input.onchange=()=>{try{change(input.checked)}catch(e){input.checked=!input.checked;reportError(e)}};
  return input;
}
function segments(p,label,list,value,change){
  const bar=labelFor(div(p,"segments"),label);
  bar.setAttribute("role","group");
  for(const [key,title] of list){
    const b=button(bar,title,()=>{if(key!==value)change(key)});
    b.setAttribute("aria-pressed",String(key===value));
  }
  return bar;
}
function search(p,label,value,onInput){
  const box=div(p,"search");
  box.append(icon("search",15));
  const input=field(box,label,value,onInput,label,253);
  input.type="search";input.dataset.search="";
  return input;
}
function empty(p,heading,body,glyph="inbox",action,fn){
  const box=div(p,"empty");
  box.append(icon(glyph,26));
  el(box,"h3","",heading);
  if(body)hint(box,body);
  if(action)button(box,action,fn,"soft");
  return box;
}
function banner(p,text,tone="info",action,fn){
  const box=div(p,"banner "+tone);
  box.append(icon(tone==="warn"||tone==="danger"?"triangle-alert":"circle-alert",17));
  span(box,text,"grow");
  if(action)button(box,action,fn,"link");
  return box;
}
let messageTimer;
function notify(message,error=false,sticky=false){
  const box=$("#notice");
  clearTimeout(messageTimer);
  box.replaceChildren();
  box.hidden=!message;
  if(!message)return;
  box.className=error?"error":"";
  box.append(icon(error?"triangle-alert":sticky?"clock-3":"circle-check",17));
  span(box,message,"grow");
  if(!sticky){
    iconButton(box,"x","关闭提示",()=>{box.hidden=true});
    messageTimer=setTimeout(()=>{box.hidden=true},error?9000:4400);
  }
}
function reportError(e){
  const message=e?.message||String(e);
  const target=sheet.querySelector(".sheet-error");
  if(sheet.open&&target){target.textContent=message;target.hidden=false}
  else notify(message,true);
}
let sheetState=null;
function closeSheet(force=false){
  if(!sheet.open)return;
  if(!force&&sheetState?.isDirty?.()&&!window.confirm("放弃本次尚未加入草稿的修改？"))return;
  sheet.close();
  sheetState=null;
  sheet.replaceChildren();
}
function panel(title,{sub="",drawer=false,wide=false,accept="确定",cancel="取消",onAccept,isDirty,watchEdits=false}={}){
  closeSheet(true);
  notify("");
  sheetState={isDirty};
  if(!isDirty&&watchEdits){
    let touched=false;
    sheet.oninput=()=>{touched=true};
    sheetState.isDirty=()=>touched;
  } else sheet.oninput=null;
  sheet.className=drawer?"drawer":wide?"wide":"";
  const top=div(sheet,"sheet-head");
  const titleBox=heading(top,title,sub);
  titleBox.querySelector("h2").id="sheetTitle";
  iconButton(top,"x","关闭",()=>closeSheet());
  const body=div(sheet,"sheet-body");
  const message=div(sheet,"sheet-error");
  message.setAttribute("role","alert");message.hidden=true;
  const foot=el(sheet,"footer","sheet-foot");
  const extra=div(foot,"grow inline");
  button(foot,cancel,()=>closeSheet());
  let ok;
  if(onAccept){
    ok=button(foot,accept,async()=>{
      if(ok.disabled)return;
      message.hidden=true;
      ok.disabled=true;
      try{await onAccept()}finally{ok.disabled=false}
    },"primary");
    ok.id="apply";
  }
  sheet.showModal();
  body.scrollTop=0;
  return {body,foot,extra,ok};
}
sheet.oncancel=e=>{e.preventDefault();closeSheet()};
function ask(title,detail,accept,fn,danger=false){
  const {body,ok}=panel(title,{accept,onAccept:()=>{closeSheet(true);return fn()}});
  if(danger)ok.className="destructive";
  if(typeof detail==="function")detail(body);else el(body,"p","explanation",detail);
}
function labelExit(value,blank="家庭网站规则"){return value?friendly(value):blank}
function exitOptions(inherit,selected=[]){
  const options=[];
  if(inherit)options.push(["",inherit]);
  options.push(["DIRECT","直连"],["REJECT","拒绝连接"]);
  const groupNames=availableGroups();
  if(groupNames.length)options.push({label:"家庭策略组",options:entries(groupNames)});
  const nodes=model.home?.rules.plan?(model.home.nodes||[]).filter(n=>!groupNames.includes(n)):[];
  if(nodes.length)options.push({label:"指定节点",options:entries(nodes)});
  if(!model.home&&selected.length)options.push({label:"本机草稿中的出口",options:entries([...new Set(selected.filter(x=>x&&x!=="DIRECT"&&x!=="REJECT"))])});
  return options;
}
function availableGroups(){
  return (model.home?.rules.targets||[]).filter(v=>!["DIRECT","REJECT"].includes(v));
}
function metric(p,value,label,cls=""){
  const block=div(p,"metric "+cls);
  el(block,"strong","number",textOf(value));
  span(block,label);
  return block;
}
function deviceTitle(row,ip){
  return row?.name || row?.detected?.name || row?.model || row?.detected?.model || ("设备 "+ip);
}
function deviceData(ip,row){
  const identity=deviceIdentity(model.home,ip,row);
  const current=model.home?.devices.devices.find(d=>d.ip===ip);
  const alert=identity.state==="changed"||identity.state==="moved";
  const name=alert?"待核对设备":deviceTitle(row,ip);
  const modelLabel=alert?"":row.model||row.detected?.model||row.type||"";
  return {ip,row,current,identity,alert,name,modelLabel,kind:alert?"circle-alert":iconForType[row.type]||modelIcon(name+" "+modelLabel),
    registered:row.registered!==false,policy:devicePolicy(model.draft,ip)};
}
function deviceName(p,d,{compact=false}={}){
  const box=div(p,"device-name");
  const badge=div(box,"device-icon"+(d.alert?" attention":""));
  badge.append(icon(d.kind,19));
  let status=d.alert?"地址变化":d.current?.recent?"最近可见":d.current?"邻居缓存":"未发现";
  if(!model.home)status="未连接";
  const dot=span(badge,"","presence "+(d.alert?"amber":d.current?.recent?"green":""));
  dot.title=status;
  labelFor(dot,status);
  const labels=div(box,"grow");
  const top=div(labels,"inline tight");
  const name=span(top,d.name,"clip weight");
  name.title=d.name;
  if(d.ip===model.shell.localIP)tag(top,"本机","blue");
  const meta=[d.ip];
  if(!compact&&d.modelLabel&&d.modelLabel!==d.name)meta.push(d.modelLabel);
  if(!compact&&d.alert)meta.push("地址变化");
  const description=meta.join(" · ");
  span(labels,description,"muted tiny clip").title=description+" · "+status;
  return box;
}
function routeText(p,value,sub="",emptyLabel){
  const box=div(p,"route-text");
  const text=labelExit(value,emptyLabel);
  span(box,text,"clip weight "+(value==="REJECT"?"danger-ink":"")).title=text;
  if(sub)span(box,sub,"clip muted tiny").title=sub;
  return box;
}
function routeSource(policy){return policy.source==="group"?"分组 · "+policy.group:sourceLabel[policy.source]}
