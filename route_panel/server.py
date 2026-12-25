"""Local rule editor and Mihomo connection history for Clash Verge on macOS."""

from __future__ import annotations

import argparse
from dataclasses import asdict
import hashlib
import hmac
import http.client
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import socket
import sqlite3
import subprocess
import tempfile
from threading import Lock, Thread
from urllib.parse import parse_qs, quote, urlsplit

FILES = Path(__file__).resolve().parent
VERGE = Path.home() / "Library/Application Support/io.github.clash-verge-rev.clash-verge-rev"
DATA = Path.home() / "Library/Application Support/RouteDeck"
GROUP = "RouteDeck · VPN"
HEADER = "// RouteDeck · managed"
KINDS = {"suffix": "DomainSuffix", "domain": "Domain", "process": "ProcessName"}
API_VERSION = 2

if __package__:
    from .panel_history import History, ViewFilters, canonical_host, get_page, get_snapshot, parse_event, parse_log
else:
    from panel_history import History, ViewFilters, canonical_host, get_page, get_snapshot, parse_event, parse_log


def defaults():
    groups = json.loads((FILES / "defaults.json").read_text())
    return [
        {"label": label, "route": route, "kind": kind, "value": value, "enabled": False}
        for label, route, kind, values in groups for value in values
    ]


def validate(rules):
    if not isinstance(rules, list) or len(rules) > 500:
        raise ValueError("规则上限为 500 条。")
    validated = []
    keys = set()
    for rule in rules:
        if not isinstance(rule, dict) or not all(
            isinstance(rule.get(field), str) for field in ("kind", "value", "route", "label")
        ):
            raise ValueError("规则格式无效。")
        kind, value, route, label = (rule[field].strip() for field in ("kind", "value", "route", "label"))
        enabled = rule.get("enabled")
        if kind not in KINDS or route not in {"direct", "vpn"} or not isinstance(enabled, bool):
            raise ValueError("规则类型或出口无效。")
        if not label or len(label) > 60 or not value or len(value) > 253:
            raise ValueError("请检查规则名称和匹配值的长度。")
        if kind == "process":
            if not re.fullmatch(r"[^,\x00-\x1f\x7f/]+", value):
                raise ValueError("请输入进程名，例如 Microsoft Outlook。")
        else:
            try:
                value = value.rstrip(".").encode("idna").decode("ascii").lower()
            except UnicodeError:
                raise ValueError("请输入有效的域名。") from None
            if "." not in value or not all(
                re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", part) for part in value.split(".")
            ):
                raise ValueError("请输入域名，例如 example.com。")
        key = (kind, value.casefold())
        if key in keys:
            raise ValueError(f"已存在相同匹配条件：{value}")
        keys.add(key)
        validated.append({"label": label, "route": route, "kind": kind, "value": value, "enabled": enabled})
    return validated


def render_script(rules):
    payload = json.dumps(validate(rules), ensure_ascii=True, separators=(",", ":"))
    return (
        f"{HEADER}\nconst personalRules = {payload};\n"
        f'const personalRevision = "{rule_marker(rules)}";\n\n'
        + (FILES / "extension.js").read_text()
    )


def rule_marker(rules):
    enabled = [(rule["kind"], rule["value"], rule["route"]) for rule in validate(rules) if rule["enabled"]]
    digest = hashlib.sha256((FILES / "extension.js").read_bytes() + json.dumps(enabled).encode()).hexdigest()[:20]
    return f"routedeck-panel-{digest}.invalid"


def script_rules(script):
    match = re.match(re.escape(HEADER) + r"\nconst personalRules = (\[.*\]);\n", script)
    if not match:
        raise ValueError("全局扩展脚本已有自定义内容。")
    rules = validate(json.loads(match[1]))
    if script != render_script(rules):
        raise ValueError("全局脚本已在面板之外修改。请核对后再替换。")
    return rules


def atomic_write(path, value):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            file.write(value)
            file.flush()
            os.fsync(file.fileno())
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


