"""Subscription usage metadata. Never infer a billing reset from an expiry date."""
import datetime,math,re

def number(value):
    try:
        n=float(value)
        return n if math.isfinite(n) and 0<=n<=2**63 else None
    except (ValueError,TypeError):return None

def from_header(value):
    fields={}
    for part in (value or '').split(';'):
        if '=' in part:
            key,raw=part.strip().split('=',1);n=number(raw)
            if n is not None:fields[key.lower()]=n
    return merge_usage(fields,{})

def merge_usage(native,fallback):
    result=dict(fallback or {})
    fields={str(k).lower():number(v) for k,v in (native or {}).items()}
    upload,download,total,expire=(fields.get(k) for k in ('upload','download','total','expire'))
    if upload is not None or download is not None:
        result['usedBytes']=(upload or 0)+(download or 0)
    if total is not None and total>0:
        result['totalBytes']=total
        if 'usedBytes' in result:result['remainingBytes']=max(0,total-result['usedBytes'])
    if expire is not None and 0<expire<253402300800:
        result['expiresAt']=expire
        result.pop('expiresDate',None);result.pop('expiresLabel',None)
    return result

def from_nodes(nodes,observed_at):
    result={}
    for node in nodes:
        name=node.get('name','') if isinstance(node,dict) else ''
        if not isinstance(name,str):continue
        m=re.search(r'剩余流量\s*[:：]\s*([\d.]+)\s*([KMGT]?i?B)\b',name,re.I)
        if m and number(m[1]) is not None:
            power={'B':0,'KB':1,'KIB':1,'MB':2,'MIB':2,'GB':3,'GIB':3,'TB':4,'TIB':4}[m[2].upper()]
            result['remainingBytes']=float(m[1])*1024**power
        m=re.search(r'(?:距离)?下次重置(?:剩余)?\s*[:：]\s*(\d+)\s*天',name)
        if m and int(m[1])<=3650:result['resetDays']=int(m[1])
        m=re.search(r'(?:套餐)?到期(?:时间)?\s*[:：]\s*(\d{4}-\d{2}-\d{2}|长期有效|永久)',name)
        if m:
            if m[1] in ('长期有效','永久'):result['expiresLabel']=m[1]
            else:
                try:result['expiresDate']=datetime.date.fromisoformat(m[1]).isoformat()
                except ValueError:pass
    if result:result['observedAt']=observed_at
    return result
