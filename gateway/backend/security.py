import time
import secrets
import hashlib
import hmac
import threading
from collections import defaultdict

def password_record(password):
    salt=secrets.token_hex(24)
    iterations=310000
    digest=hashlib.pbkdf2_hmac('sha256',password.encode(),bytes.fromhex(salt),iterations).hex()
    return {'algorithm':'pbkdf2-sha256','salt':salt,'iterations':iterations,'digest':digest}

def verify_password(record, password):
    try:
        if not isinstance(password,str) or len(password)>1024: return False
        if record['algorithm']!='pbkdf2-sha256':return False
        digest=hashlib.pbkdf2_hmac('sha256',password.encode(),bytes.fromhex(record['salt']),record['iterations']).hex()
        return hmac.compare_digest(digest,record['digest'])
    except (KeyError,ValueError,TypeError): return False

def valid_origin(origin, allowed):
    return isinstance(origin,str) and origin in allowed

class Sessions:
    def __init__(self, ttl=43200, clock=time.monotonic):
        self.ttl, self.clock, self.items = ttl, clock, {}
        self.lock=threading.Lock()
    def create(self):
        token, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(24)
        with self.lock:
            self.items={k:v for k,v in self.items.items() if v['expires']>self.clock()}
            if len(self.items)>=1000:self.items.pop(next(iter(self.items)))
            self.items[token] = {'csrf':csrf,'expires':self.clock()+self.ttl}
        return token,csrf
    def get(self, token):
        with self.lock:
            value=self.items.get(token)
            if value and value['expires']<=self.clock():
                self.items.pop(token,None)
                return None
            return value
    def remove(self, token):
        with self.lock:self.items.pop(token,None)
    def revoke_all(self):
        with self.lock:self.items.clear()

class LoginLimiter:
    def __init__(self, clock=time.monotonic):
        self.clock=clock
        self.attempts=defaultdict(list)
        self.lock=threading.Lock()
    def allowed(self, ip):
        with self.lock:
            self.attempts[ip]=[t for t in self.attempts[ip] if self.clock()-t<60]
            return len(self.attempts[ip])<6
    def failure(self, ip):
        with self.lock:self.attempts[ip].append(self.clock())
    def success(self, ip):
        with self.lock:self.attempts.pop(ip,None)
