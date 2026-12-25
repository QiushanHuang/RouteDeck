from pathlib import Path
from urllib.parse import urlparse
from copy import deepcopy
import datetime
import gzip
import ipaddress
import json
import re
import secrets
import threading
import time
import urllib.request
import yaml
from rules import RuleError,atomic_write
from usage import from_header,from_nodes

class SubscriptionText(str):
    def __new__(cls,content,usage):
        instance=super().__new__(cls,content);instance.usage=usage;return instance

MAX_SOURCE=1024*1024
def now():return datetime.datetime.now(datetime.timezone.utc).isoformat()

def parse_nodes(content):
    if not isinstance(content,str) or len(content.encode())>MAX_SOURCE:raise RuleError('配置文件最大支持 1 MB')
    try:data=yaml.safe_load(content)
    except yaml.YAMLError:raise RuleError('无法解析 YAML，请使用 Clash / Mihomo 格式')
    nodes=data.get('proxies') if isinstance(data,dict) else None
    if not isinstance(nodes,list) or not 1<=len(nodes)<=2000:raise RuleError('配置需要包含非空 proxies 节点列表，最多 2000 个节点')
    budget=[0]
    def inspect(value,stack,depth):
        budget[0]+=1
        if budget[0]>50000 or depth>16:raise RuleError('配置内容过于复杂')
        if isinstance(value,(dict,list)):
            if id(value) in stack:raise RuleError('配置不能包含循环引用')
            stack=stack|{id(value)}
            for child in (value.values() if isinstance(value,dict) else value):inspect(child,stack,depth+1)
        elif not isinstance(value,(str,int,float,bool,type(None))):raise RuleError('配置包含不支持的数据类型')
    inspect(nodes,set(),0)
    names=set()
    for node in nodes:
        if not isinstance(node,dict) or not isinstance(node.get('name'),str) or not node['name'].strip() or len(node['name'])>200:
            raise RuleError('每个节点都需要有效名称')
        if node['name'] in names:raise RuleError('同一订阅内不能有重名节点')
        if not isinstance(node.get('type'),str) or not node['type']:raise RuleError('节点缺少代理类型')
        names.add(node['name'])
    return nodes

def validate_url(url):
    if not isinstance(url,str) or len(url)>4096 or any(ord(c)<33 for c in url):raise RuleError('订阅链接格式无效')
    try:
        p=urlparse(url)
        host=(p.hostname or '').lower()
        port=p.port
    except ValueError:raise RuleError('订阅链接格式无效')
    if p.scheme!='https' or not host or p.username or p.password or p.fragment:raise RuleError('请使用不含用户名密码的 HTTPS 订阅链接')
    try:
        if not ipaddress.ip_address(host).is_global:raise RuleError('订阅链接不能指向本机或内网地址')
    except ValueError:
        if '.' not in host or host.endswith(('.local','.lan','.internal','.localhost')) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9-]*',host.rsplit('.',1)[-1]):
            raise RuleError('请使用公开域名的订阅链接')
    if port is not None and not 1<=port<=65535:raise RuleError('订阅端口无效')
    return url

def fetch_subscription(url):
    class SafeRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,req,fp,code,msg,headers,newurl):
            validate_url(newurl)
            return super().redirect_request(req,fp,code,msg,headers,newurl)
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),SafeRedirect())
    req=urllib.request.Request(validate_url(url),headers={'User-Agent':'clash.meta','Accept-Encoding':'identity'})
    try:
        with opener.open(req,timeout=20) as response:
            usage=from_header(response.headers.get('subscription-userinfo',''))
            reader=gzip.GzipFile(fileobj=response) if response.headers.get('Content-Encoding')=='gzip' else response
            raw=reader.read(MAX_SOURCE+1)
        if len(raw)>MAX_SOURCE:raise RuleError('订阅文件超过 1 MB')
        return SubscriptionText(raw.decode('utf-8-sig'),usage)
    except RuleError:raise
    except Exception as e:raise RuleError('订阅下载失败，请检查链接、格式与网络；现有节点保持不变') from e

