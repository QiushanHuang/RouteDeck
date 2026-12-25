"""Versioned, validated rule updates for the existing gateway."""
from pathlib import Path
import hashlib
import contextlib
import datetime
import fcntl
import ipaddress
import json
import os
import re
import tempfile
import threading
import uuid
import yaml

class RuleError(ValueError):
    pass

class ConflictError(RuleError):
    pass

PLAN_KEY='x-network-console'
DEVICE_POLICY_KEY='x-homegateway-device-policy'

def user_rules(config):
    rules=config['rules'];policy=config.get(DEVICE_POLICY_KEY) or {}
    prefix = (config.get(PLAN_KEY) or {}).get('prefix',[])
    if prefix:
        if policy.get('enabled') or rules[:len(prefix)] != prefix:
            raise ConflictError('公共策略已在外部修改，请先检查网关配置')
        return rules[len(prefix):]
    if policy.get('enabled'):
        if not rules or rules[0]!=policy.get('rule'):raise ConflictError('设备分流规则被外部修改，请先检查网关配置')
        return rules[1:]
    return rules

def device_policy(enabled,network,addresses):
    if not isinstance(enabled,bool):raise RuleError('设备策略状态无效')
    if not enabled:return {'enabled':False}
    try:
        lan=ipaddress.ip_network(network,strict=True)
        if lan.version!=4 or lan.prefixlen<16 or lan.prefixlen>30:raise ValueError()
        if not isinstance(addresses,list) or not 1<=len(addresses)<=128:raise ValueError()
        ips=sorted(set(str(ipaddress.IPv4Address(x)) for x in addresses),key=ipaddress.IPv4Address)
        if any(ipaddress.ip_address(x) not in lan or ipaddress.ip_address(x) in (lan.network_address,lan.broadcast_address) for x in ips):raise ValueError()
    except (ValueError,TypeError):raise RuleError('请选择该局域网内至少一台设备，最多128台')
    parts=['(SRC-IP-CIDR,'+str(lan)+')']+['(NOT,((SRC-IP-CIDR,'+ip+'/32)))' for ip in ips]
    return {'enabled':True,'lanCIDR':str(lan),'allowedIPs':ips,'rule':'AND,('+','.join(parts)+'),DIRECT'}

def validate_rules(rules, targets):
    if not isinstance(rules, list) or not 1 <= len(rules) <= 5000:
        raise RuleError("规则数量应为 1–5000 条")
    result = []
    for i, raw in enumerate(rules):
        if not isinstance(raw, str) or len(raw) > 1024 or any(ord(c) < 32 for c in raw):
            raise RuleError(f"第 {i+1} 条规则包含无效字符")
        parts = [p.strip() for p in raw.split(',')]
        kind = parts[0].upper()
        if kind == 'MATCH':
            if len(parts) != 2 or i != len(rules)-1:
                raise RuleError("只能在最后保留一条 MATCH 兜底规则")
            target = parts[1]
        else:
            if len(parts) not in (3, 4) or not parts[1]:
                raise RuleError(f"第 {i+1} 条规则格式不完整")
            value, target = parts[1:3]
            if kind in ('DOMAIN', 'DOMAIN-SUFFIX'):
                try:
                    domain = value.encode('idna').decode('ascii')
                except UnicodeError:
                    raise RuleError(f"第 {i+1} 条域名格式无效")
                if not re.fullmatch(r'[A-Za-z0-9_](?:[A-Za-z0-9_.-]{0,251}[A-Za-z0-9_])?', domain):
                    raise RuleError(f"第 {i+1} 条请输入域名，不要包含协议、路径或通配符")
            elif kind == 'DOMAIN-KEYWORD':
                if any(c in value for c in '/:\\') or re.search(r'\s', value):
                    raise RuleError(f"第 {i+1} 条域名关键词无效")
            elif kind in ('IP-CIDR', 'IP-CIDR6', 'SRC-IP-CIDR'):
                try:
                    network = ipaddress.ip_network(value, strict=False)
                    if (kind == 'IP-CIDR6') != (network.version == 6): raise ValueError()
                except ValueError:
                    raise RuleError(f"第 {i+1} 条 IP 网段无效")
            elif kind == 'GEOIP':
                if not re.fullmatch(r'[A-Za-z]{2}|LAN', value): raise RuleError("GEOIP 需填写国家代码")
            elif kind in ('DST-PORT','SRC-PORT'):
                if not value.isdigit() or not 1 <= int(value) <= 65535: raise RuleError("端口应为 1–65535")
            else:
                raise RuleError(f"暂不支持编辑规则类型 {kind}")
            if len(parts) == 4 and (parts[3] != 'no-resolve' or kind not in ('IP-CIDR','IP-CIDR6','SRC-IP-CIDR','GEOIP')):
                raise RuleError(f"第 {i+1} 条附加参数无效")
        if target not in targets: raise RuleError(f"第 {i+1} 条的策略不存在：{target}")
        result.append(','.join([kind, *parts[1:]]))
    if not result[-1].startswith('MATCH,'): raise RuleError("最后需要一条 MATCH 兜底规则")
    return result

