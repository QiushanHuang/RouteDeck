import http.client
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
import yaml
from security import password_record,verify_password
from server import App,make_server
from rules import ConflictError

class HTTPBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        base=Path(self.tmp.name)
        config=base/'config.yaml'
        config.write_text(yaml.safe_dump({'rules':['MATCH,DIRECT'],'mode':'rule',
            'proxy-groups':[{'name':'机场','type':'select','proxies':['DIRECT']}],
            'proxy-providers':{'airport':{'url':'https://secret.invalid/never-send-to-client'}}}))
        auth=base/'auth.json';auth.write_text(json.dumps(password_record('test-password')))
        self.app=App(config_path=config,state_dir=base/'state',static_dir=base,
                     auth_file=auth,upstream='http://127.0.0.1:1',origins=set(),mihomo_bin='mihomo')
        self.http=make_server(self.app,('127.0.0.1',0))
        self.port=self.http.server_address[1]
        self.origin=f'http://127.0.0.1:{self.port}'
        self.app.origins={self.origin}
        self.thread=threading.Thread(target=self.http.serve_forever,daemon=True);self.thread.start()

    def tearDown(self):
        self.http.shutdown();self.http.server_close();self.tmp.cleanup()

    def request(self,method,path,data=None,headers=None):
        conn=http.client.HTTPConnection('127.0.0.1',self.port,timeout=5)
        h={'Origin':self.origin,'Content-Type':'application/json',**(headers or {})}
        conn.request(method,path,json.dumps(data) if data is not None else None,h)
        response=conn.getresponse();body=response.read();out=(response.status,dict(response.getheaders()),body)
        conn.close();return out

    def login(self):
        status,headers,body=self.request('POST','/api/login',{'password':'test-password'})
        self.assertEqual(status,200,body)
        return headers['Set-Cookie'].split(';')[0],json.loads(body)['csrf']

    def test_private_endpoints_require_login(self):
        self.assertEqual(self.request('GET','/api/rules')[0],401)

    def test_cross_origin_and_rebinding_hosts_are_rejected(self):
        self.assertEqual(self.request('POST','/api/login',{'password':'test-password'},{'Origin':'https://evil.invalid'})[0],403)
        self.assertEqual(self.request('GET','/api/session',headers={'Host':'evil.invalid'})[0],403)

    def test_session_cookie_and_csrf_protect_changes(self):
        cookie,csrf=self.login()
        self.assertEqual(self.request('POST','/api/rules/validate',{'rules':['MATCH,DIRECT'],'revision':'bad'},{'Cookie':cookie})[0],403)
        status,_,body=self.request('GET','/api/rules',headers={'Cookie':cookie})
        self.assertEqual(status,200,body)
        self.assertNotIn(b'never-send-to-client',body)
        self.assertEqual(self.request('POST','/api/logout',{}, {'Cookie':cookie,'X-CSRF-Token':csrf})[0],200)
        self.assertEqual(self.request('GET','/api/rules',headers={'Cookie':cookie})[0],401)

    def test_wrong_password_fails(self):
        self.assertEqual(self.request('POST','/api/login',{'password':'wrong'})[0],401)

    def test_device_api_is_authenticated_and_global_mode_cannot_bypass_policy(self):
        self.assertEqual(self.request('GET','/api/devices')[0],401)
        cookie,csrf=self.login();headers={'Cookie':cookie,'X-CSRF-Token':csrf}
        cfg=self.app.config();cfg['tun']={'enable':True};self.app.config_path.write_text(yaml.safe_dump(cfg))
        self.app.store.validate=lambda p:None;self.app.store.reload=lambda:None
        inventory={'lanCIDR':'192.0.2.0/24','gateway':'192.0.2.1','devices':[]}
        with patch('server.discover',return_value=inventory.copy()):
            status,_,body=self.request('GET','/api/devices',headers=headers)
            self.assertEqual(status,200)
            payload={'enabled':True,'allowedIPs':['192.0.2.10'],'revision':json.loads(body)['revision']}
            self.assertEqual(self.request('POST','/api/devices/apply',payload,{'Cookie':cookie})[0],403)
            self.assertEqual(self.request('POST','/api/devices/apply',payload,headers)[0],200)
        revision=self.app.store.read()['revision']
        with patch.object(self.app.controller,'request',side_effect=AssertionError('No selector mutation allowed')):
            self.assertEqual(self.request('POST','/api/mode',{'mode':'global','revision':revision},headers)[0],422)

    def test_network_plan_http(self):
        cookie,csrf=self.login()
        headers={'Cookie':cookie,'X-CSRF-Token':csrf}
        cfg=self.app.config()
        cfg['tun']={'enable':True}
        self.app.config_path.write_text(yaml.safe_dump(cfg))
        self.app.store.validate=lambda p:None
        self.app.store.reload=lambda:None
        self.app.refresh=lambda:None
        inventory={'lanCIDR':'192.0.2.0/24','gateway':'192.0.2.1','devices':[]}
        with patch('server.discover',return_value=inventory):
            revision=self.app.store.read()['revision']
            payload={'revision':revision,'plan':{'domains':[], 'assignments':[{'ip':'192.0.2.10','target':'机场'}]}}
            self.assertEqual(self.request('POST','/api/plan/apply',payload,{'Cookie':cookie})[0],403)
            status,_,body=self.request('POST','/api/plan/validate',payload,headers)
            self.assertEqual(status,200,body)
            self.assertEqual(self.app.store.read()['revision'],revision)
            status,_,body=self.request('POST','/api/plan/apply',payload,headers)
            self.assertEqual(status,200,body)
            self.assertEqual(self.request('POST','/api/plan/apply',payload,headers)[0],409)
            result=json.loads(self.request('GET','/api/rules',headers=headers)[2])
            self.assertEqual(result['rules'],['MATCH,DIRECT'])
            self.assertEqual(result['plan']['prefix'][-1],'SRC-IP-CIDR,192.0.2.10/32,机场')

    def test_password_change_persists_hash_and_revokes_all_sessions(self):
        first,csrf=self.login();second,_=self.login()
        payload={'currentPassword':'test-password','newPassword':'new test passphrase','confirmPassword':'new test passphrase'}
        status,headers,body=self.request('POST','/api/password',payload,{'Cookie':first,'X-CSRF-Token':csrf})
        self.assertEqual(status,200,body)
        self.assertIn('Max-Age=0',headers['Set-Cookie'])
        for cookie in (first,second):
            self.assertEqual(self.request('GET','/api/rules',headers={'Cookie':cookie})[0],401)
        self.assertEqual(self.request('POST','/api/login',{'password':'test-password'})[0],401)
        self.assertEqual(self.request('POST','/api/login',{'password':'new test passphrase'})[0],200)
        saved=(Path(self.tmp.name)/'auth.json').read_text()
        self.assertTrue(verify_password(json.loads(saved),'new test passphrase'))
        self.assertNotIn('new test passphrase',saved)
        self.assertEqual((Path(self.tmp.name)/'auth.json').stat().st_mode&0o777,0o600)
        self.assertNotIn('test-password',self.app.audit_path.read_text())
        self.assertNotIn('new test passphrase',self.app.audit_path.read_text())

    def test_password_change_requires_session_csrf_current_password_and_confirmation(self):
        payload={'currentPassword':'test-password','newPassword':'new-password','confirmPassword':'new-password'}
        self.assertEqual(self.request('POST','/api/password',payload)[0],401)
        cookie,csrf=self.login();headers={'Cookie':cookie,'X-CSRF-Token':csrf}
        self.assertEqual(self.request('POST','/api/password',payload,{'Cookie':cookie})[0],403)
        original=(Path(self.tmp.name)/'auth.json').read_bytes()
        for change in ({'currentPassword':'wrong'},{'confirmPassword':'different'},
                       {'newPassword':'short','confirmPassword':'short'},
                       {'newPassword':'x'*129,'confirmPassword':'x'*129}):
            with self.subTest(change=tuple(change)):
                self.assertEqual(self.request('POST','/api/password',payload|change,headers)[0],422)
                self.assertEqual((Path(self.tmp.name)/'auth.json').read_bytes(),original)
        self.assertEqual(self.request('GET','/api/rules',headers={'Cookie':cookie})[0],200)

    def test_failed_password_persistence_keeps_existing_login_and_sessions(self):
        cookie,csrf=self.login()
        with patch('server.atomic_write',side_effect=OSError('test storage failure')):
            status,_,_=self.request('POST','/api/password',
                {'currentPassword':'test-password','newPassword':'new-password','confirmPassword':'new-password'},
                {'Cookie':cookie,'X-CSRF-Token':csrf})
        self.assertEqual(status,503)
        self.assertTrue(verify_password(self.app.auth,'test-password'))
        self.assertEqual(self.request('GET','/api/rules',headers={'Cookie':cookie})[0],200)

    def test_current_password_attempts_are_rate_limited(self):
        cookie,csrf=self.login()
        payload={'currentPassword':'wrong','newPassword':'new-password','confirmPassword':'new-password'}
        headers={'Cookie':cookie,'X-CSRF-Token':csrf}
        for _ in range(6):self.assertEqual(self.request('POST','/api/password',payload,headers)[0],422)
        self.assertEqual(self.request('POST','/api/password',payload,headers)[0],429)

    def test_stale_global_mode_request_has_no_controller_side_effect(self):
        calls=[]
        class FakeController:
            def request(self,*args,**kwargs):calls.append(args);return {'now':'DIRECT'}
        self.app.controller=FakeController()
        with self.assertRaises(ConflictError):
            self.app.action('/api/mode',{'mode':'global','revision':'stale'},'client')
        self.assertEqual(calls,[])

    def test_provider_nodes_are_available_without_private_fields(self):
        class FakeController:
            def request(self,path,*args,**kwargs):
                return {'/version':{'version':'test'},'/configs':{'mode':'rule'},
                    '/proxies':{'proxies':{'机场':{'type':'Selector','now':'SG','all':['SG']}}},
                    '/providers/proxies':{'providers':{'airport':{'vehicleType':'HTTP','proxies':[
                        {'name':'SG','type':'Vless','password':'hidden-value','history':[{'delay':88}]}]}}},
                    '/connections':{'connections':[]},'/traffic':{'up':1,'down':2},'/memory':{'inuse':1024}}[path]
        self.app.controller=FakeController();self.app.refresh()
        self.assertTrue(self.app.snapshot['online'])
        self.assertIn('SG',self.app.snapshot['nodes'])
        self.assertEqual(self.app.snapshot['nodes']['SG']['delay'],88)
        self.assertNotIn('hidden-value',json.dumps(self.app.snapshot))
        self.assertNotIn('never-send-to-client',json.dumps(self.app.snapshot))

    def test_delay_test_uses_provider_endpoint_for_subscription_node(self):
        class FakeController:
            def request(self,path,*args,**kwargs):
                if path=='/proxies':return {'proxies':{}}
                if path=='/providers/proxies':return {'providers':{'airport':{'proxies':[{'name':'SG'}]}}}
                if path.startswith('/providers/proxies/airport/SG/healthcheck?'):return {'delay':88}
                raise AssertionError(path)
        self.app.controller=FakeController()
        result=None
        try:result=self.app.action('/api/delay',{'name':'SG'},'client')
        except ValueError:pass
        self.assertEqual(result,{'delay':88})

if __name__=='__main__': unittest.main()
