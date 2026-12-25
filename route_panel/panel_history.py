"""Mihomo log collection and time-bounded connection views."""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
from functools import lru_cache
import http.client
import ipaddress
import json
import math
from pathlib import Path
from queue import Empty, Queue
import re
import shlex
import sqlite3
from threading import Thread
import time
from urllib.parse import urlsplit


RETENTION_DAYS = 7
RETENTION = RETENTION_DAYS * 86400
MAX_RECORDS = 120_000
WINDOWS = (15, 60, 1440, 10080)
PAGE_SIZE = 60
TARGET_PAGE_SIZE = 50
ROUTES = ("all", "direct", "vpn", "other", "failed")
SORTS = {"recent": "last DESC", "volume": "events DESC, last DESC", "failures": "failed DESC, last DESC"}
PRESETS = {
    "all": (),
    "mail": (
        "Gmail", "Microsoft 邮件", "Microsoft 登录", "iCloud 邮件",
        "QQ 邮箱", "网易邮箱", "新浪邮箱",
    ),
    "bilibili": ("哔哩哔哩",),
    "google": (),
}
PROXY_TYPES = {
    "shadowsocks", "shadowsocksr", "vmess", "vless", "trojan", "hysteria", "hysteria2",
    "tuic", "wireguard", "snell", "anytls", "ssh", "http", "socks5", "juicity", "mieru",
    "masque", "trusttunnel", "sudoku",
}
DNS_ENDPOINTS = (
    "1.1.1.1", "1.0.0.1", "8.8.8.8", "8.8.4.4", "223.5.5.5", "223.6.6.6",
    "119.29.29.29", "9.9.9.9", "dns.google", "dns.alidns.com", "cloudflare-dns.com", "doh.pub",
)

SUCCESS_LOG = re.compile(
    r"^\[(TCP|UDP)\] (?!dial ).*? --> (\S+)"
    r"(?: match (.+?)| doesn't match any rule)? using (.+)$"
)
FAILED_LOG = re.compile(
    r"^\[(TCP|UDP)\] dial (.+?) (?:\(match ([^/]+)/(.+?)\) )?"
    r"\S+:\d+(?:\s*\([^\r\n]*?\))? --> (\S+) error: (.+)$"
)


def canonical_host(host):
    if not isinstance(host, str) or not host or len(host) > 253:
        raise ValueError("请输入一个域名或 IP 地址。")
    host = host.strip().strip("[]").rstrip(".")
    try:
        return str(ipaddress.ip_address(host))
    except ValueError:
        pass
    try:
        host = host.encode("idna").decode("ascii").lower()
    except UnicodeError:
        raise ValueError("请输入一个域名或 IP 地址。") from None
    if not host or not re.fullmatch(r"[a-z0-9_][a-z0-9_.-]*", host):
        raise ValueError("请输入一个域名或 IP 地址。")
    return host


def address(destination):
    host, _, port = destination.rpartition(":")
    if not port.isascii() or not port.isdigit() or len(port) > 5 or not 0 < int(port) <= 65535:
        raise ValueError("无效目标端口。")
    return canonical_host(host), int(port)


def actual_route(chain, types):
    if chain in types:
        return types[chain]
    if chain == "DIRECT" or chain.endswith("[DIRECT]"):
        return "direct"
    if chain.endswith("]"):
        for index, char in enumerate(chain):
            if char == "[" and chain[index + 1:-1] in types:
                return types[chain[index + 1:-1]]
    return "other"


def parse_log(payload, types):
    """Return the successful event tuple used by the original recorder."""
    match = SUCCESS_LOG.fullmatch(payload)
    if not match:
        return None
    network, destination, rule, chain = match.groups()
    try:
        host, port = address(destination)
    except ValueError:
        return None
    return host, port, network, actual_route(chain, types), rule or "", chain


def failure_kind(message):
    detail = message.lower()
    if any(word in detail for word in ("dns", "no such host", "lookup", "resolve")):
        return "dns"
    if any(word in detail for word in ("tls", "ssl", "certificate", "handshake", "unexpected eof")):
        return "tls"
    if "refused" in detail:
        return "refused"
    if any(word in detail for word in ("timeout", "timed out", "deadline exceeded")):
        return "timeout"
    if any(word in detail for word in ("reject", "blocked")):
        return "rejected"
    return "other"


