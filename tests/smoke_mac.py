"""Run a disposable AppKit smoke build against loopback fixtures only.

--modern exercises the sibling gateway backend with isolated YAML and mihomo -t.
"""
from functools import partial
import json
import sys
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from subprocess import run
from tempfile import TemporaryDirectory
from threading import Thread

root = Path(__file__).resolve().parents[1]
src = root / "macos"
gateway = root / "gateway/dist"


class Fixture(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self,data):
        raw=json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_POST(self):
        assert self.headers.get('X-CSRF-Token') == 'test'
        body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        assert body['revision']=='fixture'
        if self.path == '/api/rules/apply':
            self.server.rules=body['rules']
        else:
            assert self.path=='/api/rules/validate'
        self.reply({'valid':True})

    def do_GET(self):
        if self.path == "/" and self.server.fail_once:
            self.server.fail_once = False
            self.send_error(503)
        elif self.path=="/api/session":
            self.reply(dict(authenticated=self.server.logged or "gateway_session=mockvalid" in self.headers.get("Cookie",""),csrf="test"))
        elif self.path.startswith("/api/view?"):
            self.reply(dict(summary=dict(events=12,targets=4,direct=4,vpn=7,failed=1,other=0),recording=True,snapshot=dict(at=100)))
        elif self.path=="/api/state":
            self.reply(dict(online=True,mode='rule',tun=True,nodes={},groups=[],traffic={'up':0,'down':0},
                core=dict(online=True,mode='rule',applied=True),rules=[],revision="fixture",history=[],connections=[],providers=[]))
        elif self.path=="/api/rules":
            self.reply(dict(rules=self.server.rules,targets=["DIRECT","REJECT","VPN"],revision="fixture"))
        elif self.path=="/api/devices":
            self.reply(dict(revision="fixture",lanCIDR="192.0.2.0/24",mode="rule",supported=True,
                policy=dict(enabled=False),gateway="192.0.2.1",devices=[dict(ip="192.0.2.8",mac="aa")]))
        elif self.path.startswith("/api/"):
            self.send_error(401)
        else:
            super().do_GET()


def serve(folder, logged=True):
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Fixture, directory=str(folder)))
    server.logged = logged
    server.fail_once = folder == gateway and logged
    server.rules=["MATCH,DIRECT"]
    Thread(target=server.serve_forever, daemon=True).start()
    return server.server_port


def serve_modern(directory):
    """Use the actual management APIs; replace discovery and running core only."""
    sys.path.insert(0, str(gateway.parent/"backend"))
    import server as api
    import yaml
    directory.mkdir()
    config = directory/"config.yaml"
    config.write_text(yaml.safe_dump({"mode":"rule","tun":{"enable":True},
        "proxy-groups":[{"name":"VPN","type":"select","proxies":["DIRECT"]}],"rules":["MATCH,DIRECT"]}))
    auth = directory/"auth.json"
    auth.write_text(json.dumps(api.password_record("only-for-ephemeral-integration-test")))
    tool = Path("/Applications/Clash Verge.app/Contents/MacOS/verge-mihomo")
    assert tool.exists(), "Missing test-only configuration validator"
    app=api.App(config,directory/"store",gateway,auth,"http://127.0.0.1:1",set(),str(tool),gateway_label="192.0.2.1")
    api.discover=lambda key:dict(gateway=key,lanCIDR="192.0.2.0/24",devices=[
        dict(ip="192.0.2.8",mac="02:00:00:00:00:08",recent=True,status="REACHABLE")])
    def update():
        app.snapshot.update(online=True,mode="rule",tun=True,managerVersion=api.VERSION,
                            revision=app.store.read()["revision"],at=time.time(),
                            groups=[dict(name="VPN",type="Selector",now="DIRECT",all=["DIRECT"])])
    app.refresh=update
    app.store.reload=lambda:None
    update()
    http=api.make_server(app,("127.0.0.1",0))
    app.origins={"http://127.0.0.1:"+str(http.server_port)}
    token,_=app.sessions.create()
    Thread(target=http.serve_forever,daemon=True).start()
    return http.server_port,token,app