class RuleStore:
    def __init__(self, script, data):
        self.script = script
        self.backup = data / "Script.original.js"
        self.lock = Lock()

    def read(self):
        source = self.script.read_text(encoding="utf-8") if self.script.exists() else ""
        installed = source.startswith(HEADER)
        writable = True
        reason = ""
        try:
            if installed:
                rules = script_rules(source)
            else:
                rules = defaults()
                template = re.sub(r"//[^\n]*|\s", "", source)
                writable = template in {"", "functionmain(config,profileName){returnconfig;}", "functionmain(config){returnconfig;}"}
                if not writable:
                    reason = "全局扩展脚本已有自定义内容，请先合并原有脚本。"
        except ValueError as error:
            rules, writable, reason = defaults(), False, str(error)
        return {
            "rules": rules, "installed": installed, "writable": writable, "reason": reason,
            "revision": hashlib.sha256(source.encode()).hexdigest(),
        }

    def save(self, rules, revision):
        source = render_script(rules)
        with self.lock:
            state = self.read()
            if state["revision"] != revision:
                raise ValueError("全局脚本有更新。请刷新面板后再保存。")
            if not state["writable"]:
                raise ValueError(state["reason"])
            if not state["installed"] and self.script.exists() and not self.backup.exists():
                atomic_write(self.backup, self.script.read_text(encoding="utf-8"))
            atomic_write(self.script, source)
            return self.read()


class BoardStore:
    def __init__(self, path):
        self.path = path
        self.lock = Lock()

    def read(self):
        if self.path.exists():
            return json.loads(self.path.read_text(encoding="utf-8"))
        presets = (("mail", "邮件"), ("bilibili", "哔哩哔哩"))
        return {
            "revision": "initial",
            "boards": [{"id": preset, "name": name, "filters": asdict(ViewFilters(preset=preset))}
                       for preset, name in presets],
            "pins": [],
        }

    def save(self, payload):
        boards, pins = payload.get("boards"), payload.get("pins")
        if not isinstance(boards, list) or not isinstance(pins, list) or len(boards) > 20 or len(pins) > 20:
            raise ValueError("最多保存 20 个看板和 20 个关注目标。")
        names, ids, validated = set(), set(), []
        for board in boards:
            if not isinstance(board, dict):
                raise ValueError("看板格式无效。")
            board_id, name = board.get("id"), board.get("name")
            if not isinstance(board_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", board_id):
                raise ValueError("看板编号无效。")
            if not isinstance(name, str) or not (0 < len(name.strip()) <= 30):
                raise ValueError("看板名称应为 1–30 个字符。")
            name = name.strip()
            if name.casefold() in names or board_id in ids or name == "总览":
                raise ValueError("看板名称已存在。")
            names.add(name.casefold())
            ids.add(board_id)
            filters = asdict(ViewFilters.from_values(board.get("filters")))
            validated.append({"id": board_id, "name": name, "filters": filters})
        pins = list(dict.fromkeys(canonical_host(host) for host in pins))
        with self.lock:
            if payload.get("revision") != self.read()["revision"]:
                raise ValueError("看板已在别处更新，请重试。")
            state = {"revision": secrets.token_hex(12), "boards": validated, "pins": pins}
            atomic_write(self.path, json.dumps(state, ensure_ascii=False, indent=2) + "\n")
            return state


class UnixHTTP(http.client.HTTPConnection):
    def __init__(self, path, timeout=4):
        super().__init__("localhost", timeout=timeout)
        self.path = str(path)

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.path)