def atomic_write(path, raw):
    path = Path(path)
    fd, tmp = tempfile.mkstemp(prefix='.gateway-write-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as f:
            os.fchmod(f.fileno(), 0o600)
            f.write(raw)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
        directory = os.open(path.parent, os.O_RDONLY)
        try: os.fsync(directory)
        finally: os.close(directory)
    finally:
        if os.path.exists(tmp): os.unlink(tmp)

class ConfigStore:
    def __init__(self, path, state, validate, reload):
        self.path, self.state = Path(path), Path(state)
        self.validate, self.reload = validate, reload
        self.state.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.lock = threading.RLock()

    @contextlib.contextmanager
    def locked(self):
        with self.lock, (self.state/'config.lock').open('a') as f:
            fcntl.flock(f, fcntl.LOCK_EX)
            try: yield
            finally: fcntl.flock(f, fcntl.LOCK_UN)

    def read(self):
        raw = self.path.read_bytes()
        config = yaml.safe_load(raw)
        return {"revision": hashlib.sha256(raw).hexdigest(), "rules": user_rules(config), "mode": config.get('mode','rule')}

    def _candidate(self, changes, revision):
        original = self.path.read_bytes()
        if revision != hashlib.sha256(original).hexdigest():
            raise ConflictError("配置已被其他操作更新，请刷新后再保存；当前草稿仍保留")
        config = yaml.safe_load(original)
        user_rules(config)
        policy=config.get(DEVICE_POLICY_KEY) or {}
        prefix = (config.get(PLAN_KEY) or {}).get('prefix',[])
        if prefix and DEVICE_POLICY_KEY in changes:
            raise RuleError('请先在网络管理台撤销统一方案，再修改旧版白名单')
        if prefix and PLAN_KEY not in changes and 'rules' in changes:
            changes = {**changes, 'rules':prefix+changes['rules']}
        if changes.get('mode')=='global' and (policy.get('enabled') or prefix):
            raise RuleError('设备分流启用时请使用规则模式；全局模式会绕过设备限制')
        if 'rules' in changes and DEVICE_POLICY_KEY not in changes and policy.get('enabled'):
            changes={**changes,'rules':[policy['rule']]+changes['rules']}
        config.update(changes)
        raw = yaml.safe_dump(config, allow_unicode=True, sort_keys=False).encode()
        fd, name = tempfile.mkstemp(prefix='.gateway-check-', suffix='.yaml', dir=self.path.parent)
        try:
            with os.fdopen(fd, 'wb') as f:
                os.fchmod(f.fileno(), 0o600)
                f.write(raw)
            self.validate(Path(name))
        finally:
            os.unlink(name)
        if self.path.read_bytes() != original:
            raise ConflictError("校验期间配置发生变化，请刷新后重试")
        return original, raw

    def check_rules(self, rules, revision, targets):
        normalized = validate_rules(rules, targets)
        with self.locked(): self._candidate({'rules': normalized}, revision)
        return {'valid': True, 'count': len(normalized), 'revision': revision}

    def _commit(self, changes, revision, save_version):
        with self.locked():
            original, candidate = self._candidate(changes, revision)
            version = str(uuid.uuid4())
            if save_version:
                before = user_rules(yaml.safe_load(original))
                record = {'id': version, 'at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
                          'count': len(before), 'rules': before}
                atomic_write(self.state/(version+'.json'), json.dumps(record, ensure_ascii=False).encode())
            atomic_write(self.path, candidate)
            try:
                self.reload()
            except Exception as exc:
                atomic_write(self.path, original)
                try: self.reload()
                except Exception:
                    raise RuleError("应用失败，原配置文件已还原，但内核恢复尚未确认，请检查网关") from exc
                raise RuleError("应用失败，已恢复原配置与运行状态") from exc
            return {**self.read(), 'backup': version if save_version else None}

    def update_plan(self, plan, revision, preview=False):
        with self.lock:
            cfg = yaml.safe_load(self.path.read_bytes())
            if (cfg.get(DEVICE_POLICY_KEY) or {}).get('enabled'):
                raise RuleError('请先关闭旧版设备白名单')
            changes = {PLAN_KEY: plan, 'rules':plan.get('prefix', [])+user_rules(cfg)}
            if preview:
                with self.locked():
                    self._candidate(changes, revision)
                return {'prefix':plan.get('prefix', []), 'revision':revision}
            return self._commit(changes, revision, False)

    def update_rules(self, rules, revision, targets):
        return self._commit({'rules': validate_rules(rules, targets)}, revision, True)

    def update_mode(self, mode, revision):
        if mode not in ('rule','global','direct'): raise RuleError('代理模式无效')
        return self._commit({'mode': mode}, revision, False)

    def update_providers(self, providers, groups, revision):
        return self._commit({'proxy-providers':providers,'proxy-groups':groups},revision,False)

    def update_device_policy(self,enabled,network,addresses,revision):
        policy=device_policy(enabled,network,addresses)
        with self.lock:
            config=yaml.safe_load(self.path.read_bytes())
            if enabled and (not config.get('tun',{}).get('enable') or config.get('mode','rule')=='global'):
                raise RuleError('设备分流需要已配置的TUN网关，并使用规则或暂停代理模式')
            base=user_rules(config)
            return self._commit({DEVICE_POLICY_KEY:policy,'rules':([policy['rule']] if enabled else [])+base},revision,False)

    def history(self):
        records=[]
        for path in self.state.glob('*.json'):
            try:
                r=json.loads(path.read_text())
                records.append({k:r[k] for k in ('id','at','count')})
            except (ValueError,KeyError): continue
        return sorted(records,key=lambda r:r['at'],reverse=True)[:30]

    def restore(self, version, revision, targets):
        if not re.fullmatch(r'[a-f0-9-]{36}', version): raise RuleError('版本编号无效')
        path=self.state/(version+'.json')
        if not path.is_file(): raise RuleError('找不到该历史版本')
        return self.update_rules(json.loads(path.read_text())['rules'], revision, targets)
