import CryptoKit
import XCTest

/// Account → team → Team key, from a phone that is not in the Vault yet to one that approves another device.
/// The backend is a fixture this test rewrites; the device's key is the one the app makes and keeps.
final class TeamKeyUITests: XCTestCase {
    private let app = XCUIApplication()
    private let folder = URL.temporaryDirectory.appending(path: "team-key-\(UUID())")
    private let teamId = "64b5f1c2e4b0a1d2c3e4f5a6"
    private var route: String { "/teams/\(teamId)" }
    private let teamKey = Data(repeating: 1, count: 32)
    private let me = "507f1f77bcf86cd799439011"
    private var responses: [String: Any] = [:]
    private var fixture: URL { folder.appending(path: "responses.json") }
    private var requests: URL { folder.appending(path: "requests.jsonl") }

    override func setUpWithError() throws {
        continueAfterFailure = false
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let base = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: base)) as? [String: Any])
        reply("GET \(route)/members", ["members": [
            ["id": me, "name": "Mina Park", "email": "mina@example.com", "username": "mina", "role": "ADMINISTRATOR"],
            ["id": "kenji", "name": "Kenji Sato", "email": "kenji@example.com", "username": "kenji", "role": "DEVELOPER"],
        ]])
        reply("GET /vault/items", ["items": []])
        reply("GET /vault/devices", ["devices": []])
        reply("POST \(route)/vault/team-key/recipients", ["ok": true])
        reply("POST \(route)/vault/team-key/recipients/r-kenji/approve", ["ok": true])
        reply("POST /vault/devices", ["device": device("")])
    }

    override func tearDownWithError() throws {
        try FileManager.default.removeItem(at: folder)
    }

    func testLight() throws { try walk("light") }
    func testDark() throws { try walk("dark") }

    private func walk(_ style: String) throws {
        try state(recipients: [], versions: [])
        app.launchArguments = ["-preview-home", "-preview-saved-account", "-preview-no-push", "-page", "chats",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
                               "-appTheme", style]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path, "NUPHOS_PREVIEW_REQUESTS": requests.path]
        app.launch()
        tap(app.buttons["Account"].firstMatch)
        tap(app.buttons["team-current"].firstMatch)
        XCTAssertTrue(app.buttons["team-key-link"].waitForExistence(timeout: 5))
        snap("0-team-page", style)
        tap(app.buttons["team-key-link"])

        // No key yet: this app offers no way to make one, and never says encryption is on.
        see("This team has no team key yet.")
        see("Setting up the team key does not turn on end-to-end encryption.")
        XCTAssertFalse(app.buttons["Request access"].exists)
        snap("1-no-key", style)

        // Asking for the key needs a device that is in the person's Vault.
        let laptop = recipient("laptop", "Mina’s ThinkPad", me, Curve25519.KeyAgreement.PrivateKey(), "approved", computer: true)
        try state(recipients: [laptop], versions: [version(["laptop"])])
        see("This device doesn’t have the team key.")
        snap("2-needs-vault", style)
        tap(app.buttons["Open Vault"])
        let add = app.buttons["Add this iPhone to your Vault"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        reply("GET /vault/devices", ["devices": [device("")]])
        try save()
        add.tap()
        XCTAssertTrue(add.waitForNonExistence(timeout: 10), "This device was not added: \(app.debugDescription)")
        app.navigationBars.buttons.firstMatch.tap()

        // It asks, and shows a code for the key it made, whatever key the list has for it.
        XCTAssertTrue(app.buttons["Request access"].waitForExistence(timeout: 15))
        snap("3-can-request", style)
        let key = try addedKey()
        let listed = Curve25519.KeyAgreement.PrivateKey().publicKey.rawRepresentation
        try state(recipients: [laptop, recipient("this", "iPhone (iOS)", me, listed, "pending")], versions: [version(["laptop"])])
        app.buttons["Request access"].tap()
        see("This device is waiting for the team key.")
        XCTAssertEqual(try sent("POST \(route)/vault/team-key/recipients")?["deviceId"] as? String, "this")
        let shown = app.staticTexts["team-key-code"].label
        let secret = Data(try bytes(ofCode: shown).suffix(5))
        XCTAssertEqual(shown, code(key, secret))
        snap("4-waiting", style)

        // Approved with that code, it checks the key before it says that it holds it.
        var this = recipient("this", "iPhone (iOS)", me, listed, "approved")
        this["confirm"] = ["version": 1, "proof": proof("confirm", key + secret)]
        let wrapped = try wrap(teamKey, to: key)
        let kenji = Curve25519.KeyAgreement.PrivateKey()
        let asks = recipient("kenji", "Kenji’s MacBook Air", "kenji", kenji, "pending", computer: true)
        try state(recipients: [laptop, this, asks], versions: [version(["this"], wrapped: wrapped)])
        see("This device was approved.")
        let approve = app.buttons["team-key-approve-r-kenji"]
        XCTAssertFalse(approve.exists, "Approve is offered before the team key was checked")
        snap("5-unchecked", style)
        app.buttons["Check the team key"].tap()
        see("This device holds the team key.")
        see(fingerprint(key))

        // Holding it, an administrator can approve another device with the code that device shows.
        XCTAssertTrue(approve.waitForExistence(timeout: 5))
        snap("6-request", style)
        approve.tap()
        let confirm = app.buttons["team-key-approve-confirm"], field = app.textFields["team-key-approval-code"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        XCTAssertFalse(confirm.isEnabled, "Approve is on without a code")
        snap("7-approve", style)
        field.tap()
        field.typeText(shown)
        confirm.tap()
        see("That is the code of another device. Nothing was approved.")
        XCTAssertNil(try sent("POST \(route)/vault/team-key/recipients/r-kenji/approve"))
        snap("8-other-code", style)
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: shown.count))
        let kenjiKey = kenji.publicKey.rawRepresentation, kenjiSecret = Data([1, 2, 3, 4, 5])
        field.typeText(code(kenjiKey, kenjiSecret))
        XCTAssertFalse(app.staticTexts["That is the code of another device. Nothing was approved."].exists, "The old reason stays under a new code")
        snap("8-whole-code", style)
        confirm.tap()
        XCTAssertTrue(confirm.waitForNonExistence(timeout: 15))
        let given = try XCTUnwrap(sent("POST \(route)/vault/team-key/recipients/r-kenji/approve"))
        XCTAssertEqual(given["proofs"] as? [String: String],
                       ["holder": proof("holder", kenjiKey), "confirm": proof("confirm", kenjiKey + kenjiSecret)])
        let copies = try XCTUnwrap(given["wraps"] as? [[String: Any]])
        XCTAssertEqual(copies.map { $0["version"] as? Int }, [1])
        XCTAssertEqual(try open(XCTUnwrap(copies[0]["wrapped"] as? String), with: kenji), teamKey)

        let holders = [laptop, this]
        try state(recipients: holders, versions: [version(["this"], wrapped: wrapped)], rotate: true)
        see("The team key needs a new version.")
        see("This device holds the team key.")
        snap("9-rotate", style)

        try state(recipients: holders, versions: [version(["this"], wrapped: wrapped), version(["laptop"], number: 2)])
        see("This device was approved but can’t open the team key. Remove it, then request access again.")
        snap("10-incomplete", style)

        // A key without the values that devices check waits for its next version.
        try state(recipients: holders, versions: [version(["this"], wrapped: wrapped)], linked: false)
        see("The team key needs a new version.")
        XCTAssertFalse(app.staticTexts["This device holds the team key."].exists)
        snap("11-needs-version", style)

        responses["GET \(route)/vault/team-key"] = ["status": 503, "body": ["error": ["message": "Try again in a moment."]]]
        try save()
        XCTAssertTrue(app.buttons["Retry"].waitForExistence(timeout: 15))
        snap("12-load-failed", style)
    }

    // MARK: - The stand-in backend

    private func reply(_ request: String, _ body: [String: Any]) { responses[request] = ["status": 200, "body": body] }

    private func save() throws { try JSONSerialization.data(withJSONObject: responses).write(to: fixture, options: .atomic) }

    private func state(recipients: [[String: Any]], versions: [[String: Any]], rotate: Bool = false, linked: Bool = true) throws {
        let link: Any = linked && !versions.isEmpty ? proof("link", Data()) : NSNull()
        reply("GET \(route)/vault/team-key",
              ["recipients": recipients, "versions": versions, "rotationRequired": rotate, "link": link])
        try save()
    }

    private func device(_ publicKey: String) -> [String: Any] {
        ["id": "this", "name": "iPhone (iOS)", "publicKey": publicKey, "state": "enrolled", "computer": false]
    }

    private func version(_ held: [String], number: Int = 1, wrapped: String = "c2VhbGVk") -> [String: Any] {
        ["version": number, "wraps": held.map { ["recipientId": "r-\($0)", "wrapped": wrapped] }]
    }

    private func recipient(
        _ id: String, _ name: String, _ user: String, _ key: Curve25519.KeyAgreement.PrivateKey, _ state: String, computer: Bool = false
    ) -> [String: Any] {
        recipient(id, name, user, key.publicKey.rawRepresentation, state, computer: computer)
    }

    private func recipient(_ id: String, _ name: String, _ user: String, _ key: Data, _ state: String, computer: Bool = false) -> [String: Any] {
        ["id": "r-\(id)", "userId": user, "deviceId": id, "name": name, "publicKey": key.base64EncodedString(), "state": state, "computer": computer]
    }

    /// The last body the app sent to `request`.
    private func sent(_ request: String) throws -> [String: Any]? {
        try String(contentsOf: requests, encoding: .utf8).split(separator: "\n")
            .compactMap { try JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
            .last { $0["request"] as? String == request }?["body"] as? [String: Any]
    }

    private func addedKey() throws -> Data {
        try XCTUnwrap(Data(base64Encoded: XCTUnwrap(sent("POST /vault/devices")?["publicKey"] as? String)))
    }

    // MARK: - What the team's other devices work out: made here, not taken from the app

    private static let alphabet = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ")
    private let suite = HPKE.Ciphersuite(kem: .Curve25519_HKDF_SHA256, kdf: .HKDF_SHA256, aead: .AES_GCM_256)
    private let info = Data("nuphos-vault/v1 item-key".utf8)
    private var bound: Data { Data("nuphos-team-key/v1|\(teamId)|1".utf8) }

    /// A value under version 1 of the team key.
    private func proof(_ label: String, _ data: Data) -> String {
        let key = HKDF<SHA256>.deriveKey(
            inputKeyMaterial: SymmetricKey(data: teamKey), salt: Data(teamId.utf8),
            info: Data("nuphos-team-key/v1 \(label)".utf8), outputByteCount: 32
        )
        return Data(HMAC<SHA256>.authenticationCode(for: Data([0, 0, 0, 1]) + data, using: key)).base64EncodedString()
    }

    private func wrap(_ key: Data, to publicKey: Data) throws -> String {
        var sender = try HPKE.Sender(
            recipientKey: Curve25519.KeyAgreement.PublicKey(rawRepresentation: publicKey), ciphersuite: suite, info: info
        )
        let sealed = try sender.seal(key, authenticating: bound)
        return (sender.encapsulatedKey + sealed).base64EncodedString()
    }

    private func open(_ wrapped: String, with key: Curve25519.KeyAgreement.PrivateKey) throws -> Data {
        let bytes = try XCTUnwrap(Data(base64Encoded: wrapped))
        var recipient = try HPKE.Recipient(privateKey: key, ciphersuite: suite, info: info, encapsulatedKey: bytes.prefix(32))
        return try recipient.open(bytes.dropFirst(32), authenticating: bound)
    }

    private func code(_ publicKey: Data, _ secret: Data) -> String {
        let bits = (Data(SHA256.hash(data: publicKey).prefix(10)) + secret)
            .map { String(String(Int($0) + 256, radix: 2).dropFirst()) }.joined()
        return groups(stride(from: 0, to: 120, by: 5).map {
            Self.alphabet[Int(bits.dropFirst($0).prefix(5), radix: 2) ?? 0]
        })
    }

    private func bytes(ofCode code: String) throws -> Data {
        let bits = try code.filter { $0 != "-" }
            .map { String(try XCTUnwrap(Self.alphabet.firstIndex(of: $0)) + 32, radix: 2).dropFirst() }.joined()
        XCTAssertEqual(bits.count, 120, "Not a code: \(code)")
        return Data(stride(from: 0, to: bits.count, by: 8).compactMap { UInt8(bits.dropFirst($0).prefix(8), radix: 2) })
    }

    private func fingerprint(_ publicKey: Data) -> String {
        groups(Array(SHA256.hash(data: publicKey).prefix(10).map { String(format: "%02X", $0) }.joined()))
    }

    private func groups(_ letters: [Character]) -> String {
        stride(from: 0, to: letters.count, by: 4).map { String(letters[$0..<$0 + 4]) }.joined(separator: "-")
    }

    // MARK: - The screen

    private func see(_ text: String) {
        XCTAssertTrue(app.staticTexts[text].firstMatch.waitForExistence(timeout: 20), "Not on screen: \(text)")
    }

    private func tap(_ element: XCUIElement) {
        XCTAssertTrue(element.waitForExistence(timeout: 15), "\(element) is missing")
        element.tap()
    }

    private func snap(_ name: String, _ style: String) {
        let capture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        capture.name = "team-key-ios-\(name)-\(style)"
        capture.lifetime = .keepAlways
        add(capture)
    }
}
