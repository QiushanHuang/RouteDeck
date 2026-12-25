import AppKit
import WebKit

private enum PanelSection: String {
    case connections, rules
}

@main
@MainActor
private final class RoutePanelApp: NSObject, NSApplicationDelegate, NSMenuItemValidation, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandlerWithReply {
    private let title = "RouteDeck"
    private let localPane = NSView()
    private let homePane = NSView()
    private let address = NSPopUpButton()
    private let status = NSTextField(labelWithString: "")
    private lazy var refreshButton = NSButton(
        image: NSImage(systemSymbolName: "arrow.clockwise", accessibilityDescription: "刷新当前面板")!,
        target: self, action: #selector(retry)
    )
    private lazy var tabs = NSSegmentedControl(labels: PanelPane.allCases.map(\.title),
        trackingMode: .selectOne, target: self, action: #selector(selectPane))
    private var pane: PanelPane { PanelPane(rawValue: tabs.selectedSegment) ?? .console }
    private var atHome: Bool { pane == .gateway }
    private let consolePane = NSView()
    private var console: WKWebView!
    private var managing: Bool { pane == .console }
    private var consoleReady = false
    private var lastStatus = [String:String]()
    private var transportFailures = Set<PanelPane>()
    private typealias Reply = (Any?, String?) -> Void
    private var pendingLocalReads: [(PanelOperation, Reply)] = []
    private var pendingRemember = false
    private var pendingLogout = false
    private lazy var planStore: NetworkPlanStore = {
        let folder = ServiceBootstrap.dataDirectory
        return NetworkPlanStore(folder: folder)
    }()
    private var edited = Set<PanelPane>()
    private var alternate: GatewayEndpoint?
    private var consoleURL: URL { Bundle.main.resourceURL!.appendingPathComponent("Console/index.html") }
    private var endpoint = GatewayEndpoint.direct
    private var gatewayPage: GatewayPage?
    private var gatewayRulesChanged = false
    private var authenticating = false
    private var pausedLogin = false
    private var renewTimer: Timer?
    private var loginGeneration = 0
    private var gateway: WKWebView?
    private var homeState: NSMenuItem!
    private var homePhase = GatewayPhase.idle
    private var homeReady: Bool { homePhase.allowsRequests }
    private var window: NSWindow!
    private var web: WKWebView!
    private var serviceItem: NSStatusItem!
    private var serviceState: NSMenuItem!
    private var section: PanelSection = .connections
    private var loading = false
    private var online = false

    static func main() {
        let app = NSApplication.shared
        let delegate = RoutePanelApp()
        app.setActivationPolicy(.regular)
        app.delegate = delegate
        app.run()
        withExtendedLifetime(delegate) {}
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        installMenus()
        installStatusItem()
        let config = WKWebViewConfiguration()
        observeEdits(in: config, for: .local)
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1180, height: 780),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = title
        window.minSize = NSSize(width: 760, height: 460)
        window.isReleasedWhenClosed = false
        window.center()
        window.setFrameAutosaveName("RouteDeck")
        installDashboard()
        present()
        connect()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        present()
        if managing && consoleReady && !flag { selectPane() }
        if !managing && !atHome && !online { connect() }
        return true
    }

    // AppKit may suspend WebKit callbacks while waiting for termination.
    // Keep the dirty flag current as edits happen, before the user asks to quit.
    private func observeEdits(in configuration: WKWebViewConfiguration, for target: PanelPane) {
        let controller = configuration.userContentController
        controller.addScriptMessageHandler(self, contentWorld: .page, name: "editStatus")
        let condition = target == .console ? "window.hasUnsavedChanges?.()"
            : "(typeof dirty !== 'undefined' && dirty) || document.querySelector('#editor[open]')"
        let selector = target == .console ? "#actions,#sheet,#workspace" : "#rule-status,#editor"
        let source = """
        (() => {
          let last;
          const report = () => {
            const changed = Boolean(\(condition));
            if (changed === last) return;
            last = changed;
            window.webkit.messageHandlers.editStatus.postMessage(changed);
          };
          const observer = new MutationObserver(report);
          for (const element of document.querySelectorAll('\(selector)')) {
            observer.observe(element, {childList:true,attributes:true,subtree:true,attributeFilter:['open','hidden','aria-busy']});
          }
          for (const event of ['input','change','click','close','keyup']) window.addEventListener(event,report);
          report();
        })()
        """
        controller.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard !edited.isEmpty else { return .terminateNow }
        var names = [String]()
        if edited.contains(.console) { names.append("策略草稿") }
        if edited.contains(.local) { names.append("本机规则") }
        let dialog = NSAlert()
        dialog.messageText = names.joined(separator: "和") + "尚未保存"
        dialog.informativeText = "退出会丢失未保存的修改。关闭窗口仍可保留当前工作。"
        dialog.addButton(withTitle: "继续编辑")
        dialog.addButton(withTitle: "放弃修改并退出")
        present()
        if dialog.runModal() == .alertSecondButtonReturn { return .terminateNow }
        if edited.contains(.console) { showConsole() } else { showRules() }
        return .terminateCancel
    }

