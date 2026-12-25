import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

from route_panel import server


class RoutePanelTests(unittest.TestCase):
    def test_new_install_is_neutral(self):
        self.assertFalse(any(r['enabled'] for r in server.defaults()))
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(server.BoardStore(Path(folder)/"boards.json").read()["pins"], [])
            path=Path(folder)/"Script.js"
            path.write_text("// custom script\nfunction main(c) {return c;}")
            store=server.RuleStore(path,Path(folder))
            state=store.read()
            self.assertFalse(state["writable"])
            with self.assertRaises(ValueError):
                store.save([],state["revision"])
            self.assertIn("custom script",path.read_text())

    def test_generated_rules_round_trip_and_reject_duplicates(self):
        rules = server.defaults()
        self.assertEqual(server.script_rules(server.render_script(rules)), rules)
        with self.assertRaises(ValueError):
            server.validate(rules + [rules[0]])

    @unittest.skipUnless(shutil.which("node"), "Node is needed to evaluate the extension")
    def test_rules_are_first_and_vpn_uses_only_transport_nodes(self):
        config = {
            "rules": ["MATCH,DIRECT"],
            "dns": {
                "nameserver": ["https://223.5.5.5/dns-query#DIRECT"],
                "nameserver-policy": {"sso.example.org": ["existing"]},
            },
            "proxies": [
                {"name": "剩余流量：1 GB", "type": "ss"},
                {"name": "direct alias", "type": "direct"},
                {"name": "Node", "type": "ss"},
            ],
        }
        script = server.render_script([{**r,"enabled": True} for r in server.defaults()])
        command = script + "\nconst config = " + json.dumps(config) + ";\n"
        command += "console.log(JSON.stringify(main(main(config))));"
        result = json.loads(subprocess.check_output(["node", "-e", command], text=True))
        self.assertEqual(result["proxy-groups"][0]["proxies"], ["Node"])
        self.assertEqual(result["rules"][0], f"DOMAIN-SUFFIX,gmail.com,{server.GROUP}")
        self.assertEqual(result["rules"][-1], "MATCH,DIRECT")
        self.assertEqual(result["rules"].count(result["rules"][0]), 1)
        dns = result["dns"]["nameserver-policy"]
        self.assertEqual(result["dns"], config["dns"])
        self.assertEqual(dns["sso.example.org"], ["existing"])
        self.assertNotIn("+.gmail.com", dns)

    def test_logs_use_leaf_and_never_store_source(self):
        record = server.parse_log(
            "[TCP] 127.0.0.1:51515 --> imap.gmail.com:993 match DomainSuffix(gmail.com) using Mail[Node]",
            {"Node": "vpn"},
        )
        self.assertEqual(record, ("imap.gmail.com", 993, "TCP", "vpn", "DomainSuffix(gmail.com)", "Mail[Node]"))
        direct = server.parse_log("[UDP] [::1]:5050 --> [2001:db8::2]:443 match Match using Proxy[DIRECT]", {})
        self.assertEqual(direct[:5], ("2001:db8::2", 443, "UDP", "direct", "Match"))
        self.assertIsNone(server.parse_log("[TCP] dial Proxy a --> b:443 error: timeout", {}))

    def test_global_script_backup_and_conflict(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            global_script = root / "Script.js"
            global_script.write_text("function main(config) { return config; }\n")
            store = server.RuleStore(global_script, root)
            before = store.read()
            result = store.save(server.defaults(), before["revision"])
            self.assertTrue(result["installed"])
            self.assertIn("return config", (root / "Script.original.js").read_text())
            with self.assertRaises(ValueError):
                store.save([], before["revision"])


if __name__ == "__main__":
    unittest.main()
