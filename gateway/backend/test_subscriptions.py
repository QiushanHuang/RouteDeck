import tempfile
import unittest
from pathlib import Path
import yaml
from rules import ConfigStore,RuleError
from subscriptions import SubscriptionStore,parse_nodes,validate_url

SOURCE='''proxies:
  - name: Test node
    type: socks5
    server: example.invalid
    port: 1080
rules:
  - MATCH,REJECT
'''

class SubscriptionTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.base=Path(self.temp.name)
        self.path=self.base/'config.yaml'
        self.cfg={'rules':['MATCH,DIRECT'],'mode':'rule','secret':'keep-private',
                  'proxy-providers':{'airport':{'type':'http','url':'https://example.com/private-token','path':'./providers/airport.yaml','interval':86400}},
                  'proxy-groups':[{'name':'代理','type':'select','use':['airport']}]}
        self.path.write_text(yaml.safe_dump(self.cfg,allow_unicode=True))
        self.config=ConfigStore(self.path,self.base/'versions',lambda _:None,lambda:None)
        self.refreshed=[]
        self.subs=SubscriptionStore(self.config,self.base/'subscriptions',lambda _:SOURCE,self.refreshed.append)
    def tearDown(self):self.temp.cleanup()

    def test_private_and_non_https_urls_are_rejected(self):
        for url in ['http://example.com/x','https://127.0.0.1/x','https://[::1]/x','https://192.0.2.2/x','https://user:pass@example.com/x','https://localhost/x']:
            with self.subTest(url=url),self.assertRaises(RuleError):validate_url(url)
        self.assertEqual(validate_url('https://example.com/private-token'),'https://example.com/private-token')

    def test_yaml_import_extracts_nodes_only(self):
        nodes=parse_nodes(SOURCE)
        self.assertEqual(len(nodes),1)
        self.assertEqual(nodes[0]['name'],'Test node')
        for content in ['rules: [MATCH,DIRECT]', 'proxies: []', 'proxies: [not-a-node]']:
            with self.assertRaises(RuleError):parse_nodes(content)

    def test_import_is_inactive_and_never_overwrites_home_rules(self):
        result=self.subs.import_source('测试机场','http','https://example.com/private-token')
        rows=self.subs.list()
        imported=next((r for r in rows if r['id']==result['id']),None)
        self.assertIsNotNone(imported)
        self.assertFalse(imported['enabled'])
        self.assertEqual(imported['count'],1)
        self.assertNotIn('private-token',str(rows))
        self.assertEqual(yaml.safe_load(self.path.read_text()),self.cfg)

    def test_enable_and_disable_preserve_existing_rules_and_provider(self):
        result=self.subs.import_source('本地节点','file',SOURCE)
        self.subs.set_enabled(result['id'],True,self.config.read()['revision'])
        current=yaml.safe_load(self.path.read_text())
        self.assertIn(result['id'],current['proxy-providers'])
        self.assertEqual(current['rules'],self.cfg['rules'])
        self.assertEqual(current['secret'],'keep-private')
        self.assertIn('airport',current['proxy-providers'])
        self.subs.set_enabled(result['id'],False,self.config.read()['revision'])
        self.assertEqual(yaml.safe_load(self.path.read_text()),self.cfg)

    def test_last_active_provider_cannot_be_disabled(self):
        with self.assertRaises(RuleError):self.subs.set_enabled('airport',False,self.config.read()['revision'])

    def test_refresh_uses_native_provider_when_active(self):
        self.subs.refresh('airport')
        self.assertEqual(self.refreshed,['airport'])

    def test_delete_moves_an_inactive_profile_to_recoverable_trash(self):
        result=self.subs.import_source('本地节点','file',SOURCE)
        self.subs.delete(result['id'],self.config.read()['revision'])
        row=next((r for r in self.subs.list() if r['id']==result['id']),None)
        self.assertIsNotNone(row)
        self.assertTrue(row['deleted'])

    def test_failed_refresh_keeps_last_downloaded_nodes(self):
        result=self.subs.import_source('测试机场','http','https://example.com/private-token')
        record=self.subs.read(result['id']);cache=self.subs.cache(record);before=cache.read_bytes()
        self.subs.fetcher=lambda _:'invalid: subscription'
        with self.assertRaises(RuleError):self.subs.refresh(result['id'])
        self.assertEqual(cache.read_bytes(),before)
        self.assertEqual(yaml.safe_load(self.path.read_text()),self.cfg)

    def test_edit_failure_restores_cache_and_original_source(self):
        result=self.subs.import_source('测试机场','http','https://example.com/private-token')
        self.subs.set_enabled(result['id'],True,self.config.read()['revision'])
        record=self.subs.read(result['id']);cache=self.subs.cache(record);before=cache.read_bytes()
        self.subs.fetcher=lambda _:SOURCE.replace('Test node','New node')
        def reject(_):raise RuleError('validation failed')
        self.config.validate=reject
        with self.assertRaises(RuleError):self.subs.edit(result['id'],'新名称',3600,self.config.read()['revision'],'https://example.com/new-token')
        self.assertEqual(cache.read_bytes(),before)
        self.assertEqual(self.subs.read(result['id'])['url'],'https://example.com/private-token')

if __name__=='__main__':unittest.main()
