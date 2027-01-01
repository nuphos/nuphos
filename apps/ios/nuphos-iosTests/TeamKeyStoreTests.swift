import CryptoKit
import Foundation
import Testing
@testable import nuphos_ios

/// Where a device stands with a team's key, and that an approval gives every version to the device whose code was typed only.
/// The backend is a stand-in; the device's key is handed in, so no Keychain is needed.
enum TeamKeyStoreTests {
    private static let team = "team-key-store"

    private final class Backend: URLProtocol, @unchecked Sendable {
        nonisolated(unsafe) static var status: [String: Any] = [:]
        nonisolated(unsafe) static var devices: [[String: Any]] = []
        nonisolated(unsafe) static var approved: (path: String, body: Data)?

        override class func canInit(with request: URLRequest) -> Bool {
            request.url?.path.contains("/teams/team-key-store/") == true
                || request.value(forHTTPHeaderField: "Authorization") == "Bearer team-key-store"
        }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            guard let url = request.url else { return }
            var reply: [String: Any] = [:]
            if url.path.hasSuffix("/vault/team-key") { reply = Self.status }
            if url.path.hasSuffix("/vault/devices") { reply = ["devices": Self.devices] }
            if url.path.hasSuffix("/approve"), let stream = request.httpBodyStream {
                stream.open()
                var body = Data()
                var buffer = [UInt8](repeating: 0, count: 4096)
                while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { body.append(buffer, count: count) }
                Self.approved = (url.path, body)
            }
            let known = !url.path.hasSuffix("/members")
            client?.urlProtocol(self, didReceive: HTTPURLResponse(
                url: url, statusCode: known ? 200 : 404, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"]
            )!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: (try? JSONSerialization.data(withJSONObject: reply)) ?? Data())
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}
    }

    private static func recipient(_ id: String, _ key: Curve25519.KeyAgreement.PrivateKey, _ state: String) -> [String: Any] {
        ["id": "r-\(id)", "userId": "u", "deviceId": id, "name": id, "state": state,
         "publicKey": key.publicKey.rawRepresentation.base64EncodedString()]
    }

    @MainActor @Test static func run() async throws {
        URLProtocol.registerClass(Backend.self)
        defer { URLProtocol.unregisterClass(Backend.self) }
        let phone = Curve25519.KeyAgreement.PrivateKey()
        let laptop = Curve25519.KeyAgreement.PrivateKey()
        let keys = [1: Data(repeating: 1, count: 32), 2: Data(repeating: 2, count: 32)]
        let link = try TeamKeyProof.link(keys, teamId: team)
        let meta = VaultDeviceKey.Meta(deviceId: "phone", publicKey: phone.publicKey.rawRepresentation)
        var kept: String?
        let memory = TeamKeyMemory(read: { kept }, write: { kept = $0 })
        let store = TeamKeyStore(token: team, teamId: team, userId: "u", memory: memory, loadMeta: { _ in meta })

        func versions(_ held: [Int]) throws -> [[String: Any]] {
            try [1, 2].map { version in
                let wrapped = try TeamKey.wrap(keys[version]!, teamId: team, version: version, to: phone.publicKey.rawRepresentation)
                return ["version": version, "wraps": held.contains(version) ? [["recipientId": "r-phone", "wrapped": wrapped]] : []]
            }
        }
        func access(
            _ recipients: [[String: Any]], _ versions: [[String: Any]], vault: String = "enrolled", link: Any? = link
        ) async -> TeamKeyStore.Access {
            Backend.devices = [["id": "phone", "name": "phone", "publicKey": meta.publicKey.base64EncodedString(), "state": vault]]
            Backend.status = ["recipients": recipients, "versions": versions, "link": link ?? NSNull()]
            await store.load()
            #expect(store.loadError == nil)
            return store.access
        }

        #expect(await access([], []) == .noTeamKey)
        #expect(await access([], try versions([]), vault: "pending") == .needsVault)
        #expect(await access([], try versions([])) == .canRequest)
        #expect(await access([recipient("phone", phone, "pending")], try versions([])) == .waiting)
        #expect(store.requests.isEmpty)
        let code = try #require(store.code)
        // Whatever key the list has for this device, it shows the fingerprint and the code of the one it holds.
        #expect(await access([recipient("phone", laptop, "pending")], try versions([])) == .waiting)
        #expect(store.fingerprint(of: try #require(store.mine)) == VaultFormat.fingerprint(phone.publicKey.rawRepresentation))
        #expect(store.code == code)
        #expect(await access([recipient("phone", phone, "approved")], try versions([1, 2]), link: nil) == .needsVersion)
        #expect(await access([recipient("phone", phone, "approved")], try versions([1])) == .incomplete)

        // Approved with its code, it opens and checks its copies once and holds the key from then on.
        let secret = try #require(TeamKey.codeBytes(code).flatMap { TeamKey.secret(in: $0, for: meta.publicKey) })
        func answered(_ secret: Data) throws -> [String: Any] {
            let proof = try TeamKeyProof.confirm(keys, teamId: team, publicKey: meta.publicKey, secret: secret)
            return recipient("phone", phone, "approved").merging(["confirm": ["version": 2, "proof": proof]]) { $1 }
        }
        #expect(await access([try answered(secret)], try versions([1, 2])) == .unchecked)
        #expect(store.code == nil)
        try await store.check { _ in phone }
        await store.load()
        #expect(store.access == .holds)

        // An answer to another code leaves it without the key, and asking again shows a new code.
        kept = nil
        #expect(await access([recipient("phone", phone, "pending")], try versions([])) == .waiting)
        let newCode = try #require(store.code)
        #expect(newCode != code)
        #expect(await access([try answered(secret)], try versions([1, 2])) == .unchecked)
        await #expect(throws: VaultStore.Failure.self) { try await store.check { _ in phone } }
        await store.load()
        #expect(store.access == .incomplete)
        #expect(await access([recipient("phone", phone, "pending")], try versions([])) == .waiting)
        #expect(store.code != newCode)
        try memory.accept(keys, teamId: team, publicKey: meta.publicKey, link: link, confirm: .init(
            version: 2, proof: TeamKeyProof.confirm(keys, teamId: team, publicKey: meta.publicKey, secret: memory.secret(team))
        ))

        // A version after the one it took has to be checked. One it does not take leaves it without the key, until it
        // takes one or asks anew.
        let approved = [recipient("phone", phone, "approved")]
        let taken = kept
        let first = try TeamKeyMemory.Team(accepted: TeamKeyProof.accepted([1: keys[1]!]))
        kept = String(decoding: try JSONEncoder().encode([team: first]), as: UTF8.self)
        #expect(await access(approved, try versions([1, 2])) == .unchecked)
        #expect(await access(approved, try versions([1, 2]), link: "another") == .unchecked)
        await #expect(throws: VaultStore.Failure.self) { try await store.check { _ in phone } }
        #expect(await access(approved, try versions([1, 2])) == .incomplete)
        #expect(await access([recipient("phone", phone, "pending")], try versions([])) == .waiting)
        #expect(await access(approved, try versions([1, 2])) == .unchecked)
        try await store.check { _ in phone }
        #expect(await access(approved, try versions([1, 2])) == .holds)
        kept = taken
        var broken = try versions([1, 2])
        broken[1]["wraps"] = [["recipientId": "r-phone", "wrapped": "AAAA"]]
        #expect(await access(approved, broken) == .holds)
        await #expect(throws: VaultStore.Failure.self) { try await store.check { _ in phone } }
        #expect(await access(approved, broken) == .incomplete)
        try memory.accept(keys, teamId: team, publicKey: meta.publicKey, link: link, confirm: nil)
        #expect(try memory.team(team).refused == nil)

        let asked = [recipient("phone", phone, "approved"), recipient("laptop", laptop, "pending"), recipient("recovery", laptop, "approved")]
        #expect(await access(asked, try versions([1, 2])) == .holds)
        #expect(store.holders.map(\.deviceId) == ["phone"])

        let waiting = try #require(store.requests.first)
        let shown = Data([1, 2, 3, 4, 5])
        let typed = TeamKey.code(publicKey: laptop.publicKey.rawRepresentation, secret: shown)
        try await store.approve(waiting, code: typed.lowercased()) { _ in phone }
        struct Sent: Decodable {
            struct Wrap: Decodable { let version: Int; let wrapped: String }
            struct Proofs: Decodable { let holder, confirm: String }
            let wraps: [Wrap]; let proofs: Proofs
        }
        let sent = try #require(Backend.approved)
        #expect(sent.path.hasSuffix("/recipients/r-laptop/approve"))
        let body = try JSONDecoder().decode(Sent.self, from: sent.body)
        let opened = try body.wraps.map {
            ($0.version, try TeamKey.unwrap($0.wrapped, teamId: team, version: $0.version, with: laptop))
        }
        #expect(Dictionary(uniqueKeysWithValues: opened) == keys)
        #expect(try body.proofs.holder == TeamKeyProof.holder(keys, teamId: team, publicKey: laptop.publicKey.rawRepresentation))
        #expect(try body.proofs.confirm
            == TeamKeyProof.confirm(keys, teamId: team, publicKey: laptop.publicKey.rawRepresentation, secret: shown))

        // Another device's code, no code at all and a request that is no longer waiting give nothing, and none of
        // them asks the person to unlock.
        struct Asked: Error {}
        for swapped in [recipient("laptop", Curve25519.KeyAgreement.PrivateKey(), "pending"), recipient("laptop", laptop, "approved")] {
            Backend.approved = nil
            Backend.status = ["recipients": [asked[0], swapped], "versions": try versions([1, 2]), "link": link]
            await #expect(throws: VaultStore.Failure.self) { try await store.approve(waiting, code: typed) { _ in throw Asked() } }
            #expect(Backend.approved == nil)
        }
        Backend.status = ["recipients": asked, "versions": try versions([1, 2]), "link": link]
        await #expect(throws: VaultStore.Failure.self) { try await store.approve(waiting, code: "2PRD") { _ in throw Asked() } }
        #expect(Backend.approved == nil)

        // A backend that says nothing about what ties the versions together is too old for this app.
        Backend.status = ["recipients": asked, "versions": try versions([1, 2])]
        await store.load()
        #expect(store.loadError == String(localized: "Update the Nuphos server to use the team key on this device."))
        print("Team key store passed")
    }
}
