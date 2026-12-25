from pathlib import Path
import sqlite3
import tempfile
import time
import unittest

from route_panel import server


class PanelHistoryTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.data = Path(directory.name)

    def test_legacy_rows_and_fixed_snapshot_with_more_arrivals(self):
        path = self.data / "history.sqlite3"
        now = time.time() - 60
        with sqlite3.connect(path) as db:
            db.execute(
                """CREATE TABLE routes (id INTEGER PRIMARY KEY, at REAL, host TEXT,
                    port INTEGER, network TEXT, route TEXT, rule TEXT, chain TEXT)"""
            )
            db.executemany(
                "INSERT INTO routes VALUES (NULL, ?, ?, ?, ?, ?, ?, ?)",
                [
                    (now, "imap.gmail.com", 993, "TCP", "vpn", "DomainSuffix(gmail.com)", "Mail[Node]"),
                    (now + 1, "imap.gmail.com", 993, "TCP", "direct", "Domain(imap.gmail.com)", "DIRECT"),
                    (now + 2, "1.1.1.1", 443, "TCP", "direct", "", "DIRECT"),
                    (now + 3, "www.bilibili.com", 443, "TCP", "direct", "DomainSuffix(bilibili.com)", "DIRECT"),
                ],
            )
        history = server.History(path, None)
        self.assertTrue(hasattr(history, "view"), "History must expose a frozen hostname view")
        filters = server.ViewFilters()
        frozen = history.view(filters)
        self.assertEqual(frozen["summary"], {
            "events": 3, "targets": 2, "direct": 2, "vpn": 1, "other": 0, "failed": 0,
        })
        entry = next(row for row in frozen["rows"] if row["host"] == "imap.gmail.com")
        self.assertEqual((entry["events"], entry["direct"], entry["vpn"]), (2, 1, 1))
        # The event originated before the anchor but arrived in SQLite after it.
        history.append_batch([
            (now + 5, "imap.gmail.com", 993, "TCP", "other", "DomainSuffix(gmail.com)", "Mail", "failed", "tls"),
        ])
        self.assertEqual(history.view(filters, frozen["snapshot"])["rows"], frozen["rows"])
        self.assertEqual(history.activity(filters, frozen["snapshot"], ["imap.gmail.com"])["pending"],
                         {"events": 1, "targets": 1})
        target = history.target("imap.gmail.com", 60)
        self.assertEqual(target["summary"]["failed"], 1)
        self.assertEqual(target["summary"]["other"], 0)
        self.assertEqual(target["rows"][0]["error_kind"], "tls")
        self.assertEqual(len(target["paths"]), 3)
        matches = history.view(server.ViewFilters.from_values({"q": "domain:gmail.com port:993 node:Node"}))
        self.assertEqual(matches["summary"]["events"], 1)
        self.assertEqual(history.view(server.ViewFilters.from_values({"route": "failed"}))["summary"]["events"], 1)
        self.assertEqual(history.view(server.ViewFilters.from_values({"noise": 1}))["summary"]["events"], 5)

    def test_failed_log_has_no_source_and_is_not_counted_as_an_actual_exit(self):
        self.assertTrue(hasattr(server, "parse_event"), "Failed attempts must be parsed")
        event = server.parse_event(
            "[TCP] dial RouteDeck · VPN (match DomainSuffix/gmail.com) "
            "127.0.0.1:61234(Microsoft Outlook) --> imap.gmail.com:993 error: "
            "remote error: tls: handshake failure",
            {},
        )
        self.assertEqual(event, (
            "imap.gmail.com", 993, "TCP", "other", "DomainSuffix(gmail.com)", "RouteDeck · VPN", "failed", "tls",
        ))

    def test_saved_boards_survive_restart_and_reject_stale_writers(self):
        self.assertTrue(hasattr(server, "BoardStore"), "The board list needs durable storage")
        path = self.data / "boards.json"
        store = server.BoardStore(path)
        before = store.read()
        changed = store.save({
            "revision": before["revision"],
            "boards": [{
                "id": "gmail-new", "name": "收件检查", "filters": {"q": "domain:gmail.com", "route": "failed"},
            }],
            "pins": ["imap.gmail.com"],
        })
        self.assertEqual(server.BoardStore(path).read(), changed)
        self.assertEqual(changed["boards"][0]["filters"]["minutes"], 60)
        with self.assertRaisesRegex(ValueError, "更新"):
            store.save({**before, "pins": []})


if __name__ == "__main__":
    unittest.main()
