"""Compile the shared overlay separately from user-edited Mihomo rules."""
import ipaddress,re
from rules import RuleError, validate_rules

KEY = 'x-network-console'
PRIVATE = ['10.0.0.0/8','172.16.0.0/12','192.168.0.0/16','127.0.0.0/8','169.254.0.0/16','224.0.0.0/4']


def compile_plan(plan, state, targets, nodes):
    if not isinstance(plan, dict):
        raise RuleError('网络方案无效')
    assignments = plan.get('assignments')
    domains = plan.get('domains')
    if not isinstance(assignments, list) or len(assignments)>128 or not isinstance(domains,list) or len(domains)>500:
        raise RuleError('最多支持 128 台设备、500 条域名规则')
    if not assignments and not domains:
        return {}
    if state['mode'] != 'rule' or state['policy']['enabled'] or not state['supported']:
        raise RuleError('请先启用网关规则模式并关闭旧版设备白名单')
    lan = ipaddress.ip_network(state['lanCIDR'])
    seen = set()
    devices = []
    routes = []
    identities = {d['ip']:d['mac'].lower() for d in state['devices']}
    for item in assignments:
        if not isinstance(item,dict):
            raise RuleError('设备格式错误')
        try:
            ip = ipaddress.IPv4Address(str(item.get('ip')))
            if ip not in lan or ip in (lan.network_address,lan.broadcast_address) or str(ip) == state['gateway'] or ip in seen:
                raise ValueError()
        except ValueError:
            raise RuleError('请核对设备 IP、网段和重复地址') from None
        seen.add(ip)
        target = item.get('target')
        def validate_target(value):
            if (not isinstance(value,str) or not value or ',' in value or not value.isprintable()
                    or (value not in targets and value not in nodes)):
                raise RuleError('该设备出口已不可用，请重新选择')
        sites = item.get('sites',[])
        if not isinstance(sites,list) or len(sites)>32 or (not sites and not target):
            raise RuleError('每台设备最多设置 32 条网站规则，至少选择一个出口或网站')
        checked_sites = []
        for site in sites:
            if not isinstance(site,dict):
                raise RuleError('网站规则格式无效')
            domain = site.get('domain')
            exit_name = site.get('target')
            validate_target(exit_name)
            if not isinstance(domain,str) or ',' in domain or '(' in domain or ')' in domain:
                raise RuleError('请填写有效的域名')
            if not re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:[.][a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+',domain) or len(domain)>253:
                raise RuleError('请填写有效的英文域名')
            if any(x['domain']==domain for x in checked_sites):
                raise RuleError('同一设备不能重复设置同一网站')
            checked_sites.append(dict(domain=domain,target=exit_name))
        checked_sites.sort(key=lambda x:-len(x['domain']))
        for site in checked_sites:
            routes.append(f"AND,((SRC-IP-CIDR,{ip}/32),(DOMAIN-SUFFIX,{site['domain']})),{site['target']}")
        if target != '':
            validate_target(target)
            routes.append(f'SRC-IP-CIDR,{ip}/32,{target}')
        mac = item.get('mac','')
        if not isinstance(mac,str) or len(mac)>17 or (mac and identities.get(str(ip),mac.lower()) != mac.lower()):
            raise RuleError(f'{ip} 的设备身份已变更，请重新确认')
        devices.append(dict(ip=str(ip),target=target,mac=mac,sites=checked_sites))
    if len(routes)>2000:
        raise RuleError('设备规则总数超过 2000')
    if any(not isinstance(d,str) or not d.startswith(('DOMAIN,','DOMAIN-SUFFIX,')) for d in domains):
        raise RuleError('公共规则仅支持域名')
    checked = validate_rules(domains+['MATCH,DIRECT'], targets)[:-1]
    prefix = [f'IP-CIDR,{cidr},DIRECT,no-resolve' for cidr in PRIVATE] if routes else []
    return {'assignments':devices,'domains':checked,'prefix':prefix+routes+checked}
