import Foundation
import Darwin

// Read advertised names and model identifiers only. No connections to service ports.
final class DeviceNames: NSObject, NetServiceBrowserDelegate, NetServiceDelegate {
    private var browsers = [NetServiceBrowser]()
    private var services = [NetService]()
    private var results = [String:[String:String]]()
    private var finish: (([String:[String:String]])->Void)?

    func collect(_ completion: @escaping ([String:[String:String]])->Void) {
        finish = completion
        for type in ["_airplay._tcp.", "_companion-link._tcp.", "_googlecast._tcp.", "_ipp._tcp.", "_smb._tcp.", "_device-info._tcp."] {
            let browser = NetServiceBrowser()
            browsers.append(browser)
            browser.delegate = self
            browser.searchForServices(ofType:type, inDomain:"local.")
        }
        DispatchQueue.main.asyncAfter(deadline:.now()+4) { [self] in
            browsers.forEach { $0.stop() }
            services.forEach { $0.stop() }
            finish?(results)
            finish = nil
        }
    }

    func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        guard services.count < 160 else { return }
        services.append(service)
        service.delegate = self
        service.resolve(withTimeout:3)
    }

    func netServiceDidResolveAddress(_ sender: NetService) {
        let txt = sender.txtRecordData().map { NetService.dictionary(fromTXTRecord:$0) } ?? [:]
        let model = ["model","md","ty","am"].compactMap { txt[$0].flatMap { String(data:$0, encoding:.utf8) } }.first ?? ""
        for data in sender.addresses ?? [] where data.count >= MemoryLayout<sockaddr_in>.size {
            let address = data.withUnsafeBytes { $0.loadUnaligned(as:sockaddr_in.self) }
            guard address.sin_family == AF_INET else { continue }
            var ip = address.sin_addr
            var buffer = [CChar](repeating:0,count:Int(INET_ADDRSTRLEN))
            guard inet_ntop(AF_INET,&ip,&buffer,socklen_t(buffer.count)) != nil else { continue }
            let key = String(cString:buffer)
            if results[key] == nil || !model.isEmpty {
                results[key] = ["name":String(sender.name.prefix(64)), "model":String(model.prefix(64))]
            }
        }
    }
}
