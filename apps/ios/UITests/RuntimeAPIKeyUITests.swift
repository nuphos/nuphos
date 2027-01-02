import XCTest

/// Claude Code and Codex sign in with an API key from the phone: the key is hidden wherever it is
/// typed or pasted, sent as the attempt's answer, and a key the vendor turns down asks for another.
/// A computer's runtime is renamed from the same page. Offline fixture.
final class RuntimeAPIKeyUITests: XCTestCase {
    private let teamId = "64b5f1c2e4b0a1d2c3e4f5a6"
    private let claudeId = "local_507f1f77bcf86cd799439011_mac-studio_claude-code_inst-1"
    private let codexId = "local_507f1f77bcf86cd799439011_mac-studio_codex_inst-2"
    private let fakeClaudeKey = "sk-ant-example-000000000000000000000000"
    private let fakeOpenAIKey = "sk-example-000000000000000000000000"
    private var live: URL!
    private var requests: URL!
    private var responses: [String: Any] = [:]

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/runtimes-desktop-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "runtime-api-key-\(UUID().uuidString).json")
        requests = live.appendingPathExtension("requests")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        responses["GET /agent/devices"] = ["status": 200, "body": ["devices": [
            ["deviceId": "mac-studio", "label": "Studio Mac", "access": "owner", "online": true,
             "metricsStatus": "offline", "metrics": NSNull()],
        ]]]
        setRuntimes(codexName: "Codex")
        for id in [claudeId, codexId] {
            responses["GET /teams/\(teamId)/agent-runtimes/\(id)/status"] = ["status": 409, "body": ["error": [
                "code": "runtime_login_required", "message": "Sign in first."]]]
        }
        setLogin(claudeId, ["attemptId": "attempt-1", "state": "awaiting_authorization",
                            "authorizationUrl": "https://claude.ai/oauth/authorize?code=true"])
        setLogin(codexId, ["attemptId": "attempt-1", "state": "awaiting_authorization",
                           "verificationUri": "https://auth.openai.com/codex/device", "userCode": "WXYZ-1234"])
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
        try? FileManager.default.removeItem(at: requests)
    }

    func testAnAPIKeySignsInClaudeCode() throws {
        let app = try open("Claude Code")
        app.buttons["Use an API key instead"].tap()
        let key = app.secureTextFields["Anthropic API key"]
        XCTAssertTrue(key.waitForExistence(timeout: 10), "The key field does not hide what is typed")
        XCTAssertFalse(app.textFields["Authorization code"].exists)
        attach(app, "claude-api-key")
        let sent: [String: Any] = ["attemptId": "attempt-1", "state": "awaiting_authorization", "codeSubmitted": true,
                                   "authorizationUrl": "https://claude.ai/oauth/authorize?code=true"]
        responses["POST /teams/\(teamId)/agent-runtimes/\(claudeId)/login/code"] = ["status": 200, "body": sent]
        try write()
        key.tap()
        key.typeText(fakeClaudeKey)
        app.navigationBars.buttons["Sign In"].tap()
        try waitUntilSent("/login/code")
        setLogin(claudeId, ["attemptId": "attempt-1", "state": "connected"])
        try write()
        XCTAssertTrue(app.staticTexts["Connected"].waitForExistence(timeout: 20), "The key did not sign it in")
        XCTAssertEqual(try body(of: "/login/code")["code"] as? String, fakeClaudeKey)
    }

    /// The code field shows what it holds, so a key that lands there moves to the hidden one.
    func testAKeyTypedAsTheCodeIsHidden() throws {
        let app = try open("Claude Code")
        let code = app.textFields["Authorization code"]
        code.tap()
        code.typeText("sk-")
        let key = app.secureTextFields["Anthropic API key"]
        XCTAssertTrue(key.waitForExistence(timeout: 10), "A key stays readable in the code field")
        app.buttons["Use your Claude account instead"].tap()
        XCTAssertTrue(code.waitForExistence(timeout: 10))
        XCTAssertFalse((code.value as? String ?? "").contains("sk-"), "The key shows once the account is back")
    }

    func testAKeyOpenAITurnsDownAsksForAnother() throws {
        let app = try open("Codex")
        XCTAssertTrue(app.staticTexts["WXYZ-1234"].exists)
        app.buttons["Use an API key instead"].tap()
        let sent: [String: Any] = ["attemptId": "attempt-1", "state": "awaiting_authorization", "codeSubmitted": true]
        responses["POST /teams/\(teamId)/agent-runtimes/\(codexId)/login/code"] = ["status": 200, "body": sent]
        let again: [String: Any] = ["attemptId": "attempt-2", "state": "awaiting_authorization",
                                    "verificationUri": "https://auth.openai.com/codex/device", "userCode": "WXYZ-5678"]
        responses["POST /teams/\(teamId)/agent-runtimes/\(codexId)/login"] = ["status": 202, "body": again]
        try write()
        let key = app.secureTextFields["OpenAI API key"]
        XCTAssertTrue(key.waitForExistence(timeout: 10))
        key.tap()
        key.typeText(fakeOpenAIKey)
        app.navigationBars.buttons["Sign In"].tap()
        try waitUntilSent("/login/code")
        setLogin(codexId, ["attemptId": "attempt-1", "state": "failed", "error": "Incorrect API key provided."])
        try write()
        let rejected = app.staticTexts["OpenAI didn't accept this key. It may be revoked."]
        XCTAssertTrue(rejected.waitForExistence(timeout: 20), "A rejected key is not explained")
        setLogin(codexId, again)
        try write()
        XCTAssertTrue(key.waitForExistence(timeout: 10), "There is no way to enter another key")
        attach(app, "codex-key-rejected")
        app.buttons["Use your ChatGPT account instead"].tap()
        XCTAssertTrue(app.staticTexts["WXYZ-5678"].waitForExistence(timeout: 10), "The account sign-in did not come back")
    }

    /// The next attempt may not start, as when the computer went offline meanwhile.
    func testAKeyTurnedDownOfflineCanBeTriedAgain() throws {
        let app = try open("Claude Code")
        app.buttons["Use an API key instead"].tap()
        let key = app.secureTextFields["Anthropic API key"]
        XCTAssertTrue(key.waitForExistence(timeout: 10))
        let login = "POST /teams/\(teamId)/agent-runtimes/\(claudeId)/login"
        let started = responses[login]
        responses["\(login)/code"] = ["status": 200, "body": [
            "attemptId": "attempt-1", "state": "awaiting_authorization", "codeSubmitted": true]]
        responses[login] = ["status": 409, "body": ["error": ["code": "computer_offline", "message": "Studio Mac is offline."]]]
        try write()
        key.tap()
        key.typeText(fakeClaudeKey)
        app.navigationBars.buttons["Sign In"].tap()
        try waitUntilSent("/login/code")
        setLogin(claudeId, ["attemptId": "attempt-1", "state": "failed", "error": "Invalid API key."])
        try write()
        XCTAssertTrue(app.staticTexts["Studio Mac is offline."].waitForExistence(timeout: 20), "Why nothing starts is not said")
        let again = app.buttons["Try Again"]
        XCTAssertTrue(again.waitForExistence(timeout: 5), "There is no way on")
        attach(app, "claude-key-offline")
        responses[login] = started
        setLogin(claudeId, ["attemptId": "attempt-2", "state": "awaiting_authorization",
                            "authorizationUrl": "https://claude.ai/oauth/authorize?code=true"])
        try write()
        again.tap()
        XCTAssertTrue(key.waitForExistence(timeout: 20), "The key cannot be entered again")
        XCTAssertFalse(app.staticTexts["Studio Mac is offline."].exists)
    }

    func testAComputersRuntimeIsRenamed() throws {
        let app = try list()
        row(app, "Codex").tap()
        let rename = app.buttons["rename-runtime-button"]
        XCTAssertTrue(rename.waitForExistence(timeout: 15), "The runtime cannot be renamed")
        rename.tap()
        let alert = app.alerts["Rename Runtime"]
        XCTAssertTrue(alert.waitForExistence(timeout: 10))
        attach(app, "rename-runtime")
        responses["PATCH /agent/devices/mac-studio/agents/inst-2"] = ["status": 200, "body": ["ok": true]]
        setRuntimes(codexName: "Codex Review")
        try write()
        let field = alert.textFields.firstMatch
        field.typeText(" Review")
        alert.buttons["Save"].tap()
        XCTAssertTrue(app.staticTexts["Sign in to Codex Review in Studio Mac"].waitForExistence(timeout: 15), "The new name does not show")
        XCTAssertEqual(try body(of: "/agents/inst-2")["label"] as? String, "Codex Review")
    }

    // MARK: - Helpers

    private func setRuntimes(codexName: String) {
        let runtime = { [self] (id: String, provider: String, name: String, instance: String) -> [String: Any] in
            ["id": id, "provider": provider, "label": "\(name) in Studio Mac", "status": "active", "kind": "local",
             "local": ["ownerUserId": "507f1f77bcf86cd799439011", "deviceId": "mac-studio", "deviceLabel": "Studio Mac",
                       "agentLabel": name, "instanceId": instance, "online": true, "signedIn": NSNull()]]
        }
        responses["GET /teams/\(teamId)/agent-runtimes"] = ["status": 200, "body": ["runtimes": [
            runtime(claudeId, "claude-code", "Claude Code", "inst-1"), runtime(codexId, "codex", codexName, "inst-2"),
        ]]]
    }

    private func setLogin(_ id: String, _ login: [String: Any]) {
        if responses["POST /teams/\(teamId)/agent-runtimes/\(id)/login"] == nil {
            responses["POST /teams/\(teamId)/agent-runtimes/\(id)/login"] = ["status": 202, "body": login]
        }
        responses["GET /teams/\(teamId)/agent-runtimes/\(id)/login"] = ["status": 200, "body": login]
    }

    private func write() throws {
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }

    private func list() throws -> XCUIApplication {
        try write()
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "runtimes"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path, "NUPHOS_PREVIEW_REQUESTS": requests.path]
        app.launch()
        return app
    }

    private func row(_ app: XCUIApplication, _ name: String) -> XCUIElement {
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "\(name) is not listed")
        return row
    }

    /// Opens the runtime and starts its account sign-in, where the way to a key is.
    private func open(_ name: String) throws -> XCUIApplication {
        let app = try list()
        row(app, name).tap()
        let start = app.buttons["Sign In"]
        XCTAssertTrue(start.waitForExistence(timeout: 15))
        start.tap()
        XCTAssertTrue(app.buttons["Use an API key instead"].waitForExistence(timeout: 20), "No way to an API key")
        return app
    }

    /// The page asks for the attempt every few seconds, so its outcome changes only once the key is in.
    private func waitUntilSent(_ suffix: String) throws {
        for _ in 0..<50 where (try? body(of: suffix)) == nil { usleep(200_000) }
        _ = try body(of: suffix)
    }

    /// The last JSON body sent to a path with this ending.
    private func body(of suffix: String) throws -> [String: Any] {
        let lines = try String(contentsOf: requests, encoding: .utf8).split(separator: "\n")
        let sent = lines.compactMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
        let last = sent.last { ($0["request"] as? String)?.hasSuffix(suffix) == true }
        return try XCTUnwrap(last?["body"] as? [String: Any], "Nothing was sent to \(suffix)")
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