class Controller:
    def connect(self, timeout=4):
        paths = (
            Path(f"/var/run/clash-verge-service/users/{os.getuid()}/verge-mihomo.sock"),
            Path(tempfile.gettempdir()) / "verge-mihomo.sock",
        )
        for path in paths:
            if path.is_socket():
                return UnixHTTP(path, timeout)
        raise OSError("找不到 Clash Verge 的本机控制套接字。")

    def request(self, path, method="GET", payload=None):
        connection = self.connect()
        try:
            body = json.dumps(payload).encode() if payload is not None else None
            connection.request(method, path, body, {"Content-Type": "application/json"})
            response = connection.getresponse()
            if response.status == 204:
                return {}
            if response.status != 200:
                raise OSError(f"Mihomo 接口 HTTP {response.status}。")
            return json.loads(response.read())
        finally:
            connection.close()


def selector(name, proxies):
    if not name or name not in proxies:
        return None
    policy = proxies[name]
    return {
        "name": name, "selected": policy.get("now") or name,
        "nodes": policy.get("all") or [], "select": policy.get("type") == "Selector",
    }


def default_group(rules):
    return next((rule["proxy"] for rule in reversed(rules) if rule["type"] == "Match"), None)


def runtime(core, state):
    try:
        config = core.request("/configs")
        rules = core.request("/rules").get("rules", [])
        proxies = core.request("/proxies").get("proxies", {})
    except (OSError, ValueError, http.client.HTTPException):
        return {"online": False, "applied": False}
    vpn = selector(GROUP, proxies)
    expected = [
        (KINDS[rule["kind"]], rule["value"], "DIRECT" if rule["route"] == "direct" else GROUP)
        for rule in state["rules"] if rule["enabled"]
    ]
    expected.append(("Domain", rule_marker(state["rules"]), "REJECT"))
    live = [(item["type"], item["payload"], item["proxy"]) for item in rules[:len(expected)]]
    applied = state["installed"] and state["writable"] and expected == live
    if not any(rule[2] == GROUP for rule in expected):
        applied = applied and GROUP not in proxies
    return {
        "online": True, "mode": config.get("mode"), "applied": applied,
        "tun": (config.get("tun") or {}).get("enable", False),
        "default": selector(default_group(rules), proxies), "personal": vpn,
        "selected": vpn["selected"] if vpn else None, "nodes": vpn["nodes"] if vpn else [],
    }


