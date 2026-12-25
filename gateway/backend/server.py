"""Small LAN-only gateway manager. Never exposes the raw Mihomo controller."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from http.cookies import SimpleCookie
from pathlib import Path
from collections import deque
from urllib.parse import urlparse, quote, urlencode, unquote
import argparse
import datetime
import hmac
import json
import mimetypes
import os
import re
import subprocess
import threading
import time
import urllib.request
import urllib.error
import yaml
from rules import ConfigStore, RuleError, ConflictError, atomic_write, DEVICE_POLICY_KEY
from security import Sessions, LoginLimiter, password_record, verify_password, valid_origin
from subscriptions import SubscriptionStore,fetch_subscription
from usage import merge_usage
from devices import discover
from network_plan import compile_plan, KEY as PLAN_KEY

VERSION='1.3.0'
MAX_BODY=3*1024*1024

def redact(value):
    text=str(value)
    return re.sub(r'https?://[^\s"\'<>]+',lambda m:urlparse(m[0]).scheme+'://'+str(urlparse(m[0]).hostname)+'/…',text)[:1500]

class Controller:
    def __init__(self, base):
        if urlparse(base).hostname not in ('127.0.0.1','localhost','::1'):
            raise ValueError('Controller must remain on loopback')
        self.base=base.rstrip('/')
        self.opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    def request(self,path,method='GET',data=None,timeout=8,line=False):
        body=json.dumps(data,ensure_ascii=False).encode() if data is not None else None
        req=urllib.request.Request(self.base+path,body,{'Content-Type':'application/json'},method=method)
        with self.opener.open(req,timeout=timeout) as r:
            raw=r.readline(MAX_BODY) if line else r.read(4*1024*1024)
            return json.loads(raw) if raw else {}

class App:
    def __init__(self,config_path,state_dir,static_dir,auth_file,upstream,origins,mihomo_bin='mihomo',**kwargs):
        self.config_path=Path(config_path)
        self.gateway_label=kwargs.get('gateway_label') or 'localhost'
        self.state_dir=Path(state_dir);self.state_dir.mkdir(parents=True,exist_ok=True,mode=0o700)
        self.static_dir=Path(static_dir).resolve()
        self.auth_path=Path(auth_file)
        self.auth=json.loads(self.auth_path.read_text())
        self.auth_lock=threading.RLock()
        self.origins=origins
        self.controller=Controller(upstream)
        self.mihomo_bin=mihomo_bin
        self.sessions=Sessions();self.limiter=LoginLimiter();self.password_limiter=LoginLimiter()
        self.store=ConfigStore(self.config_path,self.state_dir/'versions',self.validate,self.reload)
        self.subscriptions=SubscriptionStore(self.store,self.state_dir/'subscriptions',fetch_subscription,
            lambda name:self.controller.request('/providers/proxies/'+quote(name,safe=''),'PUT',timeout=25))
        self.data_lock=threading.Lock()
        self.snapshot={'online':False,'version':None,'groups':[],'nodes':{},'providers':[],
                       'connections':[],'traffic':{'up':0,'down':0},'history':[], 'memory':None}
        self.history=deque(maxlen=60)
        self.logs=deque(maxlen=250)
        self.audit_rows=deque(maxlen=100)
        self.stop=threading.Event()
        self.delay_lock=threading.Lock()
        self.audit_path=self.state_dir/'audit.jsonl'
        if self.audit_path.exists():
            for line in deque(self.audit_path.open(),maxlen=100):
                try:self.audit_rows.append(json.loads(line))
                except ValueError:pass

    def config(self):return yaml.safe_load(self.config_path.read_bytes())
    def targets(self):return ['DIRECT','REJECT']+[g['name'] for g in self.config().get('proxy-groups',[])]
    def validate(self,path):
        try:
            r=subprocess.run([self.mihomo_bin,'-t','-d',str(self.config_path.parent),'-f',str(path)],
                             capture_output=True,text=True,timeout=20)
        except (OSError,subprocess.TimeoutExpired) as e:raise RuleError('内核校验未完成，请稍后重试') from e
        if r.returncode:raise RuleError('内核校验未通过：'+redact((r.stderr or r.stdout)[-1500:]))
    def reload(self):
        self.controller.request('/configs?force=true','PUT',{'path':str(self.config_path)},timeout=15)
        self.controller.request('/version')

    def process_memory(self):
        pid=os.environ.get('MIHOMO_PID','')
        if pid.isdigit():
            try:
                match=re.search(r'^VmRSS:\s+(\d+)\s+kB',(Path('/proc')/pid/'status').read_text(),re.MULTILINE)
                if match:return int(match[1])*1024
            except OSError:pass
        try:
            result=subprocess.run(['ubus','call','service','list','{"name":"mihomo"}'],capture_output=True,text=True,timeout=2)
            services=json.loads(result.stdout).get('mihomo',{}).get('instances',{})
            for instance in services.values():
                pid=instance.get('pid')
                if instance.get('running') and isinstance(pid,int) and pid>1:
                    status=Path('/proc')/str(pid)/'status'
                    match=re.search(r'^VmRSS:\s+(\d+)\s+kB',status.read_text(),re.MULTILINE)
                    if match:return int(match[1])*1024
        except (OSError,ValueError,subprocess.TimeoutExpired):pass
        return None

    def audit(self,action,detail,ip):
        row={'time':datetime.datetime.now(datetime.timezone.utc).isoformat(),'action':action,
             'message':redact(detail),'client':ip}
        with self.data_lock:
            self.audit_rows.append(row)
            fd=os.open(self.audit_path,os.O_WRONLY|os.O_CREAT|os.O_APPEND,0o600)
            with os.fdopen(fd,'a') as f:f.write(json.dumps(row,ensure_ascii=False)+'\n')

    def refresh(self):
        try:
            cfg=self.config()
            version=self.controller.request('/version')
            running=self.controller.request('/configs')
            raw_nodes=self.controller.request('/proxies').get('proxies',{})
            providers=self.controller.request('/providers/proxies').get('providers',{})
            for provider in providers.values():
                for node in provider.get('proxies',[]):
                    if isinstance(node,dict) and isinstance(node.get('name'),str):
                        raw_nodes[node['name']]=node
            conns=self.controller.request('/connections')
            traffic=self.controller.request('/traffic',timeout=4,line=True)
            memory=conns.get('memory') or self.process_memory()
            groups=[];nodes={}
            for name,n in raw_nodes.items():
                if 'all' in n:
                    if name!='GLOBAL':groups.append({'name':name,'type':n.get('type'),'now':n.get('now'),
                                                   'all':n.get('all',[])})
                else:
                    if name in ('COMPATIBLE','DIRECT','PASS','PASS-RULE','REJECT','REJECT-DROP'):continue
                    hist=n.get('history') or []
                    last=hist[-1] if hist else {}
                    nodes[name]={'name':name,'type':n.get('type',''),'udp':bool(n.get('udp')),
                                 'alive':n.get('alive'),'delay':last.get('delay'),'checkedAt':last.get('time')}
            order=[g['name'] for g in cfg.get('proxy-groups',[])]
            groups.sort(key=lambda g:order.index(g['name']) if g['name'] in order else 999)
            provider_rows=[]
            usage_by_id={r['id']:r.get('usage',{}) for r in self.subscriptions.list()}
            for name,p in providers.items():
                if p.get('vehicleType')=='Compatible':continue
                metadata=cfg.get('proxy-providers',{}).get(name,{})
                provider_rows.append({'name':name,'count':len(p.get('proxies',[])),
                    'updatedAt':p.get('updatedAt'),'interval':metadata.get('interval'),
                    'source':urlparse(metadata.get('url','')).hostname,
                    'usage':merge_usage(p.get('subscriptionInfo'),usage_by_id.get(name,{}))})
            connections=[]
            for c in (conns.get('connections') or [])[:300]:
                m=c.get('metadata') or {}
                connections.append({'id':c.get('id'),'host':m.get('host') or m.get('destinationIP') or '未知目标',
                    'source':m.get('sourceIP'),'port':m.get('destinationPort'),'network':m.get('network'),
                    'type':m.get('type'),'chains':c.get('chains',[]),'rule':c.get('rule'),
                    'rulePayload':c.get('rulePayload'),'upload':c.get('upload',0),
                    'download':c.get('download',0),'start':c.get('start')})
            now=time.time()
            self.history.append({'at':now,'up':traffic.get('up',0),'down':traffic.get('down',0)})
            self.snapshot={'online':True,'at':now,'version':version.get('version'),
                'managerVersion':VERSION,'mode':running.get('mode','rule'),
                'revision':self.store.read()['revision'],'groups':groups,'nodes':nodes,
                'providers':provider_rows,'connections':connections,'connectionCount':len(conns.get('connections') or []),
                'traffic':traffic,'uploadTotal':conns.get('uploadTotal',0),'downloadTotal':conns.get('downloadTotal',0),
                'memory':memory,'history':list(self.history),'ruleCount':len(self.store.read()['rules']),'devicePolicy':{k:v for k,v in (cfg.get(DEVICE_POLICY_KEY) or {'enabled':False}).items() if k!='rule'},
                'ports':{'mixed':cfg.get('mixed-port'),'controller':cfg.get('external-controller')},
                'gateway':self.gateway_label,'tun':bool((running.get('tun') or {}).get('enable'))}
        except Exception:
            self.snapshot={**self.snapshot,'online':False,'error':'暂时无法连接代理内核，正在重试'}

    def start_workers(self):
        def poll():
            while not self.stop.is_set():
                self.refresh();self.stop.wait(2)
        def logs():
            while not self.stop.is_set():
                try:
                    req=urllib.request.Request(self.controller.base+'/logs?level=info')
                    with self.controller.opener.open(req,timeout=20) as response:
                        while not self.stop.is_set():
                            line=response.readline(65536)
                            if not line:break
                            try:
                                row=json.loads(line)
                                self.logs.append({'time':datetime.datetime.now(datetime.timezone.utc).isoformat(),
                                                  'level':row.get('type','info'),'message':redact(row.get('payload',''))})
                            except ValueError:pass
                except Exception: self.stop.wait(2)
        for worker in (poll,logs): threading.Thread(target=worker,daemon=True).start()

    def device_state(self):
        cfg=self.config();result=discover(self.gateway_label)
        result.update({'deviceSites':True,'supported':bool(cfg.get('tun',{}).get('enable') and result['lanCIDR']),
                       'policy':{k:v for k,v in (cfg.get(DEVICE_POLICY_KEY) or {'enabled':False}).items() if k!='rule'},
                       'revision':self.store.read()['revision'],'mode':cfg.get('mode','rule')})
        return result

    def action(self,path,data,ip):
        if path in ('/api/plan/validate','/api/plan/apply'):
            state = self.device_state()
            if state['revision'] != data.get('revision'):
                raise ConflictError('配置已变更，请重新预览')
            plan = compile_plan(data.get('plan'), state, self.targets(), self.snapshot.get('nodes',{}))
            result = self.store.update_plan(plan, state['revision'], path.endswith('validate'))
            if path.endswith('apply'):
                self.audit('plan',f"统一方案 · {len(plan.get('assignments',[]))} 台设备",ip)
                self.refresh()
            return result
        if path=='/api/devices/apply':
            state=self.device_state()
            if data.get('enabled') and not state['supported']:raise RuleError('此部署无法识别TUN网关局域网，请检查运行方式')
            result=self.store.update_device_policy(data.get('enabled'),state['lanCIDR'],data.get('allowedIPs'),data.get('revision'))
            self.audit('devices','设备分流：'+('仅选中设备按规则分流' if data.get('enabled') else '全部设备按规则分流'),ip)
            self.refresh();return self.device_state()
        if path.startswith('/api/subscriptions/'):
            operation=path.rsplit('/',1)[-1]
            identifier=data.get('id')
            if operation=='import':
                result=self.subscriptions.import_source(data.get('name'),data.get('kind'),data.get('source'),data.get('interval',86400))
                self.audit('import','导入订阅 '+result['name']+'，等待启用',ip)
                return result
            if operation=='enable':
                result=self.subscriptions.set_enabled(identifier,data.get('enabled'),data.get('revision'))
                self.audit('subscription',('启用 ' if data.get('enabled') else '停用 ')+result['name'],ip)
            elif operation=='edit':
                result=self.subscriptions.edit(identifier,data.get('name'),data.get('interval',86400),data.get('revision'),data.get('source'))
                self.audit('subscription','编辑订阅 '+result['name'],ip)
            elif operation=='delete':
                result=self.subscriptions.delete(identifier,data.get('revision'));self.audit('subscription','订阅已移入回收站',ip)
            elif operation=='restore':
                result=self.subscriptions.restore(identifier);self.audit('subscription','已从回收站恢复订阅',ip)
            elif operation=='refresh':
                result=self.subscriptions.refresh(identifier);self.audit('subscription','刷新订阅 '+result['name'],ip)
            elif operation=='refresh-all':
                results=[]
                for row in self.subscriptions.list():
                    if row['deleted'] or row['kind']!='http':continue
                    try:self.subscriptions.refresh(row['id']);results.append({'id':row['id'],'name':row['name'],'ok':True})
                    except RuleError as e:results.append({'id':row['id'],'name':row['name'],'ok':False,'error':str(e)})
                self.audit('subscription','全部刷新：'+str(sum(r['ok'] for r in results))+'/'+str(len(results))+' 成功',ip)
                result={'results':results}
            else:raise LookupError()
            self.refresh();return result
        if path in ('/api/rules/validate','/api/rules/apply'):
            rules,revision=data.get('rules'),data.get('revision')
            if path.endswith('validate'):return self.store.check_rules(rules,revision,self.targets())
            result=self.store.update_rules(rules,revision,self.targets())
            self.audit('rules','已应用 '+str(len(rules))+' 条规则',ip)
            return result
        if path=='/api/rules/restore':
            result=self.store.restore(str(data.get('id','')),data.get('revision'),self.targets())
            self.audit('restore','已恢复规则历史版本',ip);return result
        if path=='/api/select':
            group,node=data.get('group'),data.get('node')
            raw=self.controller.request('/proxies').get('proxies',{})
            configured=[g['name'] for g in self.config().get('proxy-groups',[])]
            if not isinstance(group,str) or group not in configured or raw.get(group,{}).get('type')!='Selector':
                raise RuleError('请选择可手动切换的代理组')
            if not isinstance(node,str) or node not in raw[group].get('all',[]):raise RuleError('该节点不在代理组中')
            self.controller.request('/proxies/'+quote(group,safe=''),'PUT',{'name':node})
            self.audit('select',group+' → '+node,ip)
            self.refresh();return {'selected':node}
        if path=='/api/delay':
            name=data.get('name')
            raw=self.controller.request('/proxies').get('proxies',{})
            if not isinstance(name,str):raise RuleError('找不到该节点')
            endpoint='/proxies/'+quote(name,safe='')+'/delay'
            if name not in raw:
                providers=self.controller.request('/providers/proxies').get('providers',{})
                provider=next((key for key,p in providers.items() if any(n.get('name')==name for n in p.get('proxies',[]))),None)
                if provider is None:raise RuleError('找不到该节点')
                endpoint='/providers/proxies/'+quote(provider,safe='')+'/'+quote(name,safe='')+'/healthcheck'
            return self.controller.request(endpoint+'?'+
                urlencode({'url':'https://www.gstatic.com/generate_204','timeout':5000}),timeout=8)
        if path in ('/api/provider/update','/api/provider/test'):
            name=data.get('name')
            if not isinstance(name,str) or name not in self.config().get('proxy-providers',{}):raise RuleError('找不到订阅')
            suffix='/healthcheck' if path.endswith('test') else ''
            self.controller.request('/providers/proxies/'+quote(name,safe='')+suffix,
                                    'GET' if suffix else 'PUT',timeout=25)
            self.audit('subscription','订阅延迟测试完成' if suffix else '订阅已更新',ip)
            self.refresh();return {'ok':True}
        if path=='/api/mode':
            mode=data.get('mode')
            if mode not in ('rule','global','direct'):raise RuleError('代理模式无效')
            if data.get('revision')!=self.store.read()['revision']:
                raise ConflictError('配置已更新，请刷新后切换模式')
            if mode=='global' and (self.config().get(DEVICE_POLICY_KEY,{}).get('enabled') or self.config().get(PLAN_KEY)):
                raise RuleError('设备分流启用时不能使用全局代理；请保留规则模式')
            previous_global=None
            if mode=='global':
                groups=self.config().get('proxy-groups',[])
                if groups:
                    previous_global=self.controller.request('/proxies/GLOBAL').get('now')
                    self.controller.request('/proxies/GLOBAL','PUT',{'name':groups[0]['name']})
            try:
                result=self.store.update_mode(mode,data.get('revision'))
            except Exception:
                if previous_global:
                    self.controller.request('/proxies/GLOBAL','PUT',{'name':previous_global})
                raise
            self.audit('mode','代理模式 → '+str(mode),ip);self.refresh();return result
        if path=='/api/connection/close':
            identifier=data.get('id')
            if not isinstance(identifier,str) or not re.fullmatch(r'[a-zA-Z0-9-]{1,100}',identifier):raise RuleError('连接编号无效')
            self.controller.request('/connections/'+quote(identifier,safe=''),'DELETE')
            self.audit('connection','关闭一条连接',ip);return {'ok':True}
        raise LookupError()

def make_server(app, address):
    class Handler(BaseHTTPRequestHandler):
        server_version='GatewayManager'
        def log_message(self,*args):pass
        def setup(self):
            super().setup();self.connection.settimeout(15)
        def reply(self,status,data,headers=None):
            raw=json.dumps(data,ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header('Content-Type','application/json; charset=utf-8')
            self.send_header('Content-Length',str(len(raw)))
            self.send_header('Cache-Control','no-store')
            self.send_header('X-Content-Type-Options','nosniff')
            for k,v in (headers or {}).items():self.send_header(k,v)
            self.end_headers();self.wfile.write(raw)
        def host_ok(self):
            return self.headers.get('Host') in {urlparse(o).netloc for o in app.origins}
        def session(self):
            cookie=SimpleCookie()
            try:cookie.load(self.headers.get('Cookie','')[:8192])
            except Exception:return '',None
            token=cookie.get('gateway_session')
            token=token.value if token else ''
            return token,app.sessions.get(token)
        def do_GET(self):
            try:self.get()
            except (BrokenPipeError,ConnectionResetError):pass
            except Exception:self.reply(503,{'error':'服务暂时不可用，请稍后重试'})
        def get(self):
            if not self.host_ok():return self.reply(403,{'error':'无效的访问地址'})
            path=urlparse(self.path).path
            _,session=self.session()
            if path=='/api/session':return self.reply(200,{'authenticated':bool(session),'csrf':session['csrf'] if session else None})
            if path.startswith('/api/'):
                if not session:return self.reply(401,{'error':'请先登录管理页面'})
                if path=='/api/state':return self.reply(200,app.snapshot)
                if path=='/api/devices':return self.reply(200,app.device_state())
                if path=='/api/rules':
                    with app.store.locked():
                        return self.reply(200,{**app.store.read(),'targets':app.targets(),'history':app.store.history(),
                                               'plan':app.config().get(PLAN_KEY) or {}})
                if path=='/api/logs':return self.reply(200,{'logs':list(app.logs),'audit':list(app.audit_rows)})
                if path=='/api/subscriptions':
                    rows=app.subscriptions.list()
                    live={p['name']:p for p in app.snapshot.get('providers',[])}
                    for row in rows:
                        if row['id'] in live:
                            row['count']=live[row['id']]['count'];row['updatedAt']=live[row['id']].get('updatedAt')
                            row['usage']=live[row['id']].get('usage') or row.get('usage',{})
                    return self.reply(200,{'items':rows,'revision':app.store.read()['revision']})
                return self.reply(404,{'error':'接口不存在'})
            requested=(app.static_dir/unquote(path).lstrip('/')).resolve()
            if not requested.is_relative_to(app.static_dir):return self.reply(404,{'error':'文件不存在'})
            if path=='/' or not requested.is_file():requested=app.static_dir/'index.html'
            if not requested.is_file():return self.reply(404,{'error':'前端尚未构建'})
            raw=requested.read_bytes()
            self.send_response(200)
            self.send_header('Content-Type',mimetypes.guess_type(str(requested))[0] or 'application/octet-stream')
            self.send_header('Content-Length',str(len(raw)))
            self.send_header('Cache-Control','no-cache' if requested.name=='index.html' else 'public, max-age=86400')
            self.send_header('X-Content-Type-Options','nosniff')
            self.send_header('X-Frame-Options','DENY')
            self.send_header('Referrer-Policy','no-referrer')
            self.send_header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
            self.end_headers();self.wfile.write(raw)
        def do_POST(self):
            try:self.post()
            except ConflictError as e:self.reply(409,{'error':str(e)})
            except RuleError as e:self.reply(422,{'error':str(e)})
            except LookupError:self.reply(404,{'error':'接口不存在'})
            except (BrokenPipeError,ConnectionResetError):pass
            except urllib.error.HTTPError as e:self.reply(502,{'error':'代理内核未接受操作，请刷新后重试','code':e.code})
            except Exception:self.reply(503,{'error':'操作未完成，请稍后重试'})
        def post(self):
            if not self.host_ok() or not valid_origin(self.headers.get('Origin'),app.origins):
                return self.reply(403,{'error':'请求来源不受信任'})
            if self.headers.get('Content-Type','').split(';')[0]!='application/json':
                return self.reply(415,{'error':'请求应使用 JSON'})
            try:size=int(self.headers.get('Content-Length','0'))
            except ValueError:return self.reply(400,{'error':'请求大小无效'})
            if not 0<size<=MAX_BODY:return self.reply(413,{'error':'请求过大或为空'})
            try:data=json.loads(self.rfile.read(size))
            except (ValueError,UnicodeError):return self.reply(400,{'error':'请求格式无效'})
            if not isinstance(data,dict):return self.reply(400,{'error':'请求格式无效'})
            path=urlparse(self.path).path;ip=self.client_address[0]
            if path=='/api/login':
                with app.auth_lock:
                    if not app.limiter.allowed(ip):return self.reply(429,{'error':'尝试过于频繁，请一分钟后再试'})
                    if not verify_password(app.auth,data.get('password')):
                        app.limiter.failure(ip);return self.reply(401,{'error':'管理口令不正确'})
                    app.limiter.success(ip)
                    old,_=self.session();app.sessions.remove(old)
                    token,csrf=app.sessions.create()
                return self.reply(200,{'csrf':csrf,'authenticated':True},
                    {'Set-Cookie':f'gateway_session={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200'})
            token,session=self.session()
            if not session:return self.reply(401,{'error':'登录已过期，请重新登录'})
            if not hmac.compare_digest(self.headers.get('X-CSRF-Token',''),session['csrf']):
                return self.reply(403,{'error':'会话校验失败，请刷新页面'})
            if path=='/api/password':
                with app.auth_lock:
                    if not app.sessions.get(token):return self.reply(401,{'error':'登录已过期，请重新登录'})
                    if not app.password_limiter.allowed(ip):return self.reply(429,{'error':'尝试过于频繁，请一分钟后再试'})
                    new=data.get('newPassword')
                    if not isinstance(new,str) or not 8<=len(new)<=128:
                        raise RuleError('新密码需要 8–128 个字符')
                    if new!=data.get('confirmPassword'):raise RuleError('两次输入的新密码不一致')
                    if not verify_password(app.auth,data.get('currentPassword')):
                        app.password_limiter.failure(ip);raise RuleError('当前密码不正确')
                    record=password_record(new)
                    atomic_write(app.auth_path,json.dumps(record).encode())
                    app.auth=record
                    app.password_limiter.success(ip)
                    app.sessions.revoke_all()
                # Do not turn a successful credential update into an error if audit storage fails.
                try:app.audit('password','管理密码已修改，所有会话已退出',ip)
                except OSError:pass
                return self.reply(200,{'ok':True},{'Set-Cookie':'gateway_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'})
            if path=='/api/logout':
                app.sessions.remove(token)
                return self.reply(200,{'ok':True},{'Set-Cookie':'gateway_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'})
            return self.reply(200,app.action(path,data,ip))
    class LimitedServer(ThreadingHTTPServer):
        slots=threading.BoundedSemaphore(16)
        def process_request(self,request,client_address):
            if not self.slots.acquire(blocking=False):
                self.shutdown_request(request);return
            try:super().process_request(request,client_address)
            except Exception:self.slots.release();raise
        def process_request_thread(self,request,client_address):
            try:super().process_request_thread(request,client_address)
            finally:self.slots.release()
    server=LimitedServer(address,Handler)
    server.daemon_threads=True
    return server

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--bind',default='127.0.0.1')
    parser.add_argument('--port',type=int,default=8080)
    parser.add_argument('--gateway-label')
    parser.add_argument('--config',default='/etc/mihomo/config.yaml')
    parser.add_argument('--state',default='/etc/gateway-manager')
    parser.add_argument('--auth',default='/etc/gateway-manager/auth.json')
    parser.add_argument('--static',default=str(Path(__file__).resolve().parent.parent/'dist'))
    parser.add_argument('--upstream',default='http://127.0.0.1:9090')
    parser.add_argument('--origin',action='append')
    parser.add_argument('--mihomo-bin',default='/usr/bin/mihomo')
    args=parser.parse_args()
    app=App(config_path=args.config,state_dir=args.state,auth_file=args.auth,static_dir=args.static,
            upstream=args.upstream,origins=set(args.origin or [f'http://{args.bind}:{args.port}']),mihomo_bin=args.mihomo_bin,gateway_label=args.gateway_label or args.bind)
    app.start_workers()
    server=make_server(app,(args.bind,args.port))
    print(f'Gateway manager listening on {args.bind}:{args.port}',flush=True)
    try:server.serve_forever()
    finally:app.stop.set();server.server_close()

if __name__=='__main__':main()
