import Foundation

@main
struct NetworkScopeTests {
    static func main() throws {
        let primary = GatewayEndpoint.parse("http://gateway.local:8080/")!
        let alternate = GatewayEndpoint.parse("http://127.0.0.1:18080")!
        let origins = [ServiceBootstrap.panelURL,primary,alternate]
        precondition(GatewayEndpoint.parse("https://EXAMPLE.org:443")?.absoluteString == "https://example.org/")
        for invalid in ["", "file:///example", "http://example.org", "http://gateway.local:0/", "http://gateway.local:65536/",
                        "https://name:password@example.org", "https://host.example/other", "https://host.example?secret",
                        "https://host.example#fragment", "http://127.0.0.1:18765","http://10.0.0.1:","ftp://gateway.local"] {
            precondition(GatewayEndpoint.parse(invalid)==nil,invalid)
        }
        for origin in origins {
            precondition(matchesOrigin(origin.appendingPathComponent("api/session"), origin))
            for other in origins where other != origin {
                precondition(!matchesOrigin(other, origin))
            }
            for altered in ["https://", "http://login@", "http://evil.example/"] {
                let url = URL(string: origin.absoluteString.replacingOccurrences(of: "http://", with: altered))
                precondition(!matchesOrigin(url, origin))
            }
            precondition(!matchesOrigin(URL(string: "http://\(origin.host!):1234/"), origin))
            precondition(!matchesOrigin(nil, origin))
        }
        print("Origin isolation passed")

        precondition(PanelPane.allCases.map(\.key) == ["console", "local", "gateway"])
        precondition(GatewayEndpoint.direct.alternate == .nas)
        precondition(GatewayEndpoint.nas.alternate == .direct)
        precondition(!GatewayPhase.idle.allowsRequests && !GatewayPhase.failed.allowsRequests)
        precondition(!GatewayPhase.connecting.allowsRequests && GatewayPhase.ready.allowsRequests)
        for op in [PanelOperation.mac, .macActivity, .macNode, .macDefaultNode] {
            precondition(op.local)
        }
        for op in [PanelOperation.snapshot, .apply, .validate, .select, .legacySave, .legacyCheck] {
            precondition(!op.local && !op.waitsForLocalPage)
        }
        precondition(PanelOperation.macActivity.waitsForLocalPage)
        precondition(!PanelOperation.macDefaultNode.waitsForLocalPage)
        precondition(PanelOperation(rawValue: "login") == nil)
        precondition(GatewayPage.allCases.count == 7)
        precondition(GatewayPage(rawValue: "devices")?.scopeHint != nil)
        precondition(GatewayPage(rawValue: "rules")?.scopeHint != nil)
        for invalid in ["", "logs", "login", "#settings", "settings?confirm=true", "https://example.invalid"] {
            precondition(GatewayPage(rawValue: invalid) == nil)
        }
        print("Panel scope and read-only startup queue passed")

        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let current = NetworkPlanStore(folder: folder)
        let other = NetworkPlanStore(folder: folder)
        do { try current.save([:]); preconditionFailure() }
        catch NetworkPlanStore.Failure.noBaseline {}
        let empty = try current.read()
        precondition(empty.isEmpty)
        _ = try other.read()
        try current.save(["draft": "first"])
        do { try other.save(["draft": "lost"]); preconditionFailure() }
        catch NetworkPlanStore.Failure.changed {}
        let first = try other.read()
        precondition(first["draft"] as? String == "first")
        try other.save(["draft": "second"])
        try other.save(["draft": "third"])
        do { try current.save(["draft": "obsolete"]); preconditionFailure() }
        catch NetworkPlanStore.Failure.changed {}
        let unchanged = try current.read()
        precondition(unchanged["draft"] as? String == "third")
        let file = folder.appendingPathComponent("NetworkPlan.json")
        try FileManager.default.removeItem(at: file)
        do { try current.save([:]); preconditionFailure() }
        catch NetworkPlanStore.Failure.changed {}
        try Data("[]".utf8).write(to: file)
        do { _ = try current.read(); preconditionFailure() }
        catch NetworkPlanStore.Failure.invalid {}
        print("Plan creation, consecutive saves, competing updates, deletion and malformed data passed")
    }
}