def parse_event(payload, types):
    if not isinstance(payload, str):
        return None
    success = parse_log(payload, types)
    if success:
        chain = success[-1]
        if any(chain == name or chain.endswith(f"[{name}]") for name in ("REJECT", "REJECT-DROP")):
            return (*success, "failed", "rejected")
        return (*success, "ok", "")
    match = FAILED_LOG.fullmatch(payload)
    if not match:
        return None
    network, chain, rule_type, rule_payload, destination, message = match.groups()
    try:
        host, port = address(destination)
    except ValueError:
        return None
    rule = f"{rule_type}({rule_payload})" if rule_payload else (rule_type or "")
    return host, port, network, "other", rule, chain, "failed", failure_kind(message)


@dataclass(frozen=True)
class ViewFilters:
    minutes: int = 60
    route: str = "all"
    q: str = ""
    noise: bool = False
    sort: str = "recent"
    preset: str = "all"

    @classmethod
    def from_values(cls, values):
        if not isinstance(values, dict):
            raise ValueError("筛选条件无效。")
        minutes = str(values.get("minutes", 60))
        route = values.get("route", "all") or "all"
        q = values.get("q", "")
        noise = values.get("noise", False)
        sort = values.get("sort", "recent")
        preset = values.get("preset", "all")
        if (
            minutes not in tuple(map(str, WINDOWS))
            or route not in ROUTES
            or not isinstance(q, str)
            or len(q) > 360
            or noise not in (False, True, 0, 1, "0", "1")
            or not isinstance(sort, str) or sort not in SORTS
            or not isinstance(preset, str) or preset not in PRESETS
        ):
            raise ValueError("筛选条件无效。")
        q = q.strip()
        if re.match(r"^https?://\S+$", q, flags=re.IGNORECASE):
            try:
                q = "host:" + canonical_host(urlsplit(q).hostname)
            except ValueError:
                raise ValueError("请输入有效的网址。") from None
        search_terms(q)
        return cls(int(minutes), route, q, noise in (True, 1, "1"), sort, preset)


def search_terms(q):
    try:
        terms = shlex.split(q)
    except ValueError:
        terms = q.split()
    if len(terms) > 10:
        raise ValueError("一次最多搜索 10 个条件。")
    parts = []
    for term in terms:
        key, _, value = term.partition(":")
        key = key.lower()
        if key == "port" and value:
            if not value.isascii() or not value.isdigit() or len(value) > 5 or not 0 < int(value) <= 65535:
                raise ValueError("端口应为 1–65535。")
            parts.append((key, int(value)))
        elif key in ("host", "domain") and value:
            parts.append((key, canonical_host(value)))
        elif key in ("rule", "node") and value:
            parts.append((key, value.lower()))
        elif term:
            parts.append(("", term.lower()))
    return parts


def ipv6_or_domain_condition(kind, host):
    if kind == "host" or ":" in host:
        return "r.host = ?", [host]
    return "(r.host = ? OR substr(r.host, -length(?)-1) = '.' || ?)", [host, host, host]


@lru_cache(maxsize=len(PRESETS))
def preset_hosts(preset):
    if preset == "google":
        return [("domain", host) for host in (
            "google.com", "google", "googleapis.com", "gstatic.com", "googleusercontent.com", "gmail.com", "googlemail.com",
        )]
    defaults = json.loads(Path(__file__).with_name("defaults.json").read_text(encoding="utf-8"))
    return [
        ("domain" if kind == "suffix" else "host", host)
        for label, _, kind, hosts in defaults if label in PRESETS[preset] and kind != "process"
        for host in hosts
    ]


