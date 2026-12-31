import Foundation
import Testing
@testable import nuphos_ios

private func check(_ condition: Bool, _ message: String) {
    if !condition { Issue.record(Comment(rawValue: message)) }
}

/// The error a request ends with. A blocked request never reaches the network,
/// so these pass offline and would fail by message if one ever did.
private func failure(_ session: URLSession, _ url: String) async -> String? {
    do {
        _ = try await session.data(from: URL(string: url)!)
        return nil
    } catch {
        return error.localizedDescription
    }
}

private let blocked = "Preview mode blocked this request"

/// Preview mode, once installed, holds for the life of the process: it moves the API host,
/// blocks the network and turns off the launch cache, which LaunchCacheTests then reads.
/// So this suite runs only in a process of its own, started with
/// TEST_RUNNER_NUPHOS_PREVIEW_ISOLATION=1, as ci.yml starts it.
private let ownProcess = ProcessInfo.processInfo.environment["NUPHOS_PREVIEW_ISOLATION"] == "1"

struct PreviewIsolationTests {
    @Test(.enabled(if: ownProcess, "needs a process of its own: set TEST_RUNNER_NUPHOS_PREVIEW_ISOLATION=1"))
    static func run() async throws {
        let route = PreviewIsolation.route
        check(route(URL(string: "https://api.preview.invalid/teams")) == .fixture, "the preview API is the fixture")
        for url in ["https://api.nuphos.ai/agent/chat", "wss://api.nuphos.ai/x", "http://nuphos.ai/",
                    "https://lh3.googleusercontent.com/a", "https://127.0.0.1.example.com/", "https://example.com/"] {
            check(route(URL(string: url)) == .blocked, "\(url) is blocked")
        }
        for url in ["http://127.0.0.1:8765/a.png", "http://localhost:3000/", "file:///tmp/a.png", "data:image/png;base64,AA"] {
            check(route(URL(string: url)) == .local, "\(url) stays local")
        }
        check(route(nil) == .blocked, "no URL is blocked")

        check(PreviewIsolation.isPreview(arguments: ["-preview-home"], fixture: nil), "a preview argument is preview")
        check(PreviewIsolation.isPreview(arguments: [], fixture: "/tmp/f.json"), "a fixture is preview")
        check(!PreviewIsolation.isPreview(arguments: ["app"], fixture: nil), "a normal launch is not preview")
        check(!PreviewIsolation.isPreview(arguments: ["-preview-home", "-share-verification"], fixture: nil),
              "share verification runs its own backend")

        check(!PreviewIsolation.isPreview(arguments: ["-clear-preview"], fixture: "/tmp/stale.json"),
              "explicitly clearing a persisted fixture restores a normal launch")
        UserDefaults.standard.set("/tmp/stale.json", forKey: "previewResponses")
        PreviewIsolation.installIfPreview(arguments: ["-clear-preview"], fixture: "/tmp/stale.json")
        check(UserDefaults.standard.string(forKey: "previewResponses") == nil,
              "clearing preview happens before transport registration")

        // A normal launch changes nothing.
        PreviewIsolation.installIfPreview(arguments: ["app"], fixture: nil)
        check(!PreviewIsolation.isActive, "a normal launch stays inactive")
        check(NuphosAPI.baseURL == NuphosAPI.defaultBaseURL, "a normal launch keeps the backend")
        check(!(URLSessionConfiguration.default.protocolClasses ?? []).contains { $0 == PreviewTransport.self },
              "a normal launch leaves sessions alone")

        let fixture = FileManager.default.temporaryDirectory.appendingPathComponent("preview-\(UUID().uuidString).json")
        try! Data(#"{"GET /teams": {"status": 200, "body": {"teams": []}}}"#.utf8).write(to: fixture)
        defer { try? FileManager.default.removeItem(at: fixture) }
        UserDefaults.standard.set(fixture.path, forKey: "previewResponses")
        defer { UserDefaults.standard.removeObject(forKey: "previewResponses") }

        PreviewIsolation.installIfPreview(arguments: ["-preview-home"], fixture: fixture.path)
        check(PreviewIsolation.isActive, "preview is active")
        check(NuphosAPI.baseURL == PreviewIsolation.apiBase, "the API moves to the reserved host")

        for (name, session) in [
            ("shared", URLSession.shared),
            ("default", URLSession(configuration: .default)),
            ("ephemeral", URLSession(configuration: .ephemeral)),
        ] {
            for url in ["https://api.nuphos.ai/avatars/a.webp", "https://lh3.googleusercontent.com/a", "https://example.com/"] {
                let message = await failure(session, url)
                check(message?.contains(blocked) == true, "\(name) blocks \(url), got \(message ?? "a response")")
            }
            let (data, response) = try! await session.data(from: NuphosAPI.baseURL.appending(path: "teams"))
            check((response as? HTTPURLResponse)?.statusCode == 200, "\(name) answers from the fixture")
            check(String(data: data, encoding: .utf8)?.contains("teams") == true, "\(name) returns the fixture body")
        }

        // What an `activeRun` fixture starts.
        var request = URLRequest(url: NuphosAPI.defaultBaseURL.appending(path: "agent/chat"))
        request.httpMethod = "POST"
        do {
            for try await _ in SSEClient.events(for: request) { check(false, "a blocked stream sent an event") }
            check(false, "a blocked stream ended without failing")
        } catch {
            check(error.localizedDescription.contains(blocked), "SSEClient is blocked, got \(error)")
        }

        check(PreviewIsolation.refuses(URL(string: "https://example.com/")!), "a web view refuses the network")
        check(!PreviewIsolation.refuses(URL(string: "http://localhost:3000/")!), "a web view can open a local page")
        #if os(iOS) && DEBUG && targetEnvironment(simulator)
        try await carConnectsBeforePhone()
        #endif
        print("PASS: preview mode stays off the network on every session, and a normal launch is untouched")
    }
}

#if os(iOS) && !targetEnvironment(macCatalyst)
extension PreviewIsolationTests {
    #if DEBUG && targetEnvironment(simulator)
    /// Uses the app's isolated preview transport. No HomeView, account, hardware or call.
    @MainActor static func carConnectsBeforePhone() async throws {
        // Team membership reconciliation clears temporary transfers. Keep
        // the simulated server outside the documents managed by that flow.
        let directory = try FileManager.default.url(for: .applicationSupportDirectory,
            in: .userDomainMask, appropriateFor: nil, create: true)
        let file = directory.appendingPathComponent("car-preview-" + UUID().uuidString + ".json")
        let json = #"""
        {
          "GET /teams":{"status":200,"body":{"teams":[{"id":"car-team","name":"Car team","role":"EDITOR"}]}},
          "GET /agent/conversations":{"status":200,"body":{"conversations":[],"hasMore":false,"nextCursor":null}},
          "GET /agent/conversations?kind=channel":{"status":200,"body":{"conversations":[],"hasMore":false,"nextCursor":null}},
          "GET /agent/conversations?bots=true":{"status":200,"body":{"conversations":[
              {"sessionId":"bot-ok","teamId":"car-team","avatar":"05-rembrandt","title":"River"},
              {"sessionId":"not-writable","teamId":"car-team","avatar":"05-rembrandt","title":"Hidden","readOnly":true},
              {"sessionId":"different","teamId":"elsewhere","avatar":"05-rembrandt","title":"Other account"}
          ],"hasMore":false,"nextCursor":null}}
        }
        """#
        try Data(json.utf8).write(to: file)
        let defaults = UserDefaults.standard
        let previous = defaults.string(forKey: "previewResponses")
        let cache = "car-cold-\(UUID().uuidString)"
        setenv("NUPHOS_PREVIEW_LAUNCH_CACHE", cache, 1)
        defer {
            defaults.set(previous, forKey: "previewResponses")
            try? FileManager.default.removeItem(at: file)
            LaunchCache.clear()
            unsetenv("NUPHOS_PREVIEW_LAUNCH_CACHE")
        }
        defaults.set(file.path, forKey: "previewResponses")
        try #require(PreviewIsolation.isActive && NuphosAPI.baseURL.host == "api.preview.invalid")
        let first = try await NuphosAPI.conversations(token: "preview-only", teamId: "car-team", channels: true)
        try #require(first.conversations.isEmpty)
        let bots = try await NuphosAPI.conversations(token: "preview-only", teamId: "car-team", bots: true)
        try #require(bots.conversations.count == 3)
        let startup = CarVoiceBootstrap()
        let voice = CarVoiceConnection(startup: startup)
        let id = UUID()
        #expect(voice.targets.isEmpty)
        voice.connect(id)
        defer { voice.disconnect(id) }
        for _ in 0..<800 where voice.targets.isEmpty {
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(voice.targets.map(\.bot) == ["bot-ok"], "\(voice.emptyTitle)")
        #expect(voice.scope?.team == "car-team")
        #expect(voice.call == nil && voice.flow.current == nil)
        let account = try #require(startup.auth.user)
        let token = try #require(startup.auth.token)
        let home = startup.workspace(user: account, token: token)
        #expect(home.channelsLoaded && home.selectedTeam?.id == "car-team")
        voice.attach(startup.auth, store: home)
        #expect(voice.targets.map(\.name) == ["River"])
        voice.disconnect(id)
        #expect(voice.targets.isEmpty && voice.scope == nil)
        voice.connect(UUID())
        #expect(voice.targets.map(\.bot) == ["bot-ok"])
        #expect(voice.call == nil)

        // Start from the real preview workspace. Only the socket and audio
        // device are simulated. A changed scope must stop a connected session.
        let original = try #require(home.selectedTeam)
        let scope = try #require(voice.scope)
        let target = try #require(voice.targets.first)
        let history = CarVoiceHistory()
        for signOut in [false, true] {
            var flow = CarVoiceFlow()
            let attempt = flow.begin(scope: scope, target: target, choices: [target])
            try #require(attempt != nil)
            let session = try await LiveVoiceTests.connectedCarSession()
            defer { session.end() }
            let car = CarVoiceConnection(connectedCall: session, activeFlow: flow, history: history,
                                         startup: startup, store: home)
            car.reconcile()
            try #require(car.call === session && session.isActive)
            try #require(history.rows(scope, targets: [target]).count == 1)
            if signOut {
                startup.auth.signOut()
                try #require(startup.auth.token == nil)
            } else {
                home.select(team: Team(id: "another-team", name: "Second"))
            }
            car.reconcile()
            #expect(!session.isActive && car.call == nil && car.flow.current == nil)
            #expect(LiveVoiceSession.currentCall == nil)
            #expect(history.rows(scope, targets: [target]).isEmpty == signOut)
            if !signOut { home.select(team: original) }
        }
    }
    #endif
}
#endif
