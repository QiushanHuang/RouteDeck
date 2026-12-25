import Darwin
import Foundation

enum ServiceProbe: Equatable {
    case ready, legacy, missing, foreign, incompatible

    static func classify(_ body: Data) -> ServiceProbe {
        guard let identity = try? JSONDecoder().decode(Identity.self, from: body),
              identity.service == "routedeck-panel" else {
            return .foreign
        }
        if identity.apiVersion == nil || identity.apiVersion == 1 {
            return .legacy
        }
        return identity.apiVersion == 2 ? .ready : .incompatible
    }

    private struct Identity: Decodable {
        let service: String
        let apiVersion: Int?
    }
}

struct LaunchJob {
    let command: [String]
    let pid: Int32?

    init?(output: String) {
        var program: String?
        var arguments: [String] = []
        var foundPID: Int32?
        var readingArguments = false
        for line in output.split(separator: "\n") {
            let value = line.trimmingCharacters(in: .whitespaces)
            if readingArguments {
                if value == "}" {
                    readingArguments = false
                } else {
                    arguments.append(value)
                }
            } else if value.hasPrefix("program = ") {
                program = String(value.dropFirst("program = ".count))
            } else if value == "arguments = {" {
                readingArguments = true
            } else if value.hasPrefix("pid = ") {
                foundPID = Int32(value.dropFirst("pid = ".count))
            }
        }
        guard let program else { return nil }
        command = [program] + Array(arguments.dropFirst())
        pid = foundPID
    }

    var isRecognized: Bool {
        if command[0].hasSuffix("/route-panel-service.app/Contents/MacOS/route-panel-service") {
            return true
        }
        let executable = URL(fileURLWithPath: command[0]).lastPathComponent
        return executable.hasPrefix("python") && command.dropFirst().contains {
            $0.hasSuffix("/route_panel/server.py")
        }
    }

    func ownsListener(_ pids: Set<Int32>) -> Bool {
        guard isRecognized, let pid else { return false }
        return pids == Set([pid])
    }
}

struct ServiceBootstrap {
    static let port = 18765
    static let panelURL = URL(string: "http://127.0.0.1:\(port)/")!
    static let dataDirectory = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/RouteDeck", isDirectory: true)

    let helper: URL
    let port: Int
    let label: String
    let dataDirectory: URL

    init(
        helper: URL,
        port: Int = ServiceBootstrap.port,
        label: String = "com.qiushan.routedeck.helper",
        dataDirectory: URL = ServiceBootstrap.dataDirectory
    ) {
        self.helper = helper
        self.port = port
        self.label = label
        self.dataDirectory = dataDirectory
    }

    var panelURL: URL { URL(string: "http://127.0.0.1:\(port)/")! }
    private var serviceTarget: String { "gui/\(getuid())/\(label)" }
    private var logFile: String { dataDirectory.appendingPathComponent("server.log").path }

