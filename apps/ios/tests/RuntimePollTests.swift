import Foundation
import Observation

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); exit(1) }
}

/// Stand-ins for what the sources under test only name.
final class Analytics {
    static let shared = Analytics()
    func track(_ event: String, teamID: String? = nil, properties: [String: Any] = [:]) {}
}

@Observable final class AuthSession { var user: NuphosUser? }

/// Answers the team's runtime and device lists and counts those reads. The
/// conversation listings get an empty page; everything else is a 404. The
/// counters sit behind a lock: URLSession may call `startLoading` on the main
/// thread, where a `DispatchQueue.main.sync` would deadlock.
private final class Backend: URLProtocol, @unchecked Sendable {
    static let lock = NSLock()
    nonisolated(unsafe) static var runtimes = ""
    nonisolated(unsafe) static var devices = ""
    nonisolated(unsafe) static var runtimeReads = 0
    nonisolated(unsafe) static var deviceReads = 0
    nonisolated(unsafe) static var runtimeFailures = 0
    static func snapshot() -> (runtimes: String, runtimeReads: Int, deviceReads: Int) {
        lock.lock()
        defer { lock.unlock() }
        return (runtimes, runtimeReads, deviceReads)
    }
    static func setRuntimes(_ rows: String) {
        lock.lock()
        runtimes = rows
        lock.unlock()
    }
    static func setDevices(_ rows: String) {
        lock.lock()
        devices = rows
        lock.unlock()
    }
    static func failRuntimes(_ count: Int) {
        lock.lock()
        runtimeFailures = count
        lock.unlock()
    }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        var status = 404
        var body = "{}"
        if request.httpMethod == "GET", url.path.hasSuffix("/agent-runtimes") {
            let rows: String? = {
                Self.lock.lock()
                defer { Self.lock.unlock() }
                Self.runtimeReads += 1
                if Self.runtimeFailures > 0 {
                    Self.runtimeFailures -= 1
                    return nil
                }
                return Self.runtimes
            }()
            if let rows = rows {
                status = 200
                body = #"{"runtimes":[\#(rows)]}"#
            } else {
                status = 500
                body = #"{"error":"runtime list failed"}"#
            }
        } else if request.httpMethod == "GET", url.path.hasSuffix("/agent/devices") {
            Self.lock.lock()
            Self.deviceReads += 1
            let rows = Self.devices
            Self.lock.unlock()
            status = 200
            body = #"{"devices":[\#(rows)]}"#
        } else if request.httpMethod == "GET", url.path.hasSuffix("/agent/conversations") {
            status = 200
            body = #"{"conversations":[],"nextCursor":null,"hasMore":false}"#
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1",
                                                               headerFields: ["Content-Type": "application/json"])!,
                            cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private let signedOut = #"{"id":"codex","provider":"claude-code","label":"Codex","status":"active","kind":"local","local":{"ownerUserId":"u1","deviceId":"box","deviceLabel":"Computer 1","signedIn":false}}"#
/// A free Box whose host dropped on its way, before it listed a runtime (#5018).
private let box = #"{"deviceId":"box","label":"Computer 1","access":"owner","box":{"state":"running"},"metricsStatus":"offline","metrics":null,"online":false}"#
private let signedIn = #"{"id":"opencode","provider":"claude-code","label":"OpenCode","status":"active","kind":"local","local":{"ownerUserId":"u1","deviceId":"box","deviceLabel":"Computer 1","signedIn":true}}"#

/// A fresh account key per store: the store's launch cache would otherwise
/// restore this team, `select` would return early, and nothing would load.
/// The devices load once, as Home's empty state loads them, unless the test
/// leaves that to the poll.
@MainActor
private func makeStore(loadingDevices: Bool = true) async -> AgentStore {
    let store = AgentStore(token: "token-\(UUID().uuidString)", loadsHistory: true)
    let team = try! JSONDecoder().decode(Team.self, from: Data(#"{"id":"team","name":"Demo Studio"}"#.utf8))
    store.select(team: team)
    if loadingDevices { await store.loadAgentDevices(metrics: false) }
    store.startPolling()
    return store
}

/// While a Box is on its way, the list's own poll keeps reading the runtimes
/// and devices until one is selectable: a Box still coming up lists none yet,
/// and its host can drop and come back before any joins (#5018). With no Box
/// on its way, or once a runtime is selectable, it reads neither.
@main
enum RuntimePollTests {
    @MainActor
    static func main() async {
        URLProtocol.registerClass(Backend.self)

        // No Box: nothing to wait for, so no extra reads however empty the list.
        do {
            let quiet = await makeStore()
            for _ in 0..<400 where !quiet.runtimesLoaded { try? await Task.sleep(for: .milliseconds(25)) }
            check(quiet.runtimesLoaded && quiet.runtimes.isEmpty, "The empty runtime list did not load")
            let idle = Backend.snapshot()
            try? await Task.sleep(for: .milliseconds(4000))
            let after = Backend.snapshot()
            check(after.runtimeReads == idle.runtimeReads, "The poller read the runtimes with no Box on its way")
            check(after.deviceReads == idle.deviceReads, "The poller read the devices with no Box on its way")
        }

        // Devices not loaded yet: the poll loads them and finds the Box.
        Backend.setDevices(box)
        Backend.failRuntimes(1)
        let start = Backend.snapshot().runtimeReads
        let store = await makeStore(loadingDevices: false)
        for _ in 0..<400 where !store.runtimesLoaded { try? await Task.sleep(for: .milliseconds(25)) }
        check(Backend.snapshot().runtimeReads >= start + 2, "The poller did not retry a failed runtimes load")
        check(store.runtimesLoaded && store.runtimes.isEmpty, "The empty runtime list did not load")
        let waiting = Backend.snapshot()
        try? await Task.sleep(for: .milliseconds(4000))
        let reads = Backend.snapshot()
        check(reads.runtimeReads >= waiting.runtimeReads + 1, "The poller did not re-read the runtimes while none was listed")
        check(reads.deviceReads >= waiting.deviceReads + 1, "The poller did not re-read the devices while no runtime was listed")

        Backend.setRuntimes(signedOut)
        for _ in 0..<400 where store.runtimes.isEmpty { try? await Task.sleep(for: .milliseconds(25)) }
        check(store.runtimes.map(\.id) == ["codex"], "The unselectable runtime did not list")
        let before = Backend.snapshot().runtimeReads
        try? await Task.sleep(for: .milliseconds(4500))
        check(Backend.snapshot().runtimeReads > before, "The poller stopped while every listed runtime was unselectable")

        // A selectable runtime: nothing left to wait for, so the extra reads stop.
        Backend.setRuntimes("\(signedOut),\(signedIn)")
        for _ in 0..<400 where store.runtimes.count < 2 { try? await Task.sleep(for: .milliseconds(25)) }
        check(store.canStartTask, "The selectable runtime did not reach the store")
        // Let the poll that read it finish its device read.
        try? await Task.sleep(for: .milliseconds(1000))
        let settled = Backend.snapshot()
        try? await Task.sleep(for: .milliseconds(4000))
        let done = Backend.snapshot()
        check(done.runtimeReads == settled.runtimeReads, "The poller kept reading the runtimes after a selectable one joined")
        check(done.deviceReads == settled.deviceReads, "The poller kept reading the devices after a selectable one joined")
        print("Runtime poll passed")
    }
}