class SubscriptionStore:
    def __init__(self,config_store,state_dir,fetcher,refresh_provider):
        self.store=config_store
        self.state=Path(state_dir);self.state.mkdir(parents=True,exist_ok=True,mode=0o700)
        self.fetcher=fetcher;self.native_refresh=refresh_provider;self.lock=threading.RLock()
        cfg=self.config()
        for identifier,provider in cfg.get('proxy-providers',{}).items():
            if not re.fullmatch(r'[A-Za-z0-9_-]{1,64}',identifier):continue
            if not self.path(identifier).exists():
                record={'id':identifier,'name':'机场订阅' if identifier=='airport' else identifier,
                    'kind':provider.get('type','file'),'url':provider.get('url',''),
                    'interval':provider.get('interval',86400),'template':provider,
                    'createdAt':now(),'updatedAt':None,'deleted':False,'lastError':None}
                self.save(record)
    def config(self):return yaml.safe_load(self.store.path.read_bytes())
    def path(self,identifier):
        if not isinstance(identifier,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,64}',identifier):raise RuleError('订阅编号无效')
        return self.state/(identifier+'.json')
    def read(self,identifier):
        path=self.path(identifier)
        if not path.exists():raise RuleError('找不到该订阅')
        return json.loads(path.read_text())
    def save(self,record):atomic_write(self.path(record['id']),json.dumps(record,ensure_ascii=False).encode())
    def cache(self,record):
        value=record['template'].get('path','./providers/'+record['id']+'.yaml')
        path=(self.store.path.parent/value).resolve()
        if not path.is_relative_to(self.store.path.parent.resolve()):raise RuleError('订阅缓存路径不在网关目录内')
        path.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
        return path
    def public(self,record):
        cfg=self.config();active=record['id'] in cfg.get('proxy-providers',{})
        usage=dict(record.get('usage') or {})
        try:
            cache=self.cache(record);nodes=parse_nodes(cache.read_text());count=len(nodes)
            usage.update(from_nodes(nodes,cache.stat().st_mtime))
        except (OSError,RuleError):count=0
        return {k:record.get(k) for k in ('id','name','kind','interval','createdAt','updatedAt','deleted','lastError')}|{
            'enabled':active,'count':count,'source':urlparse(record.get('url','')).hostname if record['kind']=='http' else '本地 YAML',
            'prefix':record['template'].get('override',{}).get('additional-prefix',''),'usage':usage}
    def list(self):
        with self.lock:
            rows=[]
            for path in self.state.glob('*.json'):
                try:rows.append(self.public(json.loads(path.read_text())))
                except (ValueError,KeyError):continue
            return sorted(rows,key=lambda r:(r['deleted'],not r['enabled'],r['createdAt']))
    def import_source(self,name,kind,source,interval=86400):
        if not isinstance(name,str) or not 1<=len(name.strip())<=60:raise RuleError('订阅名称需要 1–60 个字符')
        if kind not in ('http','file'):raise RuleError('导入类型无效')
        if not isinstance(interval,int) or (interval!=0 and not 600<=interval<=604800):raise RuleError('更新间隔需为 10 分钟到 7 天，或仅手动更新')
        url=validate_url(source) if kind=='http' else ''
        content=self.fetcher(url) if kind=='http' else source
        nodes=parse_nodes(content)
        identifier='sub_'+secrets.token_hex(6)
        template={'type':kind,'path':'./providers/'+identifier+'.yaml',
                  'override':{'additional-prefix':name.strip()+' · '},
                  'health-check':{'enable':True,'url':'https://www.gstatic.com/generate_204','interval':900,'timeout':5000,'lazy':True}}
        if kind=='http':template.update({'url':url,'interval':interval,'proxy':'DIRECT','size-limit':MAX_SOURCE,
                                          'header':{'User-Agent':['clash.meta']}})
        record={'id':identifier,'name':name.strip(),'kind':kind,'url':url,'interval':interval if kind=='http' else 0,
                'template':template,'createdAt':now(),'updatedAt':now(),'deleted':False,'lastError':None,
                'usage':{**from_nodes(nodes,time.time()),**getattr(content,'usage',{})}}
        with self.lock:
            atomic_write(self.cache(record),yaml.safe_dump({'proxies':nodes},allow_unicode=True,sort_keys=False).encode())
            self.save(record)
        return self.public(record)
    def set_enabled(self,identifier,enabled,revision):
        if not isinstance(enabled,bool):raise RuleError('启用状态无效')
        with self.lock:
            record=self.read(identifier)
            if record['deleted']:raise RuleError('请先从回收站恢复此订阅')
            cfg=self.config();providers=deepcopy(cfg.get('proxy-providers',{}));groups=deepcopy(cfg.get('proxy-groups',[]))
            if not enabled and identifier in providers and len(providers)<=1:
                raise RuleError('至少保留一个启用订阅；需要暂停代理时可切换为直连模式')
            if enabled:
                providers[identifier]=record['template']
                for g in groups:
                    if g.get('type') in ('select','url-test','fallback','load-balance'):
                        g['use']=list(dict.fromkeys(g.get('use',[])+[identifier]))
            else:
                providers.pop(identifier,None)
                for g in groups:
                    if 'use' in g:g['use']=[p for p in g['use'] if p!=identifier]
            self.store.update_providers(providers,groups,revision)
            return self.public(record)
    def edit(self,identifier,name,interval,revision,source=None):
        with self.lock:
            r=self.read(identifier)
            if r['deleted']:raise RuleError('请先恢复订阅')
            if not isinstance(name,str) or not 1<=len(name.strip())<=60:raise RuleError('订阅名称需要 1–60 个字符')
            if not isinstance(interval,int) or (interval!=0 and not 600<=interval<=604800):raise RuleError('更新间隔无效')
            changed=deepcopy(r);changed['name']=name.strip();changed['interval']=interval if r['kind']=='http' else 0
            if r['kind']=='http':changed['template']['interval']=interval
            content=None
            if source:
                if r['kind']=='http':
                    changed['url']=validate_url(source);changed['template']['url']=changed['url'];content=self.fetcher(changed['url'])
                else:content=source
            path=self.cache(r);old_cache=path.read_bytes() if path.exists() else None
            if content is not None:
                nodes=parse_nodes(content)
                changed['usage']={**from_nodes(nodes,time.time()),**getattr(content,'usage',{})}
                atomic_write(path,yaml.safe_dump({'proxies':nodes},allow_unicode=True,sort_keys=False).encode())
                changed['updatedAt']=now()
            try:
                cfg=self.config()
                if identifier in cfg.get('proxy-providers',{}):
                    providers=deepcopy(cfg['proxy-providers']);providers[identifier]=changed['template']
                    self.store.update_providers(providers,cfg.get('proxy-groups',[]),revision)
                changed['lastError']=None;self.save(changed)
            except Exception:
                if content is not None and old_cache is not None:atomic_write(path,old_cache)
                raise
            return self.public(changed)
    def delete(self,identifier,revision):
        with self.lock:
            record=self.read(identifier)
            if identifier in self.config().get('proxy-providers',{}):self.set_enabled(identifier,False,revision)
            record['deleted']=True;self.save(record)
            return self.public(record)
    def restore(self,identifier):
        with self.lock:
            record=self.read(identifier);record['deleted']=False;self.save(record);return self.public(record)
    def refresh(self,identifier):
        with self.lock:
            record=self.read(identifier)
            if record['deleted']:raise RuleError('订阅已在回收站中')
            if record['kind']!='http':raise RuleError('本地订阅请使用“编辑”重新导入 YAML 文件')
            try:
                if identifier in self.config().get('proxy-providers',{}):self.native_refresh(identifier)
                else:
                    content=self.fetcher(record['url']);nodes=parse_nodes(content)
                    record['usage']={**from_nodes(nodes,time.time()),**getattr(content,'usage',{})}
                    atomic_write(self.cache(record),yaml.safe_dump({'proxies':nodes},allow_unicode=True,sort_keys=False).encode())
                record['updatedAt']=now();record['lastError']=None;self.save(record)
            except Exception as e:
                record['lastError']='刷新失败，保留上一次可用节点';self.save(record)
                raise RuleError(record['lastError']) from e
            return self.public(record)