    private func installMenus() {
        let main = NSMenu()
        let app = NSMenu(title: title)
        app.addItem(withTitle: "关于 \(title)", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "隐藏 \(title)", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "退出 \(title)", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appendMenu(app, to: main)

        let edit = NSMenu(title: "编辑")
        edit.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        edit.addItem(.separator())
        edit.addItem(menuItem("搜索面板", #selector(focusSearch), "f"))
        appendMenu(edit, to: main)

        let view = NSMenu(title: "显示")
        view.addItem(menuItem("总览与策略", #selector(showConsole), "4"))
        view.addItem(menuItem("本机连接看板", #selector(showConnections), "1"))
        view.addItem(menuItem("本机分流规则", #selector(showRules), "2"))
        view.addItem(menuItem("家庭网关", #selector(showHome), "3"))
        view.addItem(menuItem("刷新当前面板", #selector(retry), "r"))
        view.addItem(.separator())
        view.addItem(menuItem("设置家庭网关…", #selector(configureGateway), ","))
        view.addItem(menuItem("记住或更新网关口令…", #selector(rememberLogin)))
        view.addItem(menuItem("忘记网关口令并退出…", #selector(forgetLogin)))
        view.addItem(menuItem("在浏览器中打开", #selector(openInBrowser)))
        view.addItem(menuItem("打开 Clash Verge", #selector(openClash)))
        view.addItem(menuItem("打开本地数据文件夹", #selector(openDataFolder)))
        appendMenu(view, to: main)

        let windows = NSMenu(title: "窗口")
        windows.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(menuItem("打开RouteDeck", #selector(present)))
        appendMenu(windows, to: main)
        NSApp.windowsMenu = windows
        NSApp.mainMenu = main
    }

    private func installStatusItem() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let image = NSImage(systemSymbolName: "arrow.triangle.branch", accessibilityDescription: title) {
            image.isTemplate = true
            item.button?.image = image
        } else {
            item.button?.title = "⇢"
        }
        item.button?.toolTip = title
        let menu = NSMenu(title: title)
        menu.autoenablesItems = false
        serviceState = NSMenuItem(title: "正在启动本地服务", action: nil, keyEquivalent: "")
        serviceState.isEnabled = false
        menu.addItem(serviceState)
        homeState = NSMenuItem(title: "家庭网关未打开", action: nil, keyEquivalent: "")
        homeState.isEnabled = false
        menu.addItem(homeState)
        menu.addItem(.separator())
        menu.addItem(menuItem("总览与策略", #selector(showConsole)))
        menu.addItem(menuItem("本机 Clash", #selector(showLocal)))
        menu.addItem(menuItem("家庭网关", #selector(showHome)))
        menu.addItem(menuItem("打开 Clash Verge", #selector(openClash)))
        menu.addItem(.separator())
        let quit = NSMenuItem(title: "退出RouteDeck", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
        quit.target = NSApp
        menu.addItem(quit)
        item.menu = menu
        serviceItem = item
    }

    private func appendMenu(_ menu: NSMenu, to parent: NSMenu) {
        let item = NSMenuItem(title: menu.title, action: nil, keyEquivalent: "")
        item.submenu = menu
        parent.addItem(item)
    }

    private func menuItem(_ title: String, _ action: Selector, _ key: String = "") -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = self
        return item
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(openInBrowser): return !managing && (!atHome || endpoint.configuredURL != nil)
        case #selector(rememberLogin): return !authenticating
        case #selector(focusSearch): return managing ? consoleReady : (atHome ? homeReady : online)
        case #selector(retry): return managing || (atHome ? !authenticating : !loading)
        default: return true
        }
    }

    @objc private func present() {
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        if #available(macOS 14, *) {
            NSApp.activate()
        } else {
            NSApp.activate(ignoringOtherApps: true)
        }
    }

    private func installDashboard() {
        let root = NSView()
        window.contentView = root
        tabs.selectedSegment = PanelPane.console.rawValue
        tabs.setAccessibilityLabel("管理范围")
        tabs.segmentStyle = .rounded
        tabs.controlSize = .large
        for (i, symbol) in ["square.grid.2x2", "laptopcomputer", "house"].enumerated() {
            tabs.setWidth(116, forSegment: i)
            tabs.setImage(NSImage(systemSymbolName: symbol, accessibilityDescription: nil), forSegment: i)
            tabs.setImageScaling(.scaleProportionallyDown, forSegment: i)
        }
        tabs.setToolTip("总览与策略 (⌘4)", forSegment: PanelPane.console.rawValue)
        tabs.setToolTip("本机连接 (⌘1) 与规则 (⌘2)", forSegment: PanelPane.local.rawValue)
        tabs.setToolTip("家庭网关 (⌘3)", forSegment: PanelPane.gateway.rawValue)
        tabs.setContentCompressionResistancePriority(.required, for: .horizontal)
        address.addItems(withTitles: GatewayEndpoint.allCases.map(\.label))
        address.autoenablesItems=false
        address.item(at:GatewayEndpoint.nas.rawValue)?.isEnabled=GatewayEndpoint.nas.configuredURL != nil
        address.selectItem(at:endpoint.rawValue)
        address.widthAnchor.constraint(lessThanOrEqualToConstant:230).isActive=true
        address.controlSize = .small
        address.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        address.target = self
        address.action = #selector(changeEndpoint)
        address.setAccessibilityLabel("管理入口")
        address.toolTip = "自动尝试备用入口。两条路径管理同一个网关，不改变设备出口。"
        status.font = .systemFont(ofSize: 12)
        status.textColor = .secondaryLabelColor
        status.lineBreakMode = .byTruncatingTail
        status.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        refreshButton.toolTip = "刷新当前面板 (⌘R)"
        let bar = NSStackView(views: [tabs, NSView(), status, address, refreshButton])
        bar.spacing = 12
        let line = NSBox()
        line.boxType = .separator
        for view in [bar, line, localPane, homePane, consolePane] {
            view.translatesAutoresizingMaskIntoConstraints = false
            root.addSubview(view)
        }
        for pane in [localPane, homePane, consolePane] {
            NSLayoutConstraint.activate([
                pane.topAnchor.constraint(equalTo: line.bottomAnchor),
                pane.bottomAnchor.constraint(equalTo: root.bottomAnchor),
                pane.leadingAnchor.constraint(equalTo: root.leadingAnchor),
                pane.trailingAnchor.constraint(equalTo: root.trailingAnchor)
            ])
        }
        NSLayoutConstraint.activate([
            bar.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 16),
            bar.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -16),
            bar.topAnchor.constraint(equalTo: root.topAnchor),
            bar.heightAnchor.constraint(equalToConstant: 52),
            line.topAnchor.constraint(equalTo: bar.bottomAnchor),
            line.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            line.trailingAnchor.constraint(equalTo: root.trailingAnchor)
        ])
        let cfg = WKWebViewConfiguration()
        cfg.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "manager")
        observeEdits(in: cfg, for: .console)
        console = WKWebView(frame: .zero, configuration: cfg)
        console.navigationDelegate = self
        console.uiDelegate = self
        loadConsole()
        updatePane()
    }

    private func loadConsole() {
        consoleReady = false
        lastStatus.removeAll()
        display(console, in: consolePane)
        console.loadFileURL(consoleURL, allowingReadAccessTo: consoleURL.deletingLastPathComponent())
    }

    private func display(_ view: NSView, in pane: NSView) {
        pane.subviews.forEach { $0.removeFromSuperview() }
        view.frame = pane.bounds
        view.autoresizingMask = [.width, .height]
        pane.addSubview(view)
    }

    private var shellState: [String: String] {
        var state = [
            "pane": pane.key,
            "local": loading ? "loading" : (online && !transportFailures.contains(.local) ? "ready" : "failed"),
            "gateway": transportFailures.contains(.gateway) ? "failed" : homePhase.rawValue,
            "endpoint": endpoint.key
        ]
        state["localIP"] = WiFiAddress.current()
        state["gatewayHost"] = GatewayEndpoint.direct.configuredURL?.host
        state["backupHost"] = GatewayEndpoint.nas.configuredURL?.host
        return state
    }

    private func notifyConsole() {
        guard consoleReady else { return }
        let state = shellState
        guard state != lastStatus else { return }
        lastStatus = state
        console.callAsyncJavaScript("window.networkStateChanged?.(state)",
            arguments: ["state": state], in: nil, in: .page, completionHandler: nil)
    }

    private func updatePane() {
        localPane.isHidden = pane != .local
        consolePane.isHidden = !managing
        homePane.isHidden = !atHome
        address.isHidden = !atHome
        status.isHidden = managing
        refreshButton.isHidden = managing
        status.stringValue = atHome ? homeState.title : serviceState.title
        if atHome, homePhase == .ready, !transportFailures.contains(.gateway), !authenticating {
            let hint = gatewayPage?.scopeHint
            if gatewayRulesChanged {
                status.stringValue = (hint.map { $0 + " · " } ?? "") + "方案已更新，⌘R 重载"
            } else if let hint { status.stringValue = hint }
        }
        status.toolTip = status.stringValue
        window.title = managing ? title : title + " · " + pane.title
        notifyConsole()
    }

    @objc private func selectPane() {
        if !atHome { pendingRemember = false }
        updatePane()
        switch pane {
        case .console:
            guard consoleReady else { return }
            console.evaluateJavaScript("window.resumeConsole?.()")
            window.makeFirstResponder(console)
        case .gateway:
            if gateway == nil { loadHome(auto: true) }
            if homeReady { window.makeFirstResponder(gateway) }
        case .local:
            if online { window.makeFirstResponder(web) }
        }
    }

    private func show(_ target: PanelPane) {
        tabs.selectedSegment = target.rawValue
        selectPane()
        present()
    }

    @objc private func showConsole() { show(.console) }
    @objc private func showHome() { show(.gateway) }
    @objc private func showLocal() { show(.local) }

    @objc private func configureGateway() {
        guard !authenticating, window.attachedSheet == nil else { return }
        let alert=NSAlert()
        alert.messageText="连接 HomeGateway"
        alert.informativeText="填写管理面板地址，不能使用订阅链接或 Mihomo 控制端口。备用入口必须指向同一个网关。更改地址会关闭当前网关页，请先保存编辑。HTTP 仅适合可信内网，自动登录需要 HTTPS。"
        let primary=NSTextField(), secondary=NSTextField()
        let fields=NSStackView()
        fields.orientation = .vertical
        fields.alignment = .leading
        fields.spacing = 6
        fields.frame = NSRect(x:0,y:0,width:370,height:140)
        for (field,role) in [(primary,GatewayEndpoint.direct),(secondary,GatewayEndpoint.nas)] {
            let label=role == .direct ? "主入口" : "备用入口（选填）"
            fields.addArrangedSubview(NSTextField(labelWithString:label))
            field.setAccessibilityLabel(label)
            field.placeholderString = role == .direct ? "https://gateway.example.org" : "http://gateway.local:8080"
            field.stringValue=role.configuredURL?.absoluteString ?? ""
            field.widthAnchor.constraint(equalToConstant:370).isActive=true
            fields.addArrangedSubview(field)
        }
        let error=NSTextField(labelWithString:" ")
        error.textColor = .systemRed
        fields.addArrangedSubview(error)
        alert.accessoryView=fields
        alert.window.initialFirstResponder=primary
        alert.addButton(withTitle:"保存并连接")
        alert.addButton(withTitle:"取消")
        while alert.runModal() == .alertFirstButtonReturn {
            let backup=GatewayEndpoint.parse(secondary.stringValue)
            guard let main=GatewayEndpoint.parse(primary.stringValue),
                  backup != main, backup != nil || secondary.stringValue.isEmpty else {
                error.stringValue="请使用不同的 HTTPS 或内网 HTTP 根地址。"
                continue
            }
            GatewayEndpoint.direct.configure(main)
            GatewayEndpoint.nas.configure(backup)
            address.removeAllItems()
            address.addItems(withTitles:GatewayEndpoint.allCases.map(\.label))
            address.item(at:GatewayEndpoint.nas.rawValue)?.isEnabled=backup != nil
            endpoint = .direct
            tabs.selectedSegment=PanelPane.gateway.rawValue
            updatePane()
            pausedLogin=false
            loadHome(auto:true)
            return
        }
    }

    @objc private func changeEndpoint() {
        guard let next = GatewayEndpoint(rawValue: address.indexOfSelectedItem), next != endpoint else { return }
        if homeReady {
            let alert = NSAlert()
            alert.messageText = "切换同一网关的管理入口？"
            alert.informativeText = "当前网关页面会关闭，未保存的编辑会丢失。新地址可能需要重新登录。"
            alert.addButton(withTitle: "切换")
            alert.addButton(withTitle: "取消")
            guard alert.runModal() == .alertFirstButtonReturn else {
                address.selectItem(at: endpoint.rawValue)
                return
            }
        }
        endpoint = next
        loadHome()
    }

    private func loadHome(auto: Bool = false) {
        loginGeneration += 1
        transportFailures.remove(.gateway)
        guard endpoint.configuredURL != nil else {
            homePhase = .idle
            homeState.title = "尚未设置"
            showMessage("设置你的家庭网关","只使用本机 Clash 时，无需配置 HomeGateway。",working:false,home:true)
            return
        }
        let fallback = endpoint.alternate.configuredURL
        let downgrade = endpoint.url.scheme == "https" && fallback?.scheme == "http"
        alternate = auto && fallback != nil && !downgrade ? endpoint.alternate : nil
        address.selectItem(at: endpoint.rawValue)
        gateway?.navigationDelegate = nil
        gateway?.uiDelegate = nil
        gateway?.stopLoading()
        renewTimer?.invalidate()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let scripts = config.userContentController
        scripts.addScriptMessageHandler(self, contentWorld:.defaultClient, name:"pauseLogin")
        scripts.addScriptMessageHandler(self, contentWorld:.defaultClient, name:"loginVisible")
        scripts.addScriptMessageHandler(self, contentWorld:.defaultClient, name:"gatewayLocation")
        let logout = """
        window.addEventListener('hashchange',()=>{
          window.webkit.messageHandlers.gatewayLocation.postMessage(location.hash.slice(1))
        })
        document.addEventListener("click",event=>{
          if(event.isTrusted && event.target.closest?.("button")?.textContent.trim()==="退出登录")
            window.webkit.messageHandlers.pauseLogin.postMessage({});
        },true)
        document.addEventListener("DOMContentLoaded",()=>{
          const root=document.getElementById('root');
          if(!root)return;
          let visible;
          const changed=()=>{
            const next=!!root.querySelector('.login-card input[type=password]');
            if(next===visible)return;
            visible=next;
            window.webkit.messageHandlers.loginVisible.postMessage({visible});
          };
          new MutationObserver(changed).observe(root,{childList:true});
          changed();
        },{once:true});
        """
        scripts.addUserScript(WKUserScript(source:logout,injectionTime:.atDocumentStart,forMainFrameOnly:true,in:.defaultClient))
        let page = WKWebView(frame: .zero, configuration: config)
        gateway = page
        page.navigationDelegate = self
        page.uiDelegate = self
        homePhase = .connecting
        homeState.title = "正在连接家庭网关"
        showMessage("正在连接家庭网关", endpoint.label, working: true, home: true)
        page.load(URLRequest(url: endpoint.url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 6))
    }

    private func checkLogin() {
        guard homeReady, !pausedLogin, !authenticating, let page = gateway,
              (atHome || managing), window.isVisible else { return }
        page.evaluateJavaScript("!!document.querySelector('.login-card input[type=password]')") { [weak self] value,_ in
            guard let self, self.gateway === page, let visible = value as? Bool else { return }
            if visible {
                self.recordLogin(false)
                self.loginIfNeeded()
            } else if self.homePhase == .login {
                self.recheckSession(page)
            }
        }
    }

    private func recordLogin(_ active: Bool) {
        guard homeReady else { return }
        transportFailures.remove(.gateway)
        homePhase = active ? .ready : .login
        homeState.title = active ? "网关已登录" : "网关待登录"
        if active {
            pendingLogout = false
            pausedLogin = false
        }
        updatePane()
    }

    private func recheckSession(_ page: WKWebView) {
        let generation = loginGeneration
        page.callAsyncJavaScript(Self.checkSessionScript, arguments: [:], in: nil, in: .defaultClient) { [weak self] result in
            guard let self, self.gateway === page, self.loginGeneration == generation,
                  case .success(let value) = result, value as? String == "active" else { return }
            self.recordLogin(true)
        }
    }

    private func loginIfNeeded() {
        guard !pausedLogin, !authenticating, homePhase == .login, endpoint.url.scheme=="https" else { return }
        do {
            if let secret = try GatewayLogin.read(for:endpoint.url) { signIn(secret, save:false) }
            else if atHome && window.attachedSheet == nil { rememberLogin() }
        } catch { loginStopped("钥匙串不可用") }
    }

    private func loginStopped(_ text:String) {
        pausedLogin = true
        homeState.title = text
        updatePane()
    }

    @objc private func rememberLogin() {
        guard !authenticating, window.attachedSheet == nil else { return }
        pendingRemember = true
        showHome()
        if homePhase == .failed { loadHome(auto:true) }
        guard homeReady else { return }
        pendingRemember = false
        guard endpoint.url.scheme=="https" else {
            loginStopped("仅 HTTPS 可保存口令，请在页面登录")
            return
        }
        let dialog = NSAlert()
        dialog.messageText = "在这台 Mac 上记住管理口令"
        dialog.informativeText = "验证成功后保存到本机钥匙串。以后会话过期时自动登录。"
        let field = NSSecureTextField(frame:NSRect(x:0,y:0,width:300,height:26))
        field.placeholderString = "家庭网关管理口令"
        field.setAccessibilityLabel("家庭网关管理口令")
        dialog.accessoryView = field
        dialog.window.initialFirstResponder = field
        dialog.addButton(withTitle:"登录并记住")
        dialog.addButton(withTitle:"仅手动登录")
        pausedLogin = true
        dialog.beginSheetModal(for:window) { [weak self] result in
            let secret = field.stringValue
            field.stringValue = ""
            if result == .alertFirstButtonReturn && !secret.isEmpty { self?.signIn(secret,save:true) }
        }
    }

    private func signIn(_ password:String,save:Bool) {
        guard let page = gateway, !authenticating, homeReady else { return }
        authenticating = true
        let url = endpoint.url
        let generation = loginGeneration
        homeState.title = "正在验证管理口令"
        updatePane()
        GatewayLogin.authenticate(password,for:url) { [weak self] result in
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.authenticating = false
                guard self.gateway === page, generation == self.loginGeneration else { return }
                do {
                    let cookie = try result.get()
                    if save { try GatewayLogin.save(password,for:url) }
                    self.pausedLogin = true
                    page.configuration.websiteDataStore.httpCookieStore.setCookie(cookie) { [weak self] in
                        guard let self, self.gateway === page, generation == self.loginGeneration else { return }
                        self.homePhase = .connecting
                        self.updatePane()
                        page.reload()
                    }
                } catch GatewayLogin.Failure.invalid {
                    self.loginStopped("口令已失效，请更新")
                    if self.atHome { self.rememberLogin() }
                } catch GatewayLogin.Failure.keychain {
                    self.loginStopped("钥匙串保存失败")
                } catch { self.loginStopped("安全登录不可用，请手动登录") }
            }
        }
    }

    @objc private func forgetLogin() {
        let dialog = NSAlert()
        dialog.messageText = "忘记这台 Mac 上的口令并退出？"
        dialog.informativeText = "清除本应用所有已保存口令和会话，不更改网关密码或其他设备。"
        dialog.addButton(withTitle:"忘记并退出")
        dialog.addButton(withTitle:"取消")
        guard dialog.runModal() == .alertFirstButtonReturn else { return }
        do { try GatewayLogin.forgetAll() } catch { loginStopped("钥匙串删除失败");return }
        pausedLogin = true
        loginGeneration += 1
        renewTimer?.invalidate()
        let cookies = gateway?.configuration.websiteDataStore.httpCookieStore ?? WKWebsiteDataStore.default().httpCookieStore
        gateway?.stopLoading()
        gateway?.navigationDelegate = nil
        gateway = nil
        transportFailures.remove(.gateway)
        homePhase = .idle
        homeState.title = "家庭网关已退出"
        updatePane()
        homePane.subviews.forEach { $0.removeFromSuperview() }
        Task {
            await clearGatewayCookies(in: cookies)
            if atHome { loadHome(auto:true) }
            if managing { _ = try? await console.evaluateJavaScript("window.refreshConsole?.()") }
        }
    }

    private func clearGatewayCookies(in store: WKHTTPCookieStore) async {
        for cookie in await store.allCookies() where cookie.name == "gateway_session" &&
            GatewayEndpoint.allCases.contains(where:{$0.url.host == cookie.domain}) {
            await store.deleteCookie(cookie)
        }
    }

    @objc private func retry() {
        switch pane {
        case .console:
            if consoleReady { console.evaluateJavaScript("window.refreshConsole?.()") }
            else { loadConsole() }
        case .gateway:
            if homePhase == .ready && !confirmReload("家庭网关") { return }
            loadHome(auto: true)
        case .local:
            if edited.contains(.local) && !confirmReload("本机 Clash") { return }
            section = web.url?.fragment.flatMap(PanelSection.init(rawValue:)) ?? section
            connect()
        }
    }

    private func confirmReload(_ panel: String) -> Bool {
        let dialog = NSAlert()
        dialog.messageText = "重新载入" + panel + "？"
        dialog.informativeText = "此页面未保存的编辑会丢失。其他页面的草稿会保留。"
        dialog.addButton(withTitle: "取消")
        dialog.addButton(withTitle: "重新载入")
        return dialog.runModal() == .alertSecondButtonReturn
    }
    @objc private func showConnections() { navigate(.connections) }
    @objc private func showRules() { navigate(.rules) }

    @objc private func openClash() {
        let workspace = NSWorkspace.shared
        let appID = "io.github.clash-verge-rev.clash-verge-rev"
        if let app = workspace.urlForApplication(withBundleIdentifier: appID) {
            workspace.openApplication(at: app, configuration: NSWorkspace.OpenConfiguration())
        } else {
            let alert = NSAlert()
            alert.messageText = "找不到 Clash Verge"
            alert.informativeText = "请先安装 Clash Verge Rev 或手动打开已安装的 Clash 客户端。"
            alert.beginSheetModal(for: window)
        }
    }

    @objc private func openInBrowser() { guard !managing else { return }; NSWorkspace.shared.open(atHome ? endpoint.url : (web.url ?? sectionURL)) }

    @objc private func openDataFolder() {
        NSWorkspace.shared.open(ServiceBootstrap.dataDirectory)
    }

    @objc private func focusSearch() {
        if managing {
            window.makeFirstResponder(console)
            console.evaluateJavaScript("window.focusConsoleSearch?.()")
            return
        }
        guard let web = atHome ? gateway : self.web, atHome ? homeReady : online else { return }
        window.makeFirstResponder(web)
        web.evaluateJavaScript("Array.from(document.querySelectorAll('input[type=search]')).find(input => input.getClientRects().length)?.focus()")
    }

    private var sectionURL: URL {
        var location = URLComponents(url: ServiceBootstrap.panelURL, resolvingAgainstBaseURL: false)!
        location.fragment = section.rawValue
        return location.url!
    }

    private func navigate(_ target: PanelSection) {
        section = target
        showLocal()
        if online {
            web.evaluateJavaScript("window.location.hash = '#\(target.rawValue)'")
        } else {
            connect()
        }
    }

    private func connect(keepEditor: Bool = false) {
        guard !loading else { return }
        let preserve = keepEditor && online
        loading = true
        online = preserve
        serviceState.title = "正在连接本地服务"
        if preserve { updatePane() }
        else { showMessage("正在启动分流台", "连接本机记录服务。", working: true) }
        let helper = Bundle.main.bundleURL.appendingPathComponent(
            "Contents/Helpers/route-panel-service.app/Contents/MacOS/route-panel-service"
        )
        let bootstrap = ServiceBootstrap(helper: helper)
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let result = Result { try bootstrap.connect() }
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                if preserve && self.online {
                    self.loading = false
                    if case .success = result {
                        self.transportFailures.remove(.local)
                        self.serviceState.title = "本地面板已连接"
                    } else {
                        self.serviceState.title = "本机记录服务不可用"
                    }
                    self.completeLocalReads()
                    self.updatePane()
                    return
                }
                switch result {
                case .success:
                    self.display(self.web, in: self.localPane)
                    self.web.load(URLRequest(url: self.sectionURL, cachePolicy: .reloadIgnoringLocalCacheData))
                case .failure(let error):
                    self.showFailure(error.localizedDescription)
                }
            }
        }
    }

    private func showFailure(_ detail: String) {
        loading = false
        online = false
        completeLocalReads()
        serviceState.title = "本地服务未就绪"
        showMessage("分流台暂时不可用", detail, working: false)
    }

    private func showMessage(_ heading: String, _ detail: String, working: Bool, home: Bool = false, consoleError: Bool = false) {
        updatePane()
        let body = NSView()
        let title = NSTextField(labelWithString: heading)
        title.font = .systemFont(ofSize: 25, weight: .semibold)
        let indicator = NSTextField(wrappingLabelWithString: detail)
        indicator.textColor = .secondaryLabelColor
        indicator.font = .systemFont(ofSize: 14)
        indicator.alignment = .center
        let stack = NSStackView(views: [title, indicator])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 13
        stack.translatesAutoresizingMaskIntoConstraints = false
        if working {
            let spinner = NSProgressIndicator()
            spinner.style = .spinning
            spinner.controlSize = .small
            spinner.startAnimation(nil)
            stack.addArrangedSubview(spinner)
        } else {
            let needsAddress = home && endpoint.configuredURL == nil
            let retryButton = NSButton(title: needsAddress ? "设置网关…" : (home ? "重新连接" : "重试"),
                target:self, action:needsAddress ? #selector(configureGateway) : #selector(retry))
            retryButton.bezelStyle = .rounded
            retryButton.keyEquivalent = "\r"
            let folderButton = NSButton(title: "查看本地日志", target: self, action: #selector(openDataFolder))
            folderButton.bezelStyle = .rounded
            let buttons = NSStackView(views: home || consoleError ? [retryButton] : [retryButton, folderButton])
            if home && !needsAddress {
                let start = NSButton(title:"设置网关…",target:self,action:#selector(configureGateway))
                start.bezelStyle = .rounded
                buttons.addArrangedSubview(start)
            }
            buttons.spacing = 8
            stack.addArrangedSubview(buttons)
        }
        body.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: body.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: body.centerYAnchor),
            stack.leadingAnchor.constraint(greaterThanOrEqualTo: body.leadingAnchor, constant: 30),
            stack.trailingAnchor.constraint(lessThanOrEqualTo: body.trailingAnchor, constant: -30),
            indicator.widthAnchor.constraint(lessThanOrEqualToConstant: 500),
        ])
        display(body, in: consoleError ? consolePane : (home ? homePane : localPane))
    }

    private func accepts(_ view: WKWebView, _ url: URL?) -> Bool {
        if view === console { return url?.standardizedFileURL.path == consoleURL.standardizedFileURL.path && url?.isFileURL == true }
        if view === web { return matchesOrigin(url, ServiceBootstrap.panelURL) }
        return view === gateway && matchesOrigin(url, endpoint.url)
    }

    private func failed(_ view: WKWebView, _ detail: String) {
        if view === console {
            consoleReady = false
            showMessage("无法载入总览与策略", detail, working: false, consoleError: true)
            return
        }
        if view === web { showFailure(detail); return }
        guard view === gateway else { return }
        if let next = alternate {
            endpoint = next
            loadHome()
            return
        }
        renewTimer?.invalidate()
        homePhase = .failed
        pendingRemember = false
        homeState.title = "网关页面未就绪"
        showMessage("无法打开家庭网关", endpoint.label + " · " + detail + " 请确认已连接家庭网络，或检查网关管理服务。",
                    working: false, home: true)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame else { replyHandler(nil, "无效请求"); return }
        if message.name == "editStatus", let page = message.webView,
           (page === console || page === web), accepts(page, page.url), let dirty = message.body as? Bool {
            let target: PanelPane = page === console ? .console : .local
            if dirty { edited.insert(target) } else { edited.remove(target) }
            replyHandler(true,nil)
            return
        }
        if let page = gateway, page === message.webView, accepts(page, page.url) {
            if message.name == "gatewayLocation" {
                gatewayPage = (message.body as? String).flatMap(GatewayPage.init(rawValue:))
                updatePane()
            } else if message.name == "pauseLogin" {
                pausedLogin = true
                pendingLogout = true
                loginGeneration += 1
            } else if message.name == "loginVisible", homeReady,
                      let args = message.body as? [String:Any], let visible = args["visible"] as? Bool {
                if visible {
                    recordLogin(false)
                    if pendingLogout {
                        pendingLogout = false
                        Task { await clearGatewayCookies(in: page.configuration.websiteDataStore.httpCookieStore) }
                    }
                } else if homePhase == .login {
                    recheckSession(page)
                }
            }
            replyHandler(true,nil)
            return
        }
        guard message.name == "manager", message.webView === console, accepts(console, console.url),
              let body = message.body as? [String:Any], let op = body["op"] as? String else {
            replyHandler(nil,"无效请求"); return
        }
        switch op {
        case "shellState": replyHandler(shellState,nil)
        case "identify":
            guard homePhase == .ready else { replyHandler(nil,"请先登录家庭网关"); return }
            let generation = loginGeneration
            DeviceNames().collect { [weak self] names in
                guard self?.loginGeneration == generation, self?.homePhase == .ready else {
                    replyHandler(nil,"网关会话已变化，请重新识别")
                    return
                }
                replyHandler(names,nil)
            }
        case "home":
            let data = body["data"] as? [String:Any]
            guard let requested = data?["page"] else {
                showHome()
                replyHandler(true,nil)
                return
            }
            guard let name = requested as? String, let target = GatewayPage(rawValue: name) else {
                replyHandler(nil,"未知网关页面")
                return
            }
            showHome()
            guard homePhase == .ready, !transportFailures.contains(.gateway),
                  let page = gateway, accepts(page, page.url) else {
                replyHandler(true,nil)
                return
            }
            page.callAsyncJavaScript("location.hash = target", arguments: ["target": target.rawValue],
                                      in: nil, in: .defaultClient) { result in
                if case .failure = result { replyHandler(nil,"无法打开指定网关页面") }
                else { replyHandler(true,nil) }
            }
        case "gatewayLogin":
            showHome()
            if homePhase == .failed { loadHome(auto:true) }
            else if transportFailures.contains(.gateway) {
                if confirmReload("家庭网关") { loadHome(auto:true) }
            }
            else if homePhase == .login { loginIfNeeded() }
            replyHandler(true,nil)
        case "local": showRules(); replyHandler(true,nil)
        case "localConnections": showConnections(); replyHandler(true,nil)
        case "localRetry":
            if !online || transportFailures.contains(.local) { connect(keepEditor:true) }
            replyHandler(true,nil)
        case "read", "save":
            do {
                if op == "read" { replyHandler(try planStore.read(),nil) }
                else {
                    guard let data = body["data"] as? [String:Any] else { throw NetworkPlanStore.Failure.invalid }
                    try planStore.save(data)
                    replyHandler(true,nil)
                }
            } catch let error as NetworkPlanStore.Failure { replyHandler(nil,error.rawValue) }
            catch { replyHandler(nil,"无法读取或保存本机方案") }
        default:
            guard let operation = PanelOperation(rawValue: op) else { replyHandler(nil,"未知操作"); return }
            if operation.waitsForLocalPage && loading && pendingLocalReads.count < 8 {
                pendingLocalReads.append((operation,replyHandler))
                return
            }
            request(operation, data: body["data"] ?? [:], reply: replyHandler)
        }
    }

    private func completeLocalReads() {
        let waiting = pendingLocalReads
        pendingLocalReads.removeAll()
        for (operation, reply) in waiting {
            request(operation, data: [:], reply: reply)
        }
    }

    private func request(_ operation: PanelOperation, data: Any, reply: @escaping Reply) {
        let local = operation.local
        guard let page = local ? web : gateway, local ? online : homeReady, accepts(page,page.url) else {
            reply(nil,local ? "本机服务未连接" : "请先连接家庭网关"); return
        }
        let args: [String: Any] = [
            "op": operation.rawValue, "payload": data,
            "origin": (local ? ServiceBootstrap.panelURL : endpoint.url).absoluteString
        ]
        let generation = loginGeneration
        page.callAsyncJavaScript(Self.requestScript, arguments:args, in:nil, in:.defaultClient) { [weak self] result in
            guard let self, self.accepts(page, page.url), local || generation == self.loginGeneration else {
                reply(nil,"管理入口已切换，请刷新并核对实际状态")
                return
            }
            switch result {
            case .success(let value):
                if let response = value as? [String:Any] {
                    if (operation == .mac || operation == .snapshot) && response["status"] as? Int == 0 {
                        self.transportFailures.insert(local ? .local : .gateway)
                        if local { self.serviceState.title = "本机记录服务不可用" }
                        else { self.homeState.title = "网关管理服务不可用" }
                        self.updatePane()
                    } else if !local && response["status"] as? Int == 401 && self.homePhase == .ready {
                        self.recordLogin(false)
                    } else if operation == .snapshot && response["rules"] != nil && self.homePhase == .login {
                        self.recordLogin(true)
                    } else if (operation == .apply || operation == .legacySave) && response["revision"] != nil {
                        // The original gateway editor may still hold drafts and its old revision.
                        self.gatewayRulesChanged = true
                        self.updatePane()
                    }
                }
                reply(value,nil)
            case .failure: reply(nil,"请求中断，请刷新并核对实际状态")
            }
        }
    }

    private static let checkSessionScript = """
    const r = await fetch('/api/session',{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000)});
    const s=await r.json(); return r.ok && typeof s.authenticated==='boolean' ? (s.authenticated?'active':'login') : null;
    """

    private static let requestScript = """
    if (location.origin + '/' !== origin) throw Error('origin');
    async function api(path,body,headers={}) {
      const r=await fetch('/api/'+path,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(35000),
        ...(body ? {method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)}:{})});
      if(!r.ok) {
        const v=await r.json().catch(()=>({}));
        throw Object.assign(Error(v.error||'请求失败'),{status:r.status});
      }
      return await r.json();
    }
    try {
      if(op==='macActivity'){
        const {summary,recording,snapshot}=await api('view?minutes=60');
        const {events,targets,direct,vpn,other,failed}=summary;
        return {events,targets,direct,vpn,other,failed,recording,at:snapshot.at};
      }
      if(op==='mac'||op==='macNode'||op==='macDefaultNode'){
        const {token,...state}=await api('state');
        if(op==='mac') return state;
        const group=op==='macDefaultNode'?'default':'personal';
        return await api('node',{name:payload.name,group},{'X-Panel-Token':token});
      }
      const session=await api('session');
      if(!session.authenticated) return {error:'请先登录家庭网关',status:401};
      if(op==='snapshot'){
        const [rules,inventory,state]=await Promise.all([
          api('rules'),api('devices').catch(e=>{if(e.status===404)return null;throw e}),api('state')
        ]);
        const devices=inventory||{revision:rules.revision,mode:rules.mode,supported:false,
          policy:{enabled:false},devices:[],missingDeviceAPI:true};
        if(rules.revision!==devices.revision) return {error:'网关正在更新，请刷新',status:409};
        const {online,groups,at,mode,tun,managerVersion,connectionCount,traffic}=state;
        return {rules,devices,online,groups,nodes:Object.keys(state.nodes||{}),
                at:at??null,mode:mode??null,tun:tun??null,managerVersion:managerVersion??null,
                connectionCount:connectionCount??null,traffic:traffic??null,stateRevision:state.revision??null};
      }
      const path={validate:'plan/validate',apply:'plan/apply',select:'select',legacyCheck:'rules/validate',legacySave:'rules/apply'}[op];
      if(!path) return {error:'未知操作',status:0};
      return await api(path,payload,{'X-CSRF-Token':session.csrf});
    }catch(e){
      if(e.status)return {error:e.message,status:e.status};
      const readOnly=op==='snapshot'||op==='mac'||op==='macActivity';
      return {error:readOnly?'无法读取最新状态，请检查连接后刷新':'操作结果未确认，请刷新后核对',status:0};
    }
    """

    func webView(_ webView: WKWebView, decidePolicyFor navigation: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard accepts(webView, navigation.request.url) else {
            decisionHandler(.cancel)
            if navigation.targetFrame?.isMainFrame == true,
               (webView === gateway && homePhase == .connecting) || (webView === web && loading) {
                failed(webView, "面板跳转到了未授权的地址，已停止加载。")
            }
            return
        }
        decisionHandler(navigation.shouldPerformDownload ? .download : .allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard accepts(webView, response.response.url) else { decisionHandler(.cancel); return }
        if response.isForMainFrame, let http = response.response as? HTTPURLResponse, http.statusCode >= 400 {
            decisionHandler(.cancel)
            failed(webView, "HTTP \(http.statusCode)。")
            return
        }
        decisionHandler(response.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigation: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if accepts(webView, navigation.request.url) { webView.load(navigation.request) }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard accepts(webView, frame.request.url) else { completionHandler(false); return }
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "确认")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { selection in
            completionHandler(selection == .alertFirstButtonReturn)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard accepts(webView, webView.url) else { return }
        if webView === console {
            consoleReady = true
            if managing {
                lastStatus = shellState
                selectPane()
            }
            else { notifyConsole() }
            return
        }
        if webView === gateway {
            webView.callAsyncJavaScript(Self.checkSessionScript, arguments:[:], in:nil, in:.defaultClient) { [weak self] result in
                guard let self, webView === self.gateway else { return }
                guard case .success(let value) = result, let state = value as? String else {
                    self.failed(webView,"管理接口无响应。")
                    return
                }
                self.alternate = nil
                self.gatewayRulesChanged = false
                self.gatewayPage = webView.url?.fragment.flatMap(GatewayPage.init(rawValue:))
                self.homePhase = .login
                self.recordLogin(state == "active")
                self.display(webView, in: self.homePane)
                if self.atHome { self.window.makeFirstResponder(webView) }
                self.renewTimer?.invalidate()
                self.renewTimer = Timer.scheduledTimer(withTimeInterval:15,repeats:true) { [weak self] _ in
                    Task { @MainActor in self?.checkLogin() }
                }
                if self.pendingRemember && self.atHome { self.rememberLogin() }
                else if state == "login" { self.loginIfNeeded() }
            }
            return
        } else {
            loading = false
            online = true
            transportFailures.remove(.local)
            completeLocalReads()
            serviceState.title = "本地面板已连接"
            if webView.url?.fragment != section.rawValue {
                webView.evaluateJavaScript("window.location.hash = '#\(section.rawValue)'")
            }
        }
        updatePane()
        if !managing && atHome == (webView === gateway) { window.makeFirstResponder(webView) }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { failed(webView, error.localizedDescription) }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        self.webView(webView, didFailProvisionalNavigation: navigation, withError: error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        failed(webView, "网页进程已退出，请重试。")
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let dialog = NSSavePanel()
        dialog.nameFieldStringValue = URL(fileURLWithPath: suggestedFilename).lastPathComponent
        dialog.beginSheetModal(for: window) { answer in
            completionHandler(answer == .OK ? dialog.url : nil)
        }
    }
}
