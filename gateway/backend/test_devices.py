import tempfile,unittest
from pathlib import Path
import yaml
from rules import ConfigStore,RuleError,ConflictError,DEVICE_POLICY_KEY
class DevicePolicyTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.path=Path(self.tmp.name)/'config.yaml';self.base=['DOMAIN-SUFFIX,example.com,PROXY','MATCH,DIRECT']
  self.original={'rules':self.base,'mode':'rule','tun':{'enable':True},'secret':'private'};self.path.write_text(yaml.safe_dump(self.original));self.store=ConfigStore(self.path,Path(self.tmp.name)/'history',lambda p:None,lambda:None)
 def tearDown(self):self.tmp.cleanup()
 def enable(self):return self.store.update_device_policy(True,'192.0.2.0/24',['192.0.2.10'],self.store.read()['revision'])
 def test_preserves_rules_and_settings(self):
  self.enable();c=yaml.safe_load(self.path.read_text());self.assertEqual(c['rules'][1:],self.base);self.assertEqual(self.store.read()['rules'],self.base);self.assertEqual(c['tun'],{'enable':True});self.assertEqual(c['secret'],'private')
 def test_edits_and_rollback_keep_policy(self):
  self.enable();r=self.store.update_rules(['DOMAIN,a.invalid,REJECT']+self.base,self.store.read()['revision'],['DIRECT','REJECT','PROXY']);self.store.restore(r['backup'],r['revision'],['DIRECT','REJECT','PROXY']);self.assertEqual(self.store.read()['rules'],self.base);self.assertTrue(yaml.safe_load(self.path.read_text())[DEVICE_POLICY_KEY]['enabled'])
 def test_disable_restores_rules(self):
  self.enable();self.store.update_device_policy(False,'192.0.2.0/24',[],self.store.read()['revision']);self.assertEqual(yaml.safe_load(self.path.read_text())['rules'],self.base)
 def test_bad_selection_and_global_rejected(self):
  for ips in ([],['203.0.113.1'],['192.0.2.0'],['192.0.2.255'],['bad']):
   with self.subTest(ips=ips),self.assertRaises(RuleError):self.store.update_device_policy(True,'192.0.2.0/24',ips,self.store.read()['revision'])
  self.enable()
  with self.assertRaises(RuleError):self.store.update_mode('global',self.store.read()['revision'])
 def test_pause_preserves_tun_and_rules(self):
  self.enable();old=yaml.safe_load(self.path.read_text());self.store.update_mode('direct',self.store.read()['revision']);self.assertEqual(yaml.safe_load(self.path.read_text()),{**old,'mode':'direct'})
 def test_detects_external_prefix_edit(self):
  self.enable();c=yaml.safe_load(self.path.read_text());c['rules'].pop(0);self.path.write_text(yaml.safe_dump(c))
  with self.assertRaises(ConflictError):self.store.read()
 def test_failed_reload_preserves_original(self):
  old=self.path.read_bytes();self.store.reload=lambda:(_ for _ in ()).throw(RuntimeError())
  with self.assertRaises(RuleError):self.enable()
  self.assertEqual(self.path.read_bytes(),old)
