import Foundation

@main
struct ServiceBootstrapTests {
    static func main() throws {
        let legacy = try requireJob("""
        gui/501/com.qiushan.routedeck.helper = {
            state = running
            program = /usr/local/bin/python3
            arguments = {
                /usr/local/bin/python3
                /test-fixtures/Project Folder/route_panel/server.py
            }
            pid = 4021
        }
        """)
        precondition(legacy.command.last == "/test-fixtures/Project Folder/route_panel/server.py")
        precondition(legacy.ownsListener([4021]))
        precondition(!legacy.ownsListener([4022]))
        precondition(!legacy.ownsListener([4021, 4022]))

        let unrelated = try requireJob("""
        program = /usr/local/bin/python3
        arguments = {
            /usr/local/bin/python3
            /test-fixtures/another-project/server.py
        }
        pid = 4021
        """)
        precondition(!unrelated.ownsListener([4021]))
        let helper = try requireJob("""
        program = /test-fixtures/Clash 分流台.app/Contents/Helpers/route-panel-service.app/Contents/MacOS/route-panel-service
        arguments = {
            /test-fixtures/Clash 分流台.app/Contents/Helpers/route-panel-service.app/Contents/MacOS/route-panel-service
            --port
            18765
        }
        """)
        precondition(helper.isRecognized && helper.pid == nil)
        precondition(ServiceProbe.classify(Data(#"{"service":"routedeck-panel","apiVersion":2}"#.utf8)) == .ready)
        precondition(ServiceProbe.classify(Data(#"{"service":"routedeck-panel"}"#.utf8)) == .legacy)
        precondition(ServiceProbe.classify(Data(#"{"service":"routedeck-panel","apiVersion":99}"#.utf8)) == .incompatible)
        precondition(ServiceProbe.classify(Data(#"{"service":"other"}"#.utf8)) == .foreign)
        print("macOS bootstrap identification checks passed")
    }

    private static func requireJob(_ text: String) throws -> LaunchJob {
        guard let job = LaunchJob(output: text) else {
            throw NSError(domain: "ServiceBootstrapTests", code: 1)
        }
        return job
    }
}
