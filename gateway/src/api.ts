export type NodeInfo={name:string;type:string;udp:boolean;alive?:boolean;delay?:number;checkedAt?:string};
export type Group={name:string;type:string;now:string;all:string[]};
export type Usage={remainingBytes?:number;usedBytes?:number;totalBytes?:number;expiresAt?:number;expiresDate?:string;expiresLabel?:string;resetDays?:number;observedAt?:number};
export type Provider={name:string;count:number;updatedAt?:string;interval?:number;source?:string;usage?:Usage};
export type Connection={id:string;host:string;source:string;port:string;network:string;type:string;chains:string[];rule:string;rulePayload:string;upload:number;download:number;start:string};
export type Snapshot={devicePolicy?:{enabled:boolean;allowedIPs?:string[]};ports?:{mixed?:number;controller?:string};online:boolean;at?:number;error?:string;version?:string;managerVersion?:string;mode:string;revision:string;groups:Group[];nodes:Record<string,NodeInfo>;providers:Provider[];connections:Connection[];connectionCount:number;traffic:{up:number;down:number};uploadTotal:number;downloadTotal:number;memory?:number;history:{at:number;up:number;down:number}[];ruleCount:number;gateway:string;tun:boolean};
export type RuleData={revision:string;rules:string[];mode:string;targets:string[];history:{id:string;at:string;count:number}[]};
export type LogRow={time:string;level?:string;action?:string;message:string;client?:string};
let csrf='';
export function setCSRF(token:string){csrf=token}
export async function api<T=Record<string,unknown>>(path:string,data?:unknown,timeout=45000):Promise<T>{
 const response=await fetch('/api'+path,{method:data===undefined?'GET':'POST',credentials:'same-origin',
  headers:{'Content-Type':'application/json',...(data===undefined?{}:{'X-CSRF-Token':csrf})},
  body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(timeout)});
 const result=await response.json();
 if(!response.ok){if(response.status===401 && path!='/login')window.dispatchEvent(new Event('session-expired'));throw new Error(result.error||'请求未完成，请重试')}
 return result as T;
}
export const emptyState:Snapshot={online:false,mode:'rule',revision:'',groups:[],nodes:{},providers:[],connections:[],connectionCount:0,traffic:{up:0,down:0},uploadTotal:0,downloadTotal:0,history:[],ruleCount:0,gateway:location.hostname,tun:false};
export function bytes(n:number|undefined,precision=1){if(n===undefined||!Number.isFinite(n))return '—';const units=['B','KB','MB','GB','TB'];let i=0;while(n>=1024&&i<4){n/=1024;i++}return `${n.toFixed(i?precision:0)} ${units[i]}`}
export function dateTime(value?:string|number){if(!value)return '—';const d=new Date(typeof value==='number'?value*1000:value);return Number.isNaN(d.getTime())?'—':d.toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})}
