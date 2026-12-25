import {CalendarDays,Clock3,Database} from 'lucide-react';
import {bytes,type Usage} from './api';

export function UsageSummary({usage}:{usage?:Usage}){
 const u=usage||{};
 const elapsed=u.observedAt?Math.max(0,Math.floor((Date.now()/1000-u.observedAt)/86400)):0;
 const reset=u.resetDays===undefined?null:Math.max(0,u.resetDays-elapsed);
 const expiry=u.expiresDate||u.expiresLabel||(u.expiresAt?new Date(u.expiresAt*1000).toLocaleDateString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit'}):'未提供');
 const progress=u.totalBytes&&u.usedBytes!==undefined?Math.max(0,Math.min(100,u.usedBytes/u.totalBytes*100)):null;
 return <div className="usage-panel"><div className="usage-remaining"><span><Database size={14}/>剩余流量</span><strong>{u.remainingBytes===undefined?'未提供':bytes(u.remainingBytes,2)}</strong>{u.totalBytes!==undefined&&<small>共 {bytes(u.totalBytes,2)}{u.usedBytes!==undefined&&` · 已用 ${bytes(u.usedBytes,2)}`}</small>}</div>{progress!==null&&<div className="usage-progress" role="progressbar" aria-label="套餐已用流量比例" aria-valuenow={Math.round(progress)} aria-valuemin={0} aria-valuemax={100}><i style={{width:`${progress}%`}}/></div>}<div className="usage-dates"><div title={u.resetDays===undefined?'订阅未提供重置周期':`机场提供 ${u.resetDays} 天；按数据更新后的经过天数估算，更新订阅可刷新。`}><span><Clock3 size={13}/>下次重置剩余</span><strong>{reset===null?'未提供':reset>0?`约 ${reset} 天`:'请更新订阅'}</strong></div><div><span><CalendarDays size={13}/>套餐到期</span><strong>{expiry}</strong></div></div><p className="usage-note">由订阅提供，更新订阅后刷新</p></div>
}
