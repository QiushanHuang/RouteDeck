import unittest
import tempfile
import yaml
from pathlib import Path
from network_plan import compile_plan
from rules import ConfigStore, RuleError, ConflictError

class TestPlan(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path=Path(temp.name)/'config.yaml'
        self.path.write_text('rules: ["MATCH,DIRECT"]\ntun: {enable: true}\n')
        self.store=ConfigStore(self.path,self.path.parent/'history',lambda p:None,lambda:None)
        self.rev=self.store.read()['revision']
        self.state=dict(mode='rule',policy={'enabled':False},supported=True,lanCIDR='192.0.2.0/24',
                        gateway='192.0.2.1',devices=[dict(ip='192.0.2.9',mac='aa')])
        self.data=dict(assignments=[dict(ip='192.0.2.9',target='Tokyo',mac='aa')],domains=['DOMAIN,x.com,DIRECT'])
        self.targets=['VPN','DIRECT','REJECT']
    def plan(self):
        return compile_plan(self.data,self.state,self.targets,['Tokyo'])
    def test_preview_edit_revert(self):
        plan=self.plan()
        self.store.update_plan(plan,self.rev,True)
        self.assertEqual(self.store.read()['revision'],self.rev)
        new=self.store.update_plan(plan,self.rev)
        self.assertEqual(new['rules'],['MATCH,DIRECT'])
        with self.assertRaises(ConflictError):self.store.update_plan({},self.rev)
        with self.assertRaises(RuleError):self.store.update_mode('global',new['revision'])
        with self.assertRaises(RuleError):self.store.update_device_policy(True,'192.0.2.0/24',['192.0.2.3'],new['revision'])
        edited=self.store.update_rules(['MATCH,VPN'],new['revision'],self.targets)
        self.assertEqual(yaml.safe_load(self.path.read_bytes())['rules'],plan['prefix']+['MATCH,VPN'])
        self.store.update_plan({},edited['revision'])
        self.assertEqual(yaml.safe_load(self.path.read_bytes())['rules'],['MATCH,VPN'])
    def test_corrupt_prefix(self):
        self.store.update_plan(self.plan(),self.rev)
        self.path.write_text(self.path.read_text().replace('10.0.0.0','11.0.0.0',1))
        with self.assertRaises(ConflictError):self.store.read()
    def test_invalid_input(self):
        for field,value in [('mac','other'),('ip','192.0.2.1'),('ip','203.0.113.1'),('target','other')]:
            with self.subTest(field=field):
                current=self.data['assignments'][0]
                self.data['assignments']=[{**current,field:value}]
                with self.assertRaises(RuleError):self.plan()
                self.data['assignments']=[current]
    def test_reload_failure(self):
        raw=self.path.read_bytes()
        self.store.reload=lambda:(_ for _ in ()).throw(RuntimeError())
        with self.assertRaises(RuleError):self.store.update_plan(self.plan(),self.rev)
        self.assertEqual(self.path.read_bytes(),raw)
    def test_site_exceptions_survive_reopen(self):
        item=self.data['assignments'][0]
        item['sites']=[dict(domain='example.org',target='DIRECT'),dict(domain='a.example.org',target='Tokyo')]
        plan=self.plan()
        self.store.update_plan(plan,self.rev)
        persisted=yaml.safe_load(self.path.read_text())
        self.assertEqual(persisted['rules'][6:9],[
            'AND,((SRC-IP-CIDR,192.0.2.9/32),(DOMAIN-SUFFIX,a.example.org)),Tokyo',
            'AND,((SRC-IP-CIDR,192.0.2.9/32),(DOMAIN-SUFFIX,example.org)),DIRECT',
            'SRC-IP-CIDR,192.0.2.9/32,Tokyo'])
        self.assertEqual(persisted['x-network-console'],plan)
        item['target']=''
        self.assertNotIn('SRC-IP-CIDR,192.0.2.9/32,Tokyo',self.plan()['prefix'])
        for bad in ['x.org),REJECT','foo','a.example.org']:
            item['sites'][0]['domain']=bad
            with self.assertRaises(RuleError):self.plan()