class Panel(ThreadingHTTPServer):
    def __init__(self, port, store, core, history, boards):
        super().__init__(("127.0.0.1", port), Handler)
        self.host = f"127.0.0.1:{self.server_port}"
        self.token = secrets.token_urlsafe(32)
        self.store = store
        self.core = core
        self.history = history
        self.boards = boards


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def send(self, content, mime="application/json; charset=utf-8", status=HTTPStatus.OK):
        if isinstance(content, dict):
            content = json.dumps(content, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; style-src 'self' 'unsafe-inline'")
        try:
            self.end_headers()
            self.wfile.write(content)
        except (BrokenPipeError, ConnectionResetError):
            return

    def check_host(self):
        if self.headers.get("Host") != self.server.host:
            self.send({"error": "请使用面板的本机地址。"}, status=HTTPStatus.FORBIDDEN)
            return False
        return True

    def do_GET(self):
        if not self.check_host():
            return
        try:
            self.get_resource(urlsplit(self.path))
        except ValueError as error:
            self.send({"error": str(error)}, status=HTTPStatus.BAD_REQUEST)
        except (OSError, sqlite3.Error):
            self.send({"error": "无法读取本机面板数据。"}, status=HTTPStatus.SERVICE_UNAVAILABLE)

    def get_resource(self, url):
        files = {
            "/": ("index.html", "text/html; charset=utf-8"),
            "/panel.css": ("panel.css", "text/css; charset=utf-8"),
            "/panel.js": ("panel.js", "text/javascript; charset=utf-8"),
        }
        if url.path in files:
            file, mime = files[url.path]
            self.send((FILES / file).read_bytes(), mime)
        elif url.path == "/api/ping":
            self.send({"service": "routedeck-panel", "apiVersion": API_VERSION})
        elif url.path == "/api/state":
            state = self.server.store.read()
            self.send({**state, "token": self.server.token, "core": runtime(self.server.core, state)})
        elif url.path == "/api/history":
            params = parse_qs(url.query)
            hours = {"1": 1, "24": 24, "168": 168}.get(params.get("hours", ["24"])[0], 24)
            self.send(self.server.history.query(hours, params.get("route", [""])[0], params.get("q", [""])[0]))
        elif url.path in ("/api/view", "/api/target", "/api/activity"):
            params = {key: items[0] for key, items in parse_qs(url.query, max_num_fields=20).items()}
            filters = ViewFilters.from_values(params)
            snapshot, page = get_snapshot(params), get_page(params.get("page"))
            history = self.server.history
            if url.path == "/api/view":
                self.send(history.view(filters, snapshot, page))
            elif url.path == "/api/target":
                self.send(history.target(params.get("host"), filters.minutes, snapshot, page))
            else:
                self.send(history.activity(filters, snapshot, self.server.boards.read()["pins"]))
        elif url.path == "/api/boards":
            self.send(self.server.boards.read())
        elif url.path == "/api/script":
            self.send(render_script(self.server.store.read()["rules"]).encode(), "text/javascript; charset=utf-8")
        else:
            self.send({"error": "页面不存在。"}, status=HTTPStatus.NOT_FOUND)

    def do_POST(self):
        if not self.check_host():
            return
        if (
            self.headers.get("Origin") != f"http://{self.server.host}"
            or not hmac.compare_digest(self.headers.get("X-Panel-Token", "").encode(), self.server.token.encode())
        ):
            self.send({"error": "请从本机面板执行此操作。"}, status=HTTPStatus.FORBIDDEN)
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 300_000:
                raise ValueError("请求大小无效。")
            self.connection.settimeout(5)
            payload = json.loads(self.rfile.read(size))
            if not isinstance(payload, dict):
                raise ValueError("请求格式无效。")
            if self.path == "/api/rules":
                self.send(self.server.store.save(payload.get("rules"), payload.get("revision")))
            elif self.path == "/api/boards":
                self.send(self.server.boards.save(payload))
            elif self.path == "/api/node":
                group_kind = payload.get("group", "personal")
                if group_kind not in ("personal", "default"):
                    raise ValueError("不支持修改该策略组。")
                core = self.server.core
                name = GROUP if group_kind == "personal" else default_group(core.request("/rules").get("rules", []))
                group = selector(name, core.request("/proxies").get("proxies", {}))
                if not group or not group["select"] or payload.get("name") not in group["nodes"]:
                    raise ValueError("该节点在当前订阅中不可用。")
                core.request("/proxies/" + quote(name, safe=""), "PUT", {"name": payload["name"]})
                self.send({"ok": True})
            elif self.path == "/api/open-verge":
                subprocess.run(["open", "-a", "Clash Verge"], check=True, timeout=5)
                self.send({"ok": True})
            else:
                self.send({"error": "操作不存在。"}, status=HTTPStatus.NOT_FOUND)
        except ValueError as error:
            self.send({"error": str(error)}, status=HTTPStatus.BAD_REQUEST)
        except (OSError, http.client.HTTPException, subprocess.SubprocessError):
            self.send({"error": "本机操作失败。请检查 Clash Verge 是否正在运行及脚本文件权限。"},
                      status=HTTPStatus.SERVICE_UNAVAILABLE)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=18765)
    parser.add_argument("--data", type=Path, default=DATA)
    parser.add_argument("--script", type=Path, default=VERGE / "profiles/Script.js")
    args = parser.parse_args()
    os.umask(0o077)
    args.data.mkdir(parents=True, exist_ok=True)
    store = RuleStore(args.script, args.data)
    core = Controller()
    history = History(args.data / "routes.sqlite3", core)
    panel = Panel(args.port, store, core, history, BoardStore(args.data / "boards.json"))
    Thread(target=history.collect, daemon=True).start()
    print(f"http://{panel.host}", flush=True)
    try:
        panel.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        panel.server_close()


if __name__ == "__main__":
    main()