checks = r"""
        Task { @MainActor in
            @MainActor func wait(_ condition: @MainActor () -> Bool) async {
                for _ in 0..<100 {
                    if condition() { return }
                    try? await Task.sleep(nanoseconds: 80_000_000)
                }
                print("Timeout", status.stringValue)
                exit(1)
            }
            await wait { online && consoleReady }
            precondition(managing)
            print("Cold start on overview")
            precondition(gateway == nil)
            endpoint = .nas
            pausedLogin = true
            showHome()
            await wait { homeReady }
            precondition(endpoint == .direct)
            precondition(online && !homePane.isHidden)

            let page = gateway!
            try? await Task.sleep(nanoseconds: 500_000_000)
            let loaded = try? await page.evaluateJavaScript("!!document.querySelector('input[type=password]')")
            precondition(loaded as? Bool == true)
            pausedLogin = false
            checkLogin()
            await wait { GatewayLogin.readCount == 1 && !pausedLogin && !authenticating && homeReady }
            let cookies = await page.configuration.websiteDataStore.httpCookieStore.allCookies()
            precondition(cookies.contains { $0.name=="gateway_session" && $0.value=="mockvalid" && $0.isHTTPOnly })
            print("Automatic login and HTTP-only cookie verified")
            showRules()
            await wait { web.url?.fragment == "rules" }
            precondition(homePane.isHidden && !localPane.isHidden)
            showHome()
            precondition(gateway === page && homeReady && localPane.isHidden)
            showConsole()
            try? await Task.sleep(nanoseconds: 800_000_000)
            let rendered = try? await console.evaluateJavaScript("document.querySelector('main h2')?.textContent")
            print("Console",rendered ?? "missing")
            precondition(rendered as? String == "本机 Clash")
            address.selectItem(at:0)
            endpoint = .nas
            loadHome()
            await wait { homeReady }
            showConsole()
            @MainActor func checkJS(_ script:String) async {
                for _ in 0..<50 {
                    if let value = try? await console.evaluateJavaScript(script) as? Bool, value { return }
                    try? await Task.sleep(nanoseconds:100_000_000)
                }
                let message = try? await console.evaluateJavaScript("document.querySelector('#notice').textContent")
                print("Failed",script,message ?? "-")
                exit(1)
            }
            await checkJS("!ui.busy && model.shell.gateway==='ready' && model.activity?.events===12")
            _ = try? await console.evaluateJavaScript("go('devices')")
            await checkJS("!!document.querySelector('.open-device')")
            _ = try? await console.evaluateJavaScript("document.querySelector('.open-device').click();document.querySelector('.switch').click()")
            await checkJS("!!document.querySelector('select[aria-label*=出口]')")
            _ = try? await console.evaluateJavaScript("const t=document.querySelector('select[aria-label*=出口]');t.value='VPN';t.dispatchEvent(new Event('change'));document.querySelector('#apply').click()")
            await checkJS("window.hasUnsavedChanges() && !document.querySelector('#preview').disabled")
            await wait { edited.contains(.console) }
            showConnections()
            await wait { web.url?.fragment == "connections" }
            showConsole()
            await checkJS("!ui.busy && ui.page==='devices' && model.draft.rows['192.0.2.8'].target==='VPN'")
            _ = try? await console.evaluateJavaScript("document.querySelector('#preview').click()")
            await checkJS("document.querySelector('dialog').open && !!document.querySelector('.change')")
            _ = try? await console.evaluateJavaScript("document.querySelector('#apply').click()")
            await checkJS("!ui.busy && model.db.history?.length===2 && !model.pending && ui.live?.assignments[0]?.target==='VPN'")
            await wait { !edited.contains(.console) }
            print("Passed native bridge, activity, dirty state, draft retention, preview, CSRF POST and read-back")
            print("Passed lazy load, HTTP 503, retry, gateway login screen, local rules and retained page")
            exit(0)
        }
"""
if __name__ == "__main__":
    assert (gateway / "index.html").exists()
    local = serve(root / "route_panel")
    modern = "--modern" in sys.argv
    nas = serve(gateway)

    with TemporaryDirectory() as temp:
        folder = Path(temp)
        if modern:
            home,fixture_token,backend=serve_modern(folder/"test-gateway")
        else:
            home=serve(gateway, False)
            fixture_token="mockvalid"
        app = (src / "App.swift").read_text()
        active_checks=checks
        if modern:
            active_checks = checks[:checks.index("            address.selectItem")]+checks[checks.index("            @MainActor func checkJS"):]
        active_checks=active_checks.replace("mockvalid",fixture_token)
        app = app.replace('window.setFrameAutosaveName("RouteDeck")','').replace("try bootstrap.connect()", "_ = bootstrap").replace(
            "        installDashboard()", "        installDashboard()" + active_checks)
        app = app.replace('Bundle.main.resourceURL!', 'URL(fileURLWithPath:"'+str(src)+'")')
        app = app.replace('let folder = ServiceBootstrap.dataDirectory','let folder = URL(fileURLWithPath:"'+str(folder)+'")')
        assert "bootstrap.connect()" not in app
        assert "let folder = ServiceBootstrap.dataDirectory" not in app
        assert str(folder) in app
        (folder/"DeviceNames.swift").write_text((src/"DeviceNames.swift").read_text())
        # Use an in-memory test session on loopback. No real Keychain access.
        app = app.replace('endpoint.url.scheme=="https"', 'endpoint.url.host=="127.0.0.1"')
        (folder/"GatewayLogin.swift").write_text(r'''
        import Foundation
        enum GatewayLogin {
            enum Failure: Error { case invalid, keychain }
            static var readCount=0
            static func read(for url:URL) throws -> String? {readCount+=1;return "fixture"}
            static func save(_ password:String,for url:URL) throws {}
            static func forgetAll() throws {}
            static func authenticate(_ password:String,for url:URL, completion:@escaping (Result<HTTPCookie,Error>)->Void) {
                let raw="gateway_session=mockvalid; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200"
                completion(.success(HTTPCookie.cookies(withResponseHeaderFields:["Set-Cookie":raw],for:url)[0]))
            }
        }
        ''')
        login_stub=folder/"GatewayLogin.swift"
        assert "mockvalid" in login_stub.read_text()
        login_stub.write_text(login_stub.read_text().replace("mockvalid",fixture_token))
        app=app.replace("let page = WKWebView(frame: .zero, configuration: config)", "config.websiteDataStore = .nonPersistent();let page = WKWebView(frame: .zero, configuration: config)")
        scope = (src / "NetworkScope.swift").read_text()
        start=scope.index("    var configuredURL:URL?")
        end=scope.index("    func configure(",start)
        scope=scope[:start]+f'    var configuredURL:URL? {{ Self.parse(self == .nas ? "http://127.0.0.1:{nas}" : "http://127.0.0.1:{home}") }}\n'+scope[end:]
        assert "UserDefaults.standard.string" not in scope
        service = (src / "ServiceBootstrap.swift").read_text().replace("18765", str(local))
        for name, text in [("App", app), ("Service", service), ("Scope", scope)]:
            (folder / (name + ".swift")).write_text(text)
        binary = folder / "NetworkSmoke"
        run(["xcrun", "swiftc", "-module-cache-path", str(folder/"module-cache"),
             *folder.glob("*.swift"), "-o", binary], check=True)
        run([binary], check=True, timeout=65)
        if modern:
            assert backend.store.read()["rules"]==["MATCH,DIRECT"]
            assert backend.config()["rules"][-2:]==["SRC-IP-CIDR,192.0.2.8/32,VPN","MATCH,DIRECT"]
            print("Real backend, validation, temporary YAML, device route, base and read-back verified")
