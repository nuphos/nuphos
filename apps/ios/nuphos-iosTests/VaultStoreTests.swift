import CryptoKit
import Foundation
import Testing
@testable import nuphos_ios

/// A new item is shared with the devices that are not computers, an edit with who already had it, and what the phone
/// sends opens with the key it kept. The backend is a stand-in; the phone's key is handed in, so no Keychain is needed.
enum VaultStoreTests {
    private final class Backend: URLProtocol, @unchecked Sendable {
        nonisolated(unsafe) static var devices = ""
        nonisolated(unsafe) static var items = #"{"items":[]}"#
        nonisolated(unsafe) static var put: [String: Any]?
        override class func canInit(with request: URLRequest) -> Bool { request.url?.path.contains("/vault/") == true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            guard let url = request.url else { return }
            var body = "{}"
            if url.path.hasSuffix("/vault/devices") { body = Self.devices }
            if url.path.hasSuffix("/vault/items") { body = Self.items }
            if request.httpMethod == "PUT", let stream = request.httpBodyStream {
                stream.open()
                var data = Data()
                var buffer = [UInt8](repeating: 0, count: 4096)
                while stream.hasBytesAvailable {
                    let count = stream.read(&buffer, maxLength: buffer.count)
                    if count <= 0 { break }
                    data.append(buffer, count: count)
                }
                Self.put = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            }
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                                                   headerFields: ["Content-Type": "application/json"])!,
                                cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}
    }

    @Test @MainActor static func run() async throws {
        URLProtocol.registerClass(Backend.self)
        defer { URLProtocol.unregisterClass(Backend.self) }
        let userId = "vault-store-test"
        let phone = Curve25519.KeyAgreement.PrivateKey()
        let other = Curve25519.KeyAgreement.PrivateKey()
        func device(_ id: String, _ key: Curve25519.KeyAgreement.PrivateKey, _ state: String, computer: Bool? = false) -> String {
            let flag = computer.map { #","computer":\#($0)"# } ?? ""
            return #"{"id":"\#(id)","name":"\#(id)","publicKey":"\#(key.publicKey.rawRepresentation.base64EncodedString())","state":"\#(state)"\#(flag)}"#
        }
        Backend.devices = #"{"devices":[\#(device("phone", phone, "enrolled")),\#(device("mac", other, "enrolled")),\#(device("box", other, "enrolled", computer: true)),\#(device("new", other, "pending"))]}"#
        // A CI simulator's test host has no Keychain entitlement, so the phone's key is handed in.
        let meta = VaultDeviceKey.Meta(deviceId: "phone", publicKey: phone.publicKey.rawRepresentation)
        let store = VaultStore(token: "test", userId: userId, loadMeta: { _ in meta })
        await store.load()

        func sentTo() -> [String] { ((Backend.put?["keys"] as? [[String: String]]) ?? []).compactMap { $0["deviceId"] }.sorted() }

        try await store.save("github-token", value: "ghp_example", sharedWith: nil, seen: nil)
        #expect(sentTo() == ["mac", "phone"])
        #expect(Backend.put?["updatedAt"] is NSNull)
        let mine = try #require((Backend.put?["keys"] as? [[String: String]])?.first?["wrapped"])
        let itemKey = try VaultFormat.unwrap(mine, name: "github-token", with: phone)
        let sealed = try #require(Backend.put?["ciphertext"] as? String)
        #expect(String(decoding: try VaultFormat.open(sealed, name: "github-token", with: itemKey), as: UTF8.self) == "ghp_example")

        // An edit keeps its sharing: never the pending device, nor one the item was not shared with.
        try await store.save("github-token", value: "ghp_new", sharedWith: ["phone", "mac", "new"], seen: "2026-12-09T00:00:00.000Z")
        #expect(sentTo() == ["mac", "phone"])
        #expect(Backend.put?["updatedAt"] as? String == "2026-12-09T00:00:00.000Z")
        try await store.save("github-token", value: "ghp_new", sharedWith: ["mac"], seen: "x")
        #expect(sentTo() == ["mac"])

        // A backend that does not say which devices are computers: a new item is refused, an edit is not.
        Backend.devices = #"{"devices":[\#(device("phone", phone, "enrolled", computer: nil)),\#(device("box", other, "enrolled", computer: nil))]}"#
        Backend.put = nil
        await #expect(throws: VaultStore.Failure.self) { try await store.save("new-item", value: "x", sharedWith: nil, seen: nil) }
        #expect(Backend.put == nil)
        try await store.save("github-token", value: "x", sharedWith: ["phone"], seen: "x")
        #expect(sentTo() == ["phone"])

        // Only an item the list says is not shared with this phone is turned down before it is asked for.
        Backend.items = #"{"items":[{"name":"mine","updatedAt":"x","deviceIds":["box","phone"]},{"name":"theirs","updatedAt":"x","deviceIds":["box"]}]}"#
        await store.load()
        #expect(store.refusal("mine") == nil)
        #expect(store.refusal("theirs") == String(localized: "This item is not shared with this device."))
        #expect(store.refusal("not-listed") == nil)

        #expect(throws: VaultStore.Failure.self) { try store.checked("-bad") }
        print("Vault store passed")
    }
}