    func connect() throws {
        if probe() == .ready { return }
        guard FileManager.default.isExecutableFile(atPath: helper.path) else {
            throw BootstrapError("App 内的记录服务无法运行。请重新构建或复制完整的 App。")
        }
        try FileManager.default.createDirectory(
            at: dataDirectory, withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        let lock = open(dataDirectory.appendingPathComponent(".launch.lock").path,
                        O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard lock >= 0 else { throw BootstrapError("无法访问本地服务的启动锁。") }
        defer { close(lock) }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0 else {
            if waitForReady(seconds: 6) { return }
            throw BootstrapError("另一个窗口正在启动分流台。请稍后重试。")
        }
        defer { flock(lock, LOCK_UN) }

        var previous: LaunchJob?
        switch probe() {
        case .ready:
            return
        case .legacy:
            guard let job = currentJob(), job.ownsListener(try listenerPIDs()),
                  currentJob()?.pid == job.pid else {
                throw BootstrapError("检测到旧版服务。请先结束手动启动的旧版分流台，再点重试。")
            }
            try removeJob()
            previous = job
            guard waitForFreePort() else {
                throw BootstrapError("旧版服务尚未退出。请稍后重试。")
            }
        case .incompatible:
            throw BootstrapError("已运行的分流台使用不同接口版本。请用对应版本的 App 打开。")
        case .foreign:
            throw BootstrapError("本机端口 \(port) 已被其他服务占用。")
        case .missing:
            if let job = currentJob(), job.pid != nil {
                if job.isRecognized && waitForReady(seconds: 4) { return }
                throw BootstrapError("现有记录服务未就绪。请查看 server.log 后重试。")
            }
            guard try listenerPIDs().isEmpty else {
                throw BootstrapError("本机端口 \(port) 已被其他服务占用。")
            }
            if let job = currentJob() {
                guard job.isRecognized else {
                    throw BootstrapError("找到了同名后台任务，无法确认它属于分流台。")
                }
                try removeJob()
            }
        }

        let command = [helper.path, "--port", String(port), "--data", dataDirectory.path]
        do {
            try submit(command)
            guard waitForReady(seconds: 8) else {
                throw BootstrapError("记录服务未能启动。可在本地数据文件夹查看 server.log。")
            }
        } catch {
            if let job = currentJob(), job.command.first == helper.path { try? removeJob() }
            if let previous, waitForFreePort(), currentJob() == nil { try? submit(previous.command) }
            throw error
        }
    }

    private func probe() -> ServiceProbe {
        let result = try? run(
            "/usr/bin/curl",
            ["--noproxy", "*", "--connect-timeout", "0.5", "--max-time", "0.8",
             "--max-filesize", "8192", "--silent", "--fail",
             panelURL.appendingPathComponent("api/ping").absoluteString]
        )
        guard let result else { return .missing }
        if result.status == 7 || result.status == 28 { return .missing }
        guard result.status == 0 else { return .foreign }
        return ServiceProbe.classify(result.data)
    }

    private func currentJob() -> LaunchJob? {
        guard let result = try? run("/bin/launchctl", ["print", serviceTarget]),
              result.status == 0 else { return nil }
        return LaunchJob(output: result.text)
    }

    private func listenerPIDs() throws -> Set<Int32> {
        let result = try run("/usr/sbin/lsof", ["-nP", "-a", "-i4TCP:\(port)", "-sTCP:LISTEN", "-Fp"])
        guard result.status == 0 || result.status == 1 else {
            throw BootstrapError("无法核对本机端口 \(port) 的占用情况。")
        }
        return Set(result.text.split(separator: "\n").compactMap { line in
            line.first == "p" ? Int32(line.dropFirst()) : nil
        })
    }

    private func submit(_ command: [String]) throws {
        let result = try run(
            "/bin/launchctl", ["submit", "-l", label, "-o", logFile, "-e", logFile, "--"] + command
        )
        guard result.status == 0 else {
            throw BootstrapError("macOS 无法启动分流台的后台任务。请重试。")
        }
    }

    private func removeJob() throws {
        let result = try run("/bin/launchctl", ["bootout", serviceTarget])
        guard result.status == 0 else {
            throw BootstrapError("macOS 无法停止已有的分流台后台任务。")
        }
    }

    private func waitForReady(seconds: TimeInterval) -> Bool {
        let until = ProcessInfo.processInfo.systemUptime + seconds
        repeat {
            switch probe() {
            case .ready: return true
            case .foreign, .incompatible: return false
            case .legacy, .missing: Thread.sleep(forTimeInterval: 0.2)
            }
        } while ProcessInfo.processInfo.systemUptime < until
        return false
    }

    private func waitForFreePort() -> Bool {
        let until = ProcessInfo.processInfo.systemUptime + 5
        repeat {
            if (try? listenerPIDs()) == Set<Int32>() { return true }
            Thread.sleep(forTimeInterval: 0.15)
        } while ProcessInfo.processInfo.systemUptime < until
        return false
    }

    private func run(_ executable: String, _ arguments: [String]) throws -> CommandResult {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        let output = Pipe()
        process.standardOutput = output
        process.standardError = output
        try process.run()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return CommandResult(status: process.terminationStatus, data: data)
    }
}

private struct CommandResult {
    let status: Int32
    let data: Data
    var text: String { String(decoding: data, as: UTF8.self) }
}

struct BootstrapError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
    init(_ message: String) { self.message = message }
}
