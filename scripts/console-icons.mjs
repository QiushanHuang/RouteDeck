// Extract the small set of Lucide icon nodes that ship with the local console.
// Run from the VPN workspace. No React runtime or network needed in the app.
import fs from "node:fs";
import vm from "node:vm";
const lib="gateway/node_modules/lucide-react";
const names=`layout-dashboard monitor-smartphone route router rotate-ccw-clock folders arrow-right-left
laptop tablet watch smartphone tv speaker printer house-wifi circle-question-mark globe network
search refresh-cw check chevron-right chevron-down plus x arrow-right arrow-left
rotate-ccw undo-2 radio-tower radar check-check triangle-alert circle-alert
shield-check shield-alert clock-3 download upload wifi activity list-filter
circle-check circle-minus circle-dashed sliders-horizontal pencil trash
link-2 link-2-off save unplug power mouse-pointer-click inbox server
file-clock settings-2 list-checks list-restart arrow-up-right external-link
layers focus lock-keyhole navigation-2 panel-left clipboard-check
archive ellipsis folder-plus arrow-up-down toggle-right square-pen
wifi-off bookmark play pause`.split(/\s+/);
const icons={};
for(const name of names){
  const file=lib+"/dist/esm/icons/"+name+".mjs";
  if(!fs.existsSync(file)){console.log("Missing",name);continue}
  const input=fs.readFileSync(file,"utf8");
  const data=input.match(/const __iconData = ([\s\S]*?);\n/);
  if(!data){ console.log("Alias",name);continue }
  const {node}=vm.runInNewContext("("+data[1]+")",Object.create(null),{timeout:100});
  icons[name]=node.map(([tag,{key,...attrs}])=>[tag,attrs]);
}
fs.writeFileSync("macos/Console/icons.js","// Lucide 1.48.0 • see LICENSE.lucide\nconst ICONS="+JSON.stringify(icons,null,0)+";\n");
fs.copyFileSync(lib+"/LICENSE","macos/Console/LICENSE.lucide");
// CSS background for a native select element in WebKit.
const selector=icons["chevron-down"].map(([kind,attrs])=>{
  return "<"+kind+" "+Object.entries(attrs).map(([k,v])=>k+'="'+v+'"').join(" ")+"/>";
}).join("");
fs.writeFileSync("macos/Console/selector.svg",'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#798ca6" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">'+selector+'</svg>\n');