FAILURE = "f.error_kind IS NOT NULL"
JOIN = "routes AS r LEFT JOIN route_failures AS f ON f.id = r.id AND f.at = r.at"
COUNTS = f"""
    count(*) AS events,
    count(CASE WHEN NOT ({FAILURE}) AND r.route = 'direct' THEN 1 END) AS direct,
    count(CASE WHEN NOT ({FAILURE}) AND r.route = 'vpn' THEN 1 END) AS vpn,
    count(CASE WHEN NOT ({FAILURE}) AND r.route NOT IN ('direct', 'vpn') THEN 1 END) AS other,
    count(CASE WHEN {FAILURE} THEN 1 END) AS failed
"""
OUTCOME_FIELDS = f"""
    CASE WHEN {FAILURE} THEN 'failed' ELSE 'ok' END AS outcome,
    COALESCE(f.error_kind, '') AS error_kind
"""


def conditions_for(filters):
    terms = []
    args = []
    if filters.route == "failed":
        terms.append(FAILURE)
    elif filters.route != "all":
        terms.append(f"NOT ({FAILURE}) AND r.route = ?")
        args.append(filters.route)
    if not filters.noise:
        placeholders = ",".join("?" * len(DNS_ENDPOINTS))
        terms.append(
            f"NOT (r.host IN ({placeholders}) AND r.port IN (53, 443, 853)"
            f" AND COALESCE(r.rule, '') = '' AND NOT ({FAILURE}))"
        )
        args.extend(DNS_ENDPOINTS)
    if filters.preset != "all":
        options = [ipv6_or_domain_condition(kind, host) for kind, host in preset_hosts(filters.preset)]
        if options:
            terms.append("(" + " OR ".join(condition for condition, _ in options) + ")")
            for _, values in options:
                args.extend(values)
    for kind, value in search_terms(filters.q):
        if kind in ("host", "domain"):
            condition, values = ipv6_or_domain_condition(kind, value)
        elif kind == "port":
            condition, values = "r.port = ?", [value]
        else:
            columns = {"rule": ("rule",), "node": ("chain",)}.get(kind, ("host", "rule", "chain"))
            condition = "(" + " OR ".join(
                f"instr(lower(COALESCE(r.{column}, '')), ?) > 0" for column in columns
            ) + ")"
            values = [value] * len(columns)
        terms.append(condition)
        args.extend(values)
    return terms, args


def get_snapshot(params):
    at, seq = params.get("anchor"), params.get("seq")
    if at is None and seq is None:
        return None
    try:
        at = float(at)
        seq = int(seq)
        if not math.isfinite(at) or at <= 0 or at > time.time() + 120 or not 0 <= seq <= 2**63 - 1:
            raise ValueError
    except (ValueError, TypeError):
        raise ValueError("快照已失效，请更新快照。") from None
    return {"at": at, "seq": seq}


def get_page(page):
    try:
        return max(1, min(MAX_RECORDS, int(page)))
    except (TypeError, ValueError):
        return 1


