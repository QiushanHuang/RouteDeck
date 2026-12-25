import Darwin
import Foundation
import SystemConfiguration

enum PanelPane: Int, CaseIterable {
    case console, local, gateway

    var title: String {
        switch self {
        case .console: return "总览与策略"
        case .local: return "本机 Clash"
        case .gateway: return "家庭网关"
        }
    }

    var key: String {
        switch self {
        case .console: return "console"
        case .local: return "local"
        case .gateway: return "gateway"
        }
    }
}

enum GatewayPhase: String {
    case idle, connecting, login, ready, failed

    var allowsRequests: Bool { self == .login || self == .ready }
}

enum GatewayPage: String, CaseIterable {
    case subscriptions, rules, connections, proxies, home, devices, settings

    var scopeHint: String? {
        switch self {
        case .devices: return "白名单 · 逐台分流请用总览"
        case .rules: return "网关基础规则"
        default: return nil
        }
    }
}

enum PanelOperation: String {
    case mac, macActivity, macNode, macDefaultNode
    case snapshot, validate, apply, select, legacyCheck, legacySave

    var local: Bool {
        switch self {
        case .mac, .macActivity, .macNode, .macDefaultNode: return true
        default: return false
        }
    }

    var waitsForLocalPage: Bool { self == .mac || self == .macActivity }
}

enum WiFiAddress {
    // A display hint only. Never identify a device or grant access using this address.
    static func current() -> String? {
        let interfaces = SCNetworkInterfaceCopyAll() as? [SCNetworkInterface] ?? []
        let wireless = Set(interfaces.compactMap { item -> String? in
            guard SCNetworkInterfaceGetInterfaceType(item) as String? == kSCNetworkInterfaceTypeIEEE80211 as String else {
                return nil
            }
            return SCNetworkInterfaceGetBSDName(item) as String?
        })
        var head: UnsafeMutablePointer<ifaddrs>?
        guard !wireless.isEmpty, getifaddrs(&head) == 0, let head else { return nil }
        defer { freeifaddrs(head) }
        var cursor: UnsafeMutablePointer<ifaddrs>? = head
        while let interface = cursor?.pointee {
            cursor = interface.ifa_next
            guard let address = interface.ifa_addr, address.pointee.sa_family == AF_INET,
                  wireless.contains(String(cString: interface.ifa_name)),
                  interface.ifa_flags & UInt32(IFF_UP) != 0 else { continue }
            var host = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
            if getnameinfo(address, socklen_t(address.pointee.sa_len), &host, socklen_t(host.count),
                           nil, 0, NI_NUMERICHOST) == 0 {
                let ip = String(cString: host)
                if !ip.hasPrefix("169.254.") && ip != "0.0.0.0" { return ip }
            }
        }
        return nil
    }
}

/// One baseline per dashboard window. A cooperating writer holds the lock only
/// across its comparison and atomic replacement, never while the user edits.
final class NetworkPlanStore {
    enum Failure: String, Error {
        case noBaseline = "尚未读取本机方案，请先重新打开总览"
        case invalid = "本机方案格式有误，已保留原文件"
        case tooLarge = "方案过大，请精简后再保存"
        case changed = "另一个窗口已更改本机方案。为防止覆盖，请先保留当前修改，再重新打开应用"
        case busy = "另一窗口正在保存方案，请稍后重试"
        case unavailable = "无法访问本机方案文件"
    }

    private let folder: URL
    private let file: URL
    private var readOnce = false
    private var baseline: Data?

    init(folder: URL) {
        self.folder = folder
        file = folder.appendingPathComponent("NetworkPlan.json")
    }

    private func currentData() throws -> Data? {
        do { return try Data(contentsOf: file) }
        catch CocoaError.fileReadNoSuchFile { return nil }
    }

