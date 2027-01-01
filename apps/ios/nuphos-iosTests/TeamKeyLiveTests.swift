import CryptoKit
import Foundation
import Testing
@testable import nuphos_ios

private struct Stack: Decodable {
    let port, token, userId, teamId, chat, words, sealed: String

    /// The `team-key.json` that `scripts/e2e/android-team-key-stack.ts` writes.
    static let file = ProcessInfo.processInfo.environment["TEAM_KEY_STACK"]
}

/// The team key page's store, a team's chat and a turn against a real backend, with the Desktop app's vault code
/// as the team's other devices.
@MainActor struct TeamKeyLiveTests {
    @Test(.enabled(if: Stack.file != nil, "needs a running stack: set TEST_RUNNER_TEAM_KEY_STACK to its team-key.json"))
    func aRealBackendAndTheDesktopVaultCodeAgree() async throws {
        let stack = try JSONDecoder().decode(Stack.self, from: Data(contentsOf: URL(filePath: #require(Stack.file))))
        try #require(NuphosAPI.rememberOrigin("http://127.0.0.1:\(stack.port)", token: stack.token))
        // As the app does once its user accepts the notice; without it the backend refuses every read.
        let consent: [String: Any] = ["version": AccountAPI.aiConsentVersion, "accepted": true]
        let _: AccountAPI.Consent = try await AccountAPI.request("ai-consent", method: "PUT", token: stack.token, body: consent)
        let key = Curve25519.KeyAgreement.PrivateKey()
        let publicKey = key.publicKey.rawRepresentation
        var meta: VaultDeviceKey.Meta?
        let store = TeamKeyStore(token: stack.token, teamId: stack.teamId, userId: stack.userId) { _ in meta }

        // The first device of a person's Vault needs nobody's approval; then it can ask.
        await store.load()
        #expect(store.access == .needsVault)
        let device = try await VaultAPI.addDevice(token: stack.token, name: "iPhone (iOS)", publicKey: publicKey)
        meta = .init(deviceId: device.id, publicKey: publicKey)
        await store.load()
        #expect(store.access == .canRequest)
        try await store.request()
        await store.load()
        #expect(store.access == .waiting)
        print("LIVE this phone asks, with fingerprint \(VaultFormat.fingerprint(publicKey))")

        // The administrator's computer approves it, and what that computer sealed opens here.
        try await until("this phone holds the key", store) { store.access == .holds }
        let keys = try #require(store.status).open(teamId: stack.teamId, deviceId: device.id, with: key)
        let place = TeamEnvelope.Place(teamId: stack.teamId, kind: "message", recordId: "team-key-check", field: "text")
        let opened = try TeamEnvelope.open(stack.sealed, at: place) { keys[$0] ?? Data() }
        #expect(opened == stack.words)

        // Then a teammate's computer asks, and this phone approves it. The stack checks that it opens the key.
        try await until("the teammate's computer asks", store) { !store.requests.isEmpty }
        let laptop = try #require(store.requests.first)
        print("LIVE the teammate’s computer asks, with fingerprint \(laptop.fingerprint)")
        try await store.approve(laptop) { _ in key }
        await store.load()
        #expect(store.requests.isEmpty)
        #expect(store.holders.contains { $0.id == laptop.id })

        // The team then turns encryption on: its chat reads as words here, and the answer leaves sealed. The stack
        // checks that the administrator's computer opens it and that the database holds neither.
        let vault = TeamKeys.shared
        vault.lock()
        vault.encrypted = []
        vault.host = { teamId in
            guard let status = try? await TeamKeyAPI.status(token: stack.token, teamId: teamId) else { return .init(missing: .failed) }
            return await status.hold(teamId: teamId, deviceId: device.id) { key }
        }
        defer {
            vault.lock()
            vault.encrypted = []
            vault.host = nil
        }
        let chat = ChannelSession(token: stack.token, teamId: stack.teamId, channelId: stack.chat, title: "Launch")
        for _ in 0..<90 where chat.posts.isEmpty {
            try await Task.sleep(for: .seconds(1))
            await chat.refresh(force: true)
        }
        #expect(chat.posts.map(\.text) == ["The studio is booked for Friday."])
        print("LIVE this phone reads: \(chat.posts.first?.text ?? "nothing")")
        try await chat.post(ComposerSubmission(text: "Thanks, I will bring the drafts.", attachments: [])) {}
        await chat.refresh(force: true)
        #expect(chat.posts.map(\.text) == ["The studio is booked for Friday.", "Thanks, I will bring the drafts."])
        print("LIVE this phone answers: \(chat.posts.last?.text ?? "nothing")")

        // A turn too: it reaches the agent on this person's computer, whose streamed reply reads as words here.
        let task = ChatSession.fresh(token: stack.token, teamId: stack.teamId)
        task.send("Draft the launch note.")
        for _ in 0..<90 where task.messages.last?.text != "The launch note is ready." { try await Task.sleep(for: .seconds(1)) }
        #expect(task.messages.map(\.text) == ["Draft the launch note.", "The launch note is ready."], "\(task.error ?? "no error")")
        print("LIVE this phone’s turn is answered: \(task.messages.last?.text ?? "nothing")")
    }

    private func until(_ what: Comment, _ store: TeamKeyStore, _ done: () -> Bool) async throws {
        for _ in 0..<90 where !done() {
            try await Task.sleep(for: .seconds(1))
            await store.load()
        }
        try #require(done(), what)
    }
}
