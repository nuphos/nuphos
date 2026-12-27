import CryptoKit
import Foundation
import Testing
@testable import nuphos_ios

private struct Stack: Decodable {
    let port, token, userId, teamId, words, sealed: String

    /// The `team-key.json` that `scripts/e2e/android-team-key-stack.ts` writes.
    static let file = ProcessInfo.processInfo.environment["TEAM_KEY_STACK"]
}

/// The team key page's store against a real backend, with the Desktop app's vault code as the team's other devices.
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
    }

    private func until(_ what: Comment, _ store: TeamKeyStore, _ done: () -> Bool) async throws {
        for _ in 0..<90 where !done() {
            try await Task.sleep(for: .seconds(1))
            await store.load()
        }
        try #require(done(), what)
    }
}
