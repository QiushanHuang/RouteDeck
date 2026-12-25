import tempfile
import unittest
from pathlib import Path
import yaml
from rules import ConfigStore, RuleError, ConflictError, validate_rules

TARGETS = {"DIRECT", "REJECT", "机场"}
BEFORE = ["DOMAIN-SUFFIX,openai.com,机场", "MATCH,DIRECT"]
AFTER = ["DOMAIN-SUFFIX,example.invalid,DIRECT", *BEFORE]

class RuleValidationTests(unittest.TestCase):
    def test_valid_domain_and_ip_rules(self):
        rules = ["DOMAIN,example.com,机场", "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve", "MATCH,DIRECT"]
        self.assertEqual(validate_rules(rules, TARGETS), rules)

    def test_rejects_invalid_or_dangerous_rules(self):
        invalid = [[], ["DOMAIN,https://example.com,机场", "MATCH,DIRECT"],
                   ["DOMAIN,example.com,不存在", "MATCH,DIRECT"],
                   ["MATCH,DIRECT", "DOMAIN,a.com,机场"],
                   ["MATCH,DIRECT", "MATCH,机场"],
                   ["IP-CIDR,999.1.1.1/33,DIRECT", "MATCH,DIRECT"],
                   ["DOMAIN,a.com\nsecret: leak,机场", "MATCH,DIRECT"]]
        for rules in invalid:
            with self.subTest(rules=rules), self.assertRaises(RuleError):
                validate_rules(rules, TARGETS)

class ConfigStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.path = self.base / "config.yaml"
        self.original = {"rules": BEFORE, "mode": "rule", "secret": "private",
                         "proxy-providers": {"airport": {"url": "https://private.invalid/key"}}}
        self.path.write_text(yaml.safe_dump(self.original, allow_unicode=True))
        self.validations, self.loads = [], []
        self.store = ConfigStore(self.path, self.base / "state", self.check, self.load)

    def tearDown(self):
        self.temp.cleanup()

    def check(self, candidate):
        self.validations.append(yaml.safe_load(Path(candidate).read_text()))

    def load(self):
        self.loads.append(yaml.safe_load(self.path.read_text()))

    def test_valid_update_is_validated_and_preserves_private_fields(self):
        old_revision = self.store.read()["revision"]
        result = self.store.update_rules(AFTER, old_revision, TARGETS)
        actual = yaml.safe_load(self.path.read_text())
        self.assertEqual(actual, {**self.original, "rules": AFTER})
        self.assertEqual(self.validations[0]["rules"], AFTER)
        self.assertEqual(self.loads[0]["rules"], AFTER)
        self.assertNotEqual(result["revision"], old_revision)
        self.assertNotIn("secret", result)

    def test_stale_revision_cannot_overwrite_external_edits(self):
        rev = self.store.read()["revision"]
        self.path.write_text(yaml.safe_dump({**self.original, "mode": "direct"}))
        with self.assertRaises(ConflictError): self.store.update_rules(AFTER, rev, TARGETS)
        self.assertEqual(yaml.safe_load(self.path.read_text())["mode"], "direct")
        self.assertEqual(self.loads, [])

    def test_failed_validation_leaves_original_bytes(self):
        original = self.path.read_bytes()
        def reject(_): raise RuleError("内核校验失败")
        self.store.validate = reject
        with self.assertRaises(RuleError):
            self.store.update_rules(AFTER, self.store.read()["revision"], TARGETS)
        self.assertEqual(self.path.read_bytes(), original)
        self.assertEqual(self.loads, [])

    def test_edit_during_validation_is_not_overwritten(self):
        external={**self.original,'mode':'direct'}
        def concurrent_edit(_):self.path.write_text(yaml.safe_dump(external))
        self.store.validate=concurrent_edit
        with self.assertRaises(ConflictError):
            self.store.update_rules(AFTER,self.store.read()['revision'],TARGETS)
        self.assertEqual(yaml.safe_load(self.path.read_text()),external)

    def test_rollback_rejects_path_traversal(self):
        with self.assertRaises(RuleError):
            self.store.restore('../config.yaml',self.store.read()['revision'],TARGETS)

    def test_failed_reload_restores_original_config_and_reloads_it(self):
        original = self.path.read_bytes()
        def fail_once():
            self.load()
            if len(self.loads) == 1: raise RuntimeError("controller unavailable")
        self.store.reload = fail_once
        with self.assertRaises(RuleError):
            self.store.update_rules(AFTER, self.store.read()["revision"], TARGETS)
        self.assertEqual(self.path.read_bytes(), original)
        self.assertEqual([c["rules"] for c in self.loads], [AFTER, BEFORE])

    def test_rule_rollback_keeps_current_non_rule_settings(self):
        self.store.update_rules(AFTER, self.store.read()["revision"], TARGETS)
        history = self.store.history()
        self.assertEqual(len(history), 1)
        self.assertNotIn("private", str(history))
        latest = yaml.safe_load(self.path.read_text())
        latest["mode"] = "direct"
        self.path.write_text(yaml.safe_dump(latest))
        self.store.restore(history[0]["id"], self.store.read()["revision"], TARGETS)
        actual = yaml.safe_load(self.path.read_text())
        self.assertEqual(actual["rules"], BEFORE)
        self.assertEqual(actual["mode"], "direct")

if __name__ == "__main__": unittest.main()