    func read() throws -> [String: Any] {
        let bytes = try currentData()
        var result = [String: Any]()
        if let bytes {
            guard let stored = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any] else {
                throw Failure.invalid
            }
            result = stored
        }
        baseline = bytes
        readOnce = true
        return result
    }

    func save(_ plan: [String: Any]) throws {
        guard readOnce else { throw Failure.noBaseline }
        guard JSONSerialization.isValidJSONObject(plan) else { throw Failure.invalid }
        let data = try JSONSerialization.data(withJSONObject: plan, options: [.sortedKeys])
        guard data.count < 2_000_000 else { throw Failure.tooLarge }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        let latch = open(folder.appendingPathComponent(".NetworkPlan.lock").path,
                         O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard latch >= 0 else { throw Failure.unavailable }
        defer { close(latch) }
        guard flock(latch, LOCK_EX | LOCK_NB) == 0 else { throw Failure.busy }
        defer { flock(latch, LOCK_UN) }
        guard try currentData() == baseline else { throw Failure.changed }
        if data != baseline {
            try data.write(to: file, options: .atomic)
            baseline = data
        }
    }
}

enum GatewayEndpoint: Int, CaseIterable {
    case nas, direct

    var alternate: GatewayEndpoint { self == .nas ? .direct : .nas }
    var key: String { self == .nas ? "nas" : "direct" }

    // Store only origins. Do not accept paths, credentials or subscription links.
    static func parse(_ input:String) -> URL? {
        let text = input.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !text.contains(where:{$0.isWhitespace}), !text.contains("\\"),
              !text.contains("%"), !text.contains("@"), !text.hasSuffix(":"),
              var u = URLComponents(string:text), let scheme = u.scheme?.lowercased(),
              let host = u.host?.lowercased(), !host.isEmpty,
              u.user == nil, u.password == nil, u.query == nil, u.fragment == nil,
              u.path.isEmpty || u.path == "/", ["https","http"].contains(scheme),
              (1...65535).contains(u.port ?? 80), !host.contains(":"),
              host.count <= 253, !text.hasSuffix(":/"),
              host.components(separatedBy:".").allSatisfy({ label in
                  !label.isEmpty && label.count<=63 && !label.hasPrefix("-") && !label.hasSuffix("-") &&
                  label.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0=="-") }
              }) else { return nil }
        var ip = in_addr()
        let ipv4 = inet_pton(AF_INET, host, &ip) == 1
        if !ipv4 && host.split(separator:".").last?.allSatisfy({$0.isNumber}) == true { return nil }
        if scheme=="http" {
            let b=UInt32(bigEndian:ip.s_addr)
            let local = ipv4 && (b>>24==10 || b>>24==127 || b>>20==0xac1 || b>>16==0xc0a8)
            guard local || host=="localhost" || host.hasSuffix(".local") else { return nil }
        }
        if (scheme=="http" && u.port==80) || (scheme=="https" && u.port==443) { u.port=nil }
        u.host=host; u.scheme=scheme; u.path="/"
        guard let url=u.url, !matchesOrigin(url,ServiceBootstrap.panelURL) else { return nil }
        return url
    }
    private var preference: String { "Gateway."+key }
    var configuredURL:URL? {
        Self.parse(UserDefaults.standard.string(forKey:preference) ?? "")
    }
    func configure(_ address:URL?) {
        UserDefaults.standard.set(address?.absoluteString,forKey:preference)
    }
    var url:URL { configuredURL ?? URL(string:"about:blank")! }
    var label: String {
        let role = self == .nas ? "备用" : "主入口"
        guard let address=configuredURL else { return role+" · 未设置" }
        return role+" · "+(address.scheme=="https" ? "HTTPS " : "HTTP ")+(address.host ?? "")+(address.port.map { ":"+String($0) } ?? "")
    }
}

func matchesOrigin(_ candidate: URL?, _ origin: URL) -> Bool {
    guard let url = candidate else { return false }
    return url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port
        && url.user == nil && url.password == nil
}
