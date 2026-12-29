import Foundation
import Testing
@testable import nuphos_ios

private func check(_ condition: Bool, _ message: String) {
    if !condition { Issue.record(Comment(rawValue: message)) }
}

/// The first Bot's manifest from the cloud tour (#7009): the import applies it under the name the
/// user picked, so the Bot's first turn, started at apply, introduces it by that name.
enum NubieOnboardingImportTests {
    @Test static func run() throws {
        let data = try NubieOnboardingImport.manifest(name: "Ada", locale: Locale(identifier: "en"), connectors: [])
        let root = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let bots = try #require(root["bots"] as? [[String: Any]])
        check(bots.count == 1, "The bundle holds one Bot, got \(bots.count)")
        let bot = try #require(bots.first)
        check(bot["name"] as? String == "Ada", "The Bot is imported under the picked name, got \(bot["name"] ?? "nil")")
        let instructions = try #require(bot["instructions"] as? String)
        check(!instructions.contains("Nubie the First"), "The instructions never name the template's Bot")
        check(instructions.hasPrefix("The user selected English during onboarding."), "The language note comes first")
        check(bot["greeting"] is String, "The greeting is added")
    }

    /// Reads only the bundled template, so it builds on commits before the import took a name.
    @Test static func templateNamesNoOne() throws {
        let url = try #require(Bundle.main.url(forResource: "NubieOnboarding", withExtension: "json"))
        let root = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let bot = try #require((root["bots"] as? [[String: Any]])?.first)
        let instructions = try #require(bot["instructions"] as? String)
        check(!instructions.contains("Nubie the First"), "The bundled template's instructions name its Bot \"Nubie the First\"")
    }

    /// The first Bot runs on the runtime the person just signed in (same id, provider and computer), not
    /// the Box's OpenCode or another signed-in runtime on the list.
    @Test static func firstBotUsesTheRuntimeJustSignedIn() {
        func runtime(_ provider: RuntimeInstance.Provider) -> RuntimeInstance {
            RuntimeInstance(
                id: "local_u_box_\(provider.rawValue)", provider: provider, label: provider.rawValue, status: .active,
                kind: "local", local: .init(ownerUserId: "u", deviceId: "box", deviceLabel: "Box", signedIn: true))
        }
        let signedIn = runtime(.codex)
        let other = runtime(.claudeCode)
        // A reload that lists another runtime first still resolves to the one that signed in.
        let continued = OnboardingAI.connectedAfterDone(signedIn, reloaded: [other, signedIn])
        let query = NubieOnboardingImport.query(teamId: "t1", runtime: continued)
        let values = Dictionary(uniqueKeysWithValues: query.map { ($0.name, $0.value ?? "") })
        check(continued.id == signedIn.id, "Continue keeps the runtime that signed in, got \(continued.id)")
        check(continued.local?.deviceId == "box", "It stays on the same computer")
        check(values["runtimeId"] == signedIn.id, "The Bot is created on the signed-in runtime id, got \(values["runtimeId"] ?? "nil")")
        check(values["agentRuntime"] == "codex", "The Bot's agent is the signed-in provider, got \(values["agentRuntime"] ?? "nil")")
        check(values["teamId"] == "t1", "The team is kept")
    }

    /// The backend for an import whose Bot is made. The team in the request decides how it answers the face.
    private final class Backend: URLProtocol, @unchecked Sendable {
        nonisolated(unsafe) static var faces: [String: String] = [:]
        static let lock = NSLock()

        /// The team in the query, or the one whose encryption is read before the Bot's title is sent.
        private static func team(_ request: URLRequest) -> String? {
            request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }?
                .queryItems?.first { $0.name == "teamId" }?.value ?? request.url?.lastPathComponent
        }
        override class func canInit(with request: URLRequest) -> Bool { team(request)?.hasPrefix("import-") == true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            guard let url = request.url, let team = Self.team(request) else { return }
            var status = 200
            var body = #"{"id":"batch-1","items":[{"key":"nuphos-guide","sessionId":"bot-1","state":"applied","privateChatId":"chat-1"}]}"#
            if url.path.hasSuffix("/avatar") {
                Self.lock.withLock { Self.faces[team] = sent() }
                if team == "import-offline" {
                    client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
                    return
                }
                body = "{}"
                if team == "import-refused" {
                    status = 400
                    body = #"{"error":{"message":"That avatar is not available"}}"#
                }
            }
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1",
                                                                   headerFields: ["Content-Type": "application/json"])!,
                                cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}

        /// The face in the body, which a URL protocol sees as a stream.
        private func sent() -> String? {
            guard let stream = request.httpBodyStream else { return nil }
            stream.open()
            defer { stream.close() }
            return (try? JSONSerialization.jsonObject(with: stream) as? [String: String])?["avatar"]
        }
    }

    /// The Bot is made before its face is set, so a face the backend refuses, or never hears about, still opens the chat.
    @Test(.serialized, arguments: ["import-accepted", "import-refused", "import-offline"])
    static func opensTheBotWhateverHappensToItsFace(team: String) async throws {
        URLProtocol.registerClass(Backend.self)
        defer { URLProtocol.unregisterClass(Backend.self) }
        let runtime = RuntimeInstance(id: "runtime-1", provider: .opencode, label: "OpenCode", status: .active, kind: "local", local: nil)
        let opened = try await NubieOnboardingImport.run(
            token: "test", teamId: team, runtime: runtime, title: "Ada", avatar: "30-christmas-napoleon",
            locale: Locale(identifier: "en"), connectors: []
        )
        #expect(Backend.lock.withLock { Backend.faces[team] } == "30-christmas-napoleon", "The picked face is sent")
        #expect(opened.sessionId == "chat-1")
        #expect(opened.onboardingBotId == "bot-1")
    }
}
