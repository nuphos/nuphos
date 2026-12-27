import CryptoKit
import XCTest

/// Account → team → Team key, from a phone that is not in the Vault yet to one that approves another device.
/// The backend is a fixture this test rewrites; the device's key is the one the app makes and keeps.
final class TeamKeyUITests: XCTestCase {
    private let app = XCUIApplication()
    private let folder = URL.temporaryDirectory.appending(path: "team-key-\(UUID())")
    private let route = "/teams/64b5f1c2e4b0a1d2c3e4f5a6"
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
        reply("POST /vault/devices", ["device": device("")])
    }

    override func tearDownWithError() throws {
        XCUIDevice.shared.appearance = .light
        try FileManager.default.removeItem(at: folder)
    }

    func testLight() throws { try walk("light") }
    func testDark() throws { try walk("dark") }

    private func walk(_ style: String) throws {
        try state(recipients: [], versions: [])
        app.launchArguments = ["-preview-home", "-preview-saved-account", "-preview-no-push", "-page", "chats",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
                               "-AppleInterfaceStyle", style == "dark" ? "Dark" : "Light"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path, "NUPHOS_PREVIEW_REQUESTS": requests.path]
        XCUIDevice.shared.appearance = style == "dark" ? .dark : .light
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

        // It asks, and shows the fingerprint of the key it made.
        XCTAssertTrue(app.buttons["Request access"].waitForExistence(timeout: 15))
        snap("3-can-request", style)
        let key = try addedKey()
        try state(recipients: [laptop, recipient("this", "iPhone (iOS)", me, key, "pending")], versions: [version(["laptop"])])
        app.buttons["Request access"].tap()
        see("This device is waiting for the team key.")
        see(fingerprint(key))
        XCTAssertEqual(try sent("POST \(route)/vault/team-key/recipients")?["deviceId"] as? String, "this")
        snap("4-waiting", style)

        // Holding it, an administrator can approve another device once its fingerprint was compared.
        let kenji = Curve25519.KeyAgreement.PrivateKey()
        let holders = [laptop, recipient("this", "iPhone (iOS)", me, key, "approved")]
        try state(recipients: holders + [recipient("kenji", "Kenji’s MacBook Air", "kenji", kenji, "pending", computer: true)],
                  versions: [version(["laptop", "this"])])
        see("This device holds the team key.")
        let approve = app.buttons["team-key-approve-r-kenji"]
        XCTAssertTrue(approve.waitForExistence(timeout: 5))
        snap("5-request", style)
        approve.tap()
        let confirm = app.buttons["team-key-approve-confirm"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["team-key-approval-fingerprint"].label, fingerprint(kenji.publicKey.rawRepresentation))
        XCTAssertFalse(confirm.isEnabled, "Approve is on before the fingerprints were compared")
        snap("6-approve", style)
        let compared = app.switches["team-key-compared"].switches.firstMatch
        (compared.exists ? compared : app.switches["team-key-compared"]).tap()
        XCTAssertTrue(confirm.isEnabled)
        snap("7-approve-compared", style)
        app.buttons["Cancel"].tap()

        try state(recipients: holders, versions: [version(["laptop", "this"])], rotate: true)
        see("The team key needs a new version.")
        snap("8-rotate", style)

        try state(recipients: holders, versions: [version(["laptop", "this"]), version(["laptop"], number: 2)])
        see("This device was approved but can’t open the team key. Remove it, then request access again.")
        snap("9-incomplete", style)

        responses["GET \(route)/vault/team-key"] = ["status": 503, "body": ["error": ["message": "Try again in a moment."]]]
        try save()
        XCTAssertTrue(app.buttons["Retry"].waitForExistence(timeout: 15))
        snap("10-load-failed", style)
    }

    // MARK: - The stand-in backend

    private func reply(_ request: String, _ body: [String: Any]) { responses[request] = ["status": 200, "body": body] }

    private func save() throws { try JSONSerialization.data(withJSONObject: responses).write(to: fixture, options: .atomic) }

    private func state(recipients: [[String: Any]], versions: [[String: Any]], rotate: Bool = false) throws {
        reply("GET \(route)/vault/team-key", ["recipients": recipients, "versions": versions, "rotationRequired": rotate])
        try save()
    }

    private func device(_ publicKey: String) -> [String: Any] {
        ["id": "this", "name": "iPhone (iOS)", "publicKey": publicKey, "state": "enrolled", "computer": false]
    }

    private func version(_ held: [String], number: Int = 1) -> [String: Any] {
        ["version": number, "wraps": held.map { ["recipientId": "r-\($0)", "wrapped": "c2VhbGVk"] }]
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

    /// What a computer shows for a key: worked out here, not taken from the app.
    private func fingerprint(_ publicKey: Data) -> String {
        let hex = Array(SHA256.hash(data: publicKey).prefix(10).map { String(format: "%02X", $0) }.joined())
        return stride(from: 0, to: 20, by: 4).map { String(hex[$0..<$0 + 4]) }.joined(separator: "-")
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
