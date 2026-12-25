/* Test-only bridge. Synthetic names, addresses and state. No credentials or controller. */
(() => {
  const names=[["我的 MacBook","电脑","MacBook Pro","我的设备",""],["随身手机","手机","iPhone","我的设备","新加坡 01"],["客厅电视","电视","Apple TV","影音娱乐",""],["书房平板","平板","iPad Air","我的设备",""],["卧室音箱","音箱","HomePod mini","智能家居",""],["工作电脑","电脑","Mac mini","我的设备",""],["墨水屏","","","",""],["","","","",""]];
  const ip=i=>"192.0.2."+(10+i);
  const devices=names.map((_,i)=>({ip:ip(i),mac:"02:00:00:00:00:0"+i,recent:i<5}));
  const rows=Object.fromEntries(names.map(([name,type,model,group,target],i)=>[ip(i),{name,type,model,group,target,mac:devices[i].mac,registered:i<5,sites:i===1?[{domain:"example.org",target:"DIRECT"}]:[]}]));
  const nodes=["香港 01","新加坡 01","台湾 02","日本 03","洛杉矶 01"];
  const proxy={name:"国际网络",now:nodes[0],type:"Selector",all:[...nodes,"DIRECT"]};
  const groups=[proxy,{...proxy,name:"影音专线",now:nodes[3]},{...proxy,name:"自动选择",type:"URLTest"}];
  const base=["DOMAIN-SUFFIX,example.org,DIRECT","MATCH,DIRECT"];
  const snapshot={online:true,mode:"rule",tun:true,managerVersion:"1.3.0",connectionCount:42,traffic:{up:1340,down:482109},groups,nodes,
    devices:{revision:"1",gateway:"192.0.2.1",lanCIDR:"192.0.2.0/24",supported:true,deviceSites:true,policy:{enabled:false},mode:"rule",devices},
    rules:{plan:{},revision:"1",mode:"rule",rules:base,targets:["DIRECT","REJECT",...groups.map(g=>g.name)]}};
  const rules=["example.org","docs.example.net","mail.example.net","video.example.net","photos.example.net","cloud.example.net","news.example.net","university.example.org","music.example.org","calendar.example.net","reading.example.org","archive.example.net","store.example.com","Safari"].map((value,i)=>({enabled:i!==9,kind:i===13?"process":"suffix",value,label:["日常","工作","影音"][i%3],route:i%4===0?"direct":"vpn"}));
  const mac={rules,revision:"local",installed:true,writable:true,core:{online:true,applied:true,mode:"rule",tun:false,selected:nodes[1],nodes,personal:{name:"RouteDeck · VPN",select:true,selected:nodes[1],nodes},default:{name:"默认",select:true,selected:nodes[3],nodes}}};
  const draft={mode:"keep",vpn:"",rows,groups:{"我的设备":"","影音娱乐":"影音专线","智能家居":"DIRECT","访客":""},defaultTarget:"",skip:[]};
  const f=window.fixture={errors:[],calls:[],db:{draft},mac,snapshot,shell:{local:"ready",gateway:"ready",endpoint:"direct",pane:"console",localIP:ip(0)}};
  window.addEventListener("error",e=>f.errors.push(String(e.message)));
  window.addEventListener("unhandledrejection",e=>f.errors.push(String(e.reason)));
  const clone=x=>JSON.parse(JSON.stringify(x));
  async function invoke({op,data}){
    f.calls.push(op);
    if(f.fail===op) throw new Error("模拟失败 "+op);
    if(op==="shellState")return f.shell;
    if(op==="read")return f.db;
    if(op==="save"){ f.db=clone(data);return true }
    if(op==="snapshot"){ if(f.shell.gateway!=="ready")throw Error("请先连接网关");f.snapshot.at=(f.snapshot.at||10)+1;return f.snapshot }
    if(op==="mac")return f.mac; if(op==="macActivity")return {events:1328,targets:96,recording:true,direct:661,vpn:572,other:78,failed:17};
    if(op==="identify")return {[ip(7)]:{name:"露台音箱",model:"音箱"}};
    if(op==="macNode"){mac.core.personal.selected=mac.core.selected=data.name;return true}
    if(op==="macDefaultNode"){mac.core.default.selected=data.name;return true}
    if(op==="select"){groups.find(g=>g.name===data.group).now=data.node;return true}
    if(op==="validate"||op==="apply"){
      if(data.revision!==snapshot.rules.revision)throw Error("配置已变化");
      const {domains,assignments}=data.plan;
      const routes=assignments.flatMap(a=>[...a.sites.map(s=>"AND,((SRC-IP-CIDR,"+a.ip+"/32),(DOMAIN-SUFFIX,"+s.domain+")),"+s.target),...(a.target?["SRC-IP-CIDR,"+a.ip+"/32,"+a.target]:[])]);
      const prefix=[...(routes.length?["10.0.0.0/8","172.16.0.0/12","192.168.0.0/16","127.0.0.0/8","169.254.0.0/16","224.0.0.0/4"].map(x=>"IP-CIDR,"+x+",DIRECT,no-resolve"):[]),...routes,...domains];
      if(op==="apply"){
        snapshot.rules.plan={domains,assignments,prefix};
        snapshot.rules.revision=snapshot.devices.revision=String(+snapshot.rules.revision+1);
        if(f.lost)throw Error("已提交但响应丢失");
      }
      return {prefix,revision:snapshot.rules.revision};
    }
    return true;
  }
  f.settle=async(ms=80)=>new Promise(resolve=>setTimeout(resolve,ms));
  f.click=(selector)=>{const item=document.querySelector(selector);if(!item||item.disabled)throw Error("cannot click "+selector);item.click()};
  f.assert=(ok,msg)=>{if(!ok)throw Error(msg)};
  Object.defineProperty(window,"webkit",{value:{messageHandlers:{manager:{postMessage:async args=>clone(await invoke(args))}}},configurable:true});
})();
Object.assign(fixture,{
  btn(title,root=document){
    const button=[...root.querySelectorAll("button")].find(x=>x.textContent===title&&!x.disabled);
    if(!button)throw Error("missing button "+title);
    button.click();
  },
  input(selector,value){
    const control=document.querySelector(selector);
    if(!control||control.disabled)throw Error("missing control "+selector);
    control.value=value;
    if(control.value!==value)throw Error("unavailable "+selector+" "+value);
    control.dispatchEvent(new Event(control.tagName==="SELECT"?"change":"input",{bubbles:true}));
  },
  async wait(fn,msg){
    for(let i=0;i<100;i++){if(fn())return;await this.settle(80)}
    throw Error(msg+" / "+document.querySelector("#notice")?.innerText+" / "+document.querySelector(".sheet-error")?.innerText);
  },
  fit(){
    const problems=[...document.querySelectorAll("#surface,main,.device-list,.sheet-body,.sheet-foot,.toolbar,#top,#actions,.device-row,.inline,.scope,.card,.page,#navigation,.segments")].filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+2);
    if(problems.length)throw Error("horizontal overflow "+problems.slice(0,4).map(n=>[n.className,n.id,n.scrollWidth,n.clientWidth,n.textContent.slice(0,40)]));
  }
});
