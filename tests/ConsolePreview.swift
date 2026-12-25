import AppKit
import WebKit

/// Runs only the bundled HTML and injected, synthetic fixtures. There is no native bridge.
@main @MainActor
struct ConsolePreview {
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task {
            do { try await run(); exit(0) }
            catch { print("Preview error:",error); exit(1) }
        }
        app.run()
    }
    static func run() async throws {
        let args = CommandLine.arguments
        let base = URL(fileURLWithPath:args[1])
        let output = URL(fileURLWithPath:args[2])
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let script = try String(contentsOfFile:"tests/console-fixture.js",encoding:.utf8)
        config.userContentController.addUserScript(WKUserScript(source:script,injectionTime:.atDocumentStart,forMainFrameOnly:true))
        let view = WKWebView(frame:NSRect(x:0,y:0,width:1180,height:730),configuration:config)
        let window = NSWindow(contentRect:view.frame,styleMask:.borderless,backing:.buffered,defer:false)
        window.contentView = view
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named:.aqua)
        window.alphaValue = 0.01
        window.orderBack(nil)
        view.loadFileURL(base.appendingPathComponent("index.html"),allowingReadAccessTo:base)
        func pause(_ ms:Int) async throws {try await Task.sleep(nanoseconds:UInt64(ms)*1000000)}
        try await pause(350)
        for _ in 0..<100 {
            if !view.isLoading {break}
            try await pause(50)
        }
        func evaluate(_ js:String) async throws -> Any? {
            do {return try await withCheckedThrowingContinuation { done in view.callAsyncJavaScript(js,arguments:[:],in:nil,in:.page) { result in done.resume(with:result) } }}
            catch {print((error as NSError).userInfo);throw error}
        }
        let steps = try JSONSerialization.jsonObject(with:Data(contentsOf:URL(fileURLWithPath:args[3]))) as! [[String:Any]]
        for step in steps {
            if let dark = step["dark"] as? Bool { window.appearance=NSAppearance(named:dark ? .darkAqua : .aqua) }
            if let width = step["width"] as? Int {window.setContentSize(NSSize(width:width,height:step["height"] as? Int ?? 730))}
            if let js=step["js"] as? String {
                if let v=try await evaluate(js){print(v)}
            }
            try await pause(step["ms"] as? Int ?? 180)
            if let name=step["capture"] as? String {
                let image = try await view.takeSnapshot(configuration:nil)
                guard let tiff = image.tiffRepresentation,
                      let data = NSBitmapImageRep(data:tiff)?.representation(using:.png,properties:[:]) else {fatalError("Missing snapshot")}
                try data.write(to:output.appendingPathComponent(name+".png"))
                print("Captured",name)
            }
            if let errors=try await evaluate("return fixture.errors.join(' / ')") as? String,!errors.isEmpty {
                print(errors);exit(2)
            }
        }
        window.close()
    }
}