class History:
    def __init__(self, path, core):
        self.path = path
        self.core = core
        self.connected = False
        self.storage_error = False
        self.last_event = None
        self.types = {}
        self.buffer = Queue(maxsize=4096)
        with self.db() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("""
                CREATE TABLE IF NOT EXISTS routes (
                    id INTEGER PRIMARY KEY, at REAL, host TEXT, port INTEGER,
                    network TEXT, route TEXT, rule TEXT, chain TEXT
                )
            """)
            db.execute("CREATE INDEX IF NOT EXISTS routes_at ON routes(at)")
            db.execute("CREATE INDEX IF NOT EXISTS routes_host_at ON routes(host, at)")
            db.execute("""
                CREATE TABLE IF NOT EXISTS route_failures (
                    id INTEGER NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
                    at REAL NOT NULL, error_kind TEXT NOT NULL,
                    PRIMARY KEY (id, at)
                ) WITHOUT ROWID
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS route_cursor (
                    singleton INTEGER PRIMARY KEY CHECK(singleton = 1), seq INTEGER NOT NULL
                )
            """)
            db.execute("INSERT OR IGNORE INTO route_cursor VALUES (1, 0)")
            db.execute("DELETE FROM route_failures WHERE id NOT IN (SELECT id FROM routes)")
            self.prune(db)

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.path, timeout=5)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        try:
            with db:
                yield db
        finally:
            db.close()

    def prune(self, db):
        db.execute("DELETE FROM routes WHERE at < ?", (time.time() - RETENTION,))
        db.execute(
            "DELETE FROM routes WHERE id <= (SELECT id FROM routes ORDER BY id DESC LIMIT 1 OFFSET ?)",
            (MAX_RECORDS,),
        )

    def snapshot(self, db):
        seq = db.execute(
            "SELECT max(seq, COALESCE((SELECT max(id) FROM routes), 0)) FROM route_cursor WHERE singleton = 1"
        ).fetchone()[0]
        return {"at": time.time(), "seq": seq}

    def append_batch(self, events):
        if not events:
            return
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            seq = self.snapshot(db)["seq"]
            rows = [(seq + index, *event) for index, event in enumerate(events, 1)]
            db.executemany(
                "INSERT INTO routes (id, at, host, port, network, route, rule, chain) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (row[:8] for row in rows),
            )
            db.executemany(
                "INSERT INTO route_failures (id, at, error_kind) VALUES (?, ?, ?)",
                ((row[0], row[1], row[9]) for row in rows if row[8] == "failed"),
            )
            db.execute("UPDATE route_cursor SET seq = ? WHERE singleton = 1", (rows[-1][0],))
        self.last_event = events[-1][0]

    def writer(self):
        pending = []
        next_prune = time.monotonic() + 30
        while True:
            try:
                if not pending:
                    try:
                        pending.append(self.buffer.get(timeout=1))
                    except Empty:
                        pass
                deadline = time.monotonic() + 0.25
                while pending and len(pending) < 128:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        break
                    try:
                        pending.append(self.buffer.get(timeout=remaining))
                    except Empty:
                        break
                if pending:
                    self.append_batch(pending)
                    pending.clear()
                if time.monotonic() >= next_prune:
                    with self.db() as db:
                        self.prune(db)
                    next_prune = time.monotonic() + 30
                self.storage_error = False
            except sqlite3.Error:
                self.storage_error = True
                time.sleep(1)

    def collect(self):
        Thread(target=self.writer, daemon=True, name="route-writer").start()
        while True:
            connection = None
            try:
                self.refresh_types()
                refreshed = time.monotonic()
                connection = self.core.connect(timeout=90)
                connection.request("GET", "/logs?level=info")
                response = connection.getresponse()
                if response.status != 200:
                    raise OSError("日志接口不可用。")
                self.connected = True
                for line in response:
                    event = json.loads(line)
                    if time.monotonic() - refreshed > 20:
                        self.refresh_types()
                        refreshed = time.monotonic()
                    row = parse_event(event.get("payload", ""), self.types)
                    if row:
                        self.buffer.put((time.time(), *row))
            except (OSError, ValueError, http.client.HTTPException):
                pass
            finally:
                self.connected = False
                if connection:
                    connection.close()
            time.sleep(2)

    def refresh_types(self):
        proxies = self.core.request("/proxies").get("proxies", {})
        self.types = {
            name: "direct" if proxy["type"].lower() == "direct" else "vpn"
            for name, proxy in proxies.items() if proxy.get("type", "").lower() in PROXY_TYPES | {"direct"}
        }

    def window(self, snapshot, minutes):
        return [snapshot["at"] - minutes * 60, snapshot["at"], snapshot["seq"]]

    def view(self, filters, snapshot=None, page=1):
        with self.db() as db:
            db.execute("BEGIN")
            snapshot = snapshot or self.snapshot(db)
            start, end, seq = self.window(snapshot, filters.minutes)
            extra, args = conditions_for(filters)
            where = " AND ".join(["r.at BETWEEN ? AND ?", "r.id <= ?", *extra])
            values = [start, end, seq, *args]
            summary = self.summary(db, where, values)
            coverage = dict(db.execute("SELECT min(at) AS oldest, max(at) AS newest FROM routes").fetchone())
            rows = db.execute(
                f"""SELECT r.host, {COUNTS}, min(r.at) AS first, max(r.at) AS last
                    FROM {JOIN} WHERE {where}
                    GROUP BY r.host ORDER BY {SORTS[filters.sort]}, r.host ASC LIMIT ? OFFSET ?""",
                [*values, PAGE_SIZE, (page - 1) * PAGE_SIZE],
            ).fetchall()
        return {
            "snapshot": snapshot, "summary": summary, "page": page, "pageSize": PAGE_SIZE,
            "coverage": {**coverage, "maxRecords": MAX_RECORDS, "retentionDays": RETENTION_DAYS},
            "rows": [dict(row) for row in rows], "recording": self.connected and not self.storage_error,
        }

    def summary(self, db, where, args):
        return dict(db.execute(
            f"SELECT {COUNTS}, count(DISTINCT r.host) AS targets FROM {JOIN} WHERE {where}", args
        ).fetchone())

    def target(self, host, minutes, snapshot=None, page=1):
        host = canonical_host(host)
        with self.db() as db:
            db.execute("BEGIN")
            snapshot = snapshot or self.snapshot(db)
            where = "r.at BETWEEN ? AND ? AND r.id <= ? AND r.host = ?"
            values = [*self.window(snapshot, minutes), host]
            summary = self.summary(db, where, values)
            paths = db.execute(
                f"""SELECT r.port, r.network, r.route, r.rule, r.chain, {OUTCOME_FIELDS},
                        count(*) AS events, max(r.at) AS last
                    FROM {JOIN} WHERE {where}
                    GROUP BY r.port, r.network, r.route, r.rule, r.chain, outcome, error_kind
                    ORDER BY last DESC, events DESC LIMIT 50""",
                values,
            ).fetchall()
            rows = db.execute(
                f"""SELECT r.*, {OUTCOME_FIELDS} FROM {JOIN} WHERE {where}
                    ORDER BY r.id DESC LIMIT ? OFFSET ?""",
                [*values, TARGET_PAGE_SIZE, (page - 1) * TARGET_PAGE_SIZE],
            ).fetchall()
        return {
            "host": host, "snapshot": snapshot, "summary": summary, "page": page, "pageSize": TARGET_PAGE_SIZE,
            "paths": [dict(row) for row in paths], "rows": [dict(row) for row in rows],
        }

    def activity(self, filters, snapshot, pins):
        now = time.time()
        pending = {"events": 0, "targets": 0}
        watches = {}
        with self.db() as db:
            if snapshot:
                extra, args = conditions_for(filters)
                where = " AND ".join(["r.id > ?", "r.at >= ?", *extra])
                pending = dict(db.execute(
                    f"SELECT count(*) AS events, count(DISTINCT r.host) AS targets FROM {JOIN} WHERE {where}",
                    [snapshot["seq"], now - filters.minutes * 60, *args],
                ).fetchone())
            if pins:
                placeholders = ",".join("?" * len(pins))
                watches = {
                    row["host"]: dict(row)
                    for row in db.execute(
                        f"""SELECT r.host, {COUNTS}, max(r.at) AS last FROM {JOIN}
                            WHERE r.at >= ? AND r.host IN ({placeholders}) GROUP BY r.host""",
                        [now - 15 * 60, *pins],
                    )
                }
        empty = {"events": 0, "direct": 0, "vpn": 0, "other": 0, "failed": 0, "last": None}
        return {
            "recording": self.connected and not self.storage_error, "storageError": self.storage_error,
            "last_event": self.last_event, "pending": pending,
            "watches": [watches.get(host, {"host": host, **empty}) for host in pins],
        }

    def query(self, hours, route, search):
        """Keep the original history endpoint available to an existing browser tab."""
        cutoff = time.time() - hours * 3600
        where = "r.at >= ?"
        args = [cutoff]
        if route in ("direct", "vpn", "other"):
            where += " AND r.route = ?"
            args.append(route)
        if search:
            where += " AND instr(lower(r.host), ?) > 0"
            args.append(search.lower()[:253])
        with self.db() as db:
            counts = dict(db.execute("SELECT route, count(*) FROM routes WHERE at >= ? GROUP BY route", (cutoff,)))
            rows = db.execute(f"SELECT r.* FROM routes AS r WHERE {where} ORDER BY r.id DESC LIMIT 150", args)
            return {"counts": counts, "rows": [dict(row) for row in rows], "recording": self.connected and not self.storage_error}
