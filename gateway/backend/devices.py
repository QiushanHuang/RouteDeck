"""Read-only LAN discovery. No router credentials or active network scanning."""
import ipaddress,re,subprocess

def discover(gateway):
    try:
        addresses=subprocess.run(['ip','-4','-o','addr','show'],capture_output=True,text=True,timeout=3,check=True).stdout
        neighbors=subprocess.run(['ip','-4','neigh','show'],capture_output=True,text=True,timeout=3,check=True).stdout
    except (OSError,subprocess.SubprocessError):return {'lanCIDR':None,'gateway':gateway,'devices':[]}
    lan=None;interface=None
    for line in addresses.splitlines():
        match=re.search(r'^\d+:\s+(\S+)\s+inet\s+([\d./]+)',line)
        if match:
            addr=ipaddress.ip_interface(match[2])
            if str(addr.ip)==gateway:lan=addr.network;interface=match[1];break
    if lan is None:return {'lanCIDR':None,'gateway':gateway,'devices':[]}
    devices=[]
    for line in neighbors.splitlines():
        match=re.match(r'([\d.]+)\s+dev\s+(\S+)\s+lladdr\s+([a-fA-F0-9:]+)\s+(\S+)',line)
        if not match or match[2]!=interface:continue
        ip=ipaddress.ip_address(match[1])
        if ip not in lan or str(ip)==gateway:continue
        devices.append({'ip':str(ip),'mac':match[3].lower(),'status':match[4],
                        'recent':match[4] in ('REACHABLE','DELAY','PROBE','PERMANENT')})
    devices.sort(key=lambda x:(not x['recent'],ipaddress.ip_address(x['ip'])))
    return {'lanCIDR':str(lan),'gateway':gateway,'devices':devices}
