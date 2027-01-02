import XCTest

/// A computer's runtime uses the user's own endpoint, and its owner adds a Custom ACP runtime,
/// both from the phone. Keys and values are hidden and sent exactly as typed. Offline fixture.
final class CustomRuntimeUITests: XCTestCase {
    private let teamId = "64b5f1c2e4b0a1d2c3e4f5a6"
    private let fakeKey = "key-example-000000000000"
    private var live: URL!
    private var requests: URL!
    private var responses: [String: Any] = [:]

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/runtimes-desktop-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "custom-runtime-\(UUID().uuidString).json")
        requests = live.appendingPathExtension("requests")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        setDevice(["customProviders": ["claude-code", "codex", "opencode"], "customAgentRemote": true])
        setRuntimes(signedIn: nil)
        for instance in ["inst-1", "inst-2", "inst-3"] {
            responses["GET /agent/devices/mac-studio/agents/\(instance)/custom-provider"] = ["status": 200, "body": ["provider": NSNull()]]
            responses["PUT /agent/devices/mac-studio/agents/\(instance)/custom-provider"] = ["status": 200, "body": ["ok": true]]
        }
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
        try? FileManager.default.removeItem(at: requests)
    }

    func testClaudeCodeUsesAGatewayOnceTested() throws {
        setCheck("inst-1", ["host": "gateway.example.com", "reached": true, "ms": 212, "models": ["answered": 1, "total": 1]])
        let app = try open("Claude Code")
        app.buttons["custom-endpoint"].tap()
        let url = app.textFields["Base URL"]
        XCTAssertTrue(url.waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["Azure OpenAI"].exists, "Claude Code has no Azure endpoint")
        type("http://gateway.example.com", into: url)
        XCTAssertTrue(app.staticTexts["The base URL must use https://, or http:// to that computer."].exists)
        clear(url)
        type("https://gateway.example.com", into: url)
        type(fakeKey, into: app.secureTextFields["API key"])
        type("model--large", into: multiline("Model IDs", in: app))
        let test = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Test Connection'")).firstMatch
        reach(test, in: app)
        test.tap()
        XCTAssertTrue(app.staticTexts["Reached gateway.example.com in 212 ms"].waitForExistence(timeout: 15), "The test shows no result")
        XCTAssertTrue(app.staticTexts["1 of 1 model IDs answered"].exists)
        XCTAssertEqual(try body(of: "/check")["apiKey"] as? String, fakeKey)
        attach(app, "claude-endpoint-tested")
        app.navigationBars.buttons["Save"].tap()
        XCTAssertTrue(app.staticTexts["Connected"].waitForExistence(timeout: 20), "Saving did not make it ready")
        let sent = try body(of: "PUT /agent/devices/mac-studio/agents/inst-1/custom-provider")
        XCTAssertEqual(sent["baseUrl"] as? String, "https://gateway.example.com")
        XCTAssertEqual(sent["models"] as? [String], ["model--large"])
        XCTAssertEqual(sent["apiKey"] as? String, fakeKey)
        XCTAssertNil(sent["type"])
    }

    func testCodexUsesAnAzureResource() throws {
        setCheck("inst-2", ["host": "acme-openai.openai.azure.com", "reached": true, "ms": 90,
                            "failure": ["reason": "key", "request": "POST /openai/v1/responses 401"]])
        let app = try open("Codex")
        app.buttons["custom-endpoint"].tap()
        let kind = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'API type'")).firstMatch
        XCTAssertTrue(kind.waitForExistence(timeout: 15))
        kind.tap()
        app.buttons["Azure OpenAI"].tap()
        type("acme-openai", into: app.textFields["Resource name"])
        type(fakeKey, into: app.secureTextFields["API key"])
        XCTAssertFalse(app.navigationBars.buttons["Save"].isEnabled, "Azure needs a deployment name")
        type("gpt-deployment", into: multiline("Deployment names", in: app))
        let test = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Test Connection'")).firstMatch
        reach(test, in: app)
        test.tap()
        XCTAssertTrue(app.staticTexts["The provider turned down this key."].waitForExistence(timeout: 15))
        attach(app, "codex-azure-key-refused")
        XCTAssertEqual(try body(of: "/check")["type"] as? String, "azure")
        XCTAssertEqual(try body(of: "/check")["baseUrl"] as? String, "https://acme-openai.openai.azure.com")
    }

    func testASavedEndpointKeepsItsKeyAndIsRemoved() throws {
        setRuntimes(signedIn: true)
        let path = "/agent/devices/mac-studio/agents/inst-3/custom-provider"
        responses["GET \(path)"] = ["status": 200, "body": ["provider": [
            "baseUrl": "https://gateway.example.com/v1", "models": ["model-a"], "hasKey": true]]]
        responses["DELETE \(path)"] = ["status": 204, "body": NSNull()]
        setCheck("inst-3", ["host": "gateway.example.com", "reached": false])
        let app = try open("OpenCode")
        app.buttons["custom-endpoint"].tap()
        XCTAssertTrue(app.staticTexts["•••• saved"].waitForExistence(timeout: 15), "The saved key is not kept")
        XCTAssertEqual(app.textFields["Base URL"].value as? String, "https://gateway.example.com/v1")
        attach(app, "opencode-endpoint-saved")
        let test = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Test Connection'")).firstMatch
        reach(test, in: app)
        test.tap()
        XCTAssertTrue(app.navigationBars.buttons["Save Anyway"].waitForExistence(timeout: 15))
        XCTAssertNil(try body(of: "/check")["apiKey"])
        attach(app, "opencode-endpoint-unreachable")
        let remove = app.buttons["Remove Custom Endpoint"]
        reach(remove, in: app)
        remove.tap()
        app.alerts.buttons["Remove"].tap()
        XCTAssertTrue(app.buttons["custom-endpoint"].waitForExistence(timeout: 15))
    }

    /// A form that shows nothing saved would say so of a computer that did not answer.
    func testAnEndpointThatCannotBeReadIsAskedForAgain() throws {
        let path = "GET /agent/devices/mac-studio/agents/inst-3/custom-provider"
        responses[path] = ["status": 409, "body": ["error": ["code": "custom_provider_unavailable", "message": "Studio Mac did not answer."]]]
        let app = try open("OpenCode")
        app.buttons["custom-endpoint"].tap()
        XCTAssertTrue(app.staticTexts["Studio Mac did not answer."].waitForExistence(timeout: 15))
        XCTAssertFalse(app.textFields["Base URL"].exists, "The form looks as if nothing were saved")
        attach(app, "opencode-endpoint-unread")
        responses[path] = ["status": 200, "body": ["provider": [
            "baseUrl": "https://gateway.example.com/v1", "models": ["model-a"], "hasKey": true]]]
        try write()
        app.buttons["Try Again"].tap()
        XCTAssertTrue(app.staticTexts["•••• saved"].waitForExistence(timeout: 15), "What is saved does not show")
        XCTAssertFalse(app.staticTexts["Studio Mac did not answer."].exists)
    }

    /// An older computer names neither, so nothing that would fail is offered.
    func testAnOlderComputerOffersNeither() throws {
        setDevice([:])
        XCTAssertFalse(try open("Claude Code").buttons["custom-endpoint"].exists)
        let app = try list()
        openNewRuntime(app)
        let last = app.buttons["provider-omp"]
        reach(last, in: app)
        XCTAssertTrue(last.exists)
        XCTAssertFalse(app.buttons["provider-custom"].exists)
    }

    func testTheOwnerAddsACustomACPRuntime() throws {
        let app = try list()
        openNewRuntime(app)
        let custom = app.buttons["provider-custom"]
        reach(custom, in: app)
        custom.tap()
        let command = app.textFields["Command"]
        XCTAssertTrue(command.waitForExistence(timeout: 15))
        type("/usr/local/bin/my-agent", into: command)
        type("--acp", into: multiline("Arguments", in: app))
        let variable = multiline("Name", in: app)
        type("MY_AGENT_KEY=", into: variable)
        // Typing "=" goes on in the hidden value.
        let value = app.secureTextFields["Value"].firstMatch
        XCTAssertTrue(value.waitForExistence(timeout: 5))
        app.typeText(fakeKey)
        XCTAssertTrue(app.staticTexts["People who can use this computer can read these values."].exists)
        attach(app, "custom-acp-filled")
        responses["PUT /agent/devices/mac-studio/agents/custom"] = ["status": 403, "body": ["error": [
            "code": "reauth_required", "message": "Verify it is you.", "details": ["method": "sign_in"]]]]
        responses["POST /auth/email/request-code"] = ["status": 200, "body": ["ok": true]]
        responses["POST /auth/email/verify-code"] = ["status": 200, "body": [
            "token": "preview-again", "user": ["id": "507f1f77bcf86cd799439011", "email": "ada@example.com", "name": "Ada"]]]
        try write()
        app.navigationBars.buttons["Continue"].tap()
        // It asks for a code sent by email. Cancel keeps the form and what was typed.
        let confirm = app.navigationBars["Confirm it’s you"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 20), "Nothing asks to sign in again")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'This needs a recent sign-in.'")).firstMatch.exists)
        attach(app, "custom-acp-sign-in-again")
        confirm.buttons["Cancel"].tap()
        XCTAssertTrue(app.staticTexts["For your security, sign in again to continue."].waitForExistence(timeout: 20))
        // Asked again within a minute: no new code goes out, it says so, and the last one still works.
        responses["POST /auth/email/request-code"] = ["status": 429, "body": ["error": [
            "code": "otp_cooldown", "message": "A code was sent recently"]]]
        try write()
        app.navigationBars.buttons["Continue"].tap()
        XCTAssertTrue(confirm.waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["No new code was sent. Enter the last one if you just got it, or try again later."].waitForExistence(timeout: 10))
        attach(app, "custom-acp-no-new-code")
        responses["PUT /agent/devices/mac-studio/agents/custom"] = ["status": 201, "body": ["provider": "custom", "runtimeId": "local_507f1f77bcf86cd799439011_mac-studio_custom"]]
        try write()
        // The sixth digit sends the code, and the refused request goes again by itself.
        app.textFields["mfa.code"].typeText("123456")
        XCTAssertTrue(confirm.waitForNonExistence(timeout: 20), "The code was not taken")
        XCTAssertEqual(try body(of: "POST /auth/email/verify-code")["code"] as? String, "123456")
        // The computer reports it a moment after the answer: until then the list does not have it.
        XCTAssertFalse(command.waitForNonExistence(timeout: 4), "The form closes on a list without the runtime")
        setRuntimes(signedIn: nil, custom: true)
        try write()
        XCTAssertTrue(command.waitForNonExistence(timeout: 20), "The form stays after the runtime was added")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Custom ACP'")).firstMatch.waitForExistence(timeout: 5), "The new runtime is not listed")
        attach(app, "custom-acp-added")
        let sent = try body(of: "PUT /agent/devices/mac-studio/agents/custom")
        XCTAssertEqual(sent["command"] as? String, "/usr/local/bin/my-agent")
        XCTAssertEqual(sent["args"] as? [String], ["--acp"], "The keyboard changed what was typed")
        XCTAssertEqual(sent["env"] as? [String: String], ["MY_AGENT_KEY": fakeKey])
    }

    // MARK: - Helpers

    func testAWindowsComputerIsNotOfferedMacAndLinuxOnlyRuntimes() throws {
        setDevice(["platform": "win32"])
        setRuntimes(signedIn: true)
        let app = try list()
        openNewRuntime(app)
        app.swipeUp()
        app.swipeUp()
        XCTAssertTrue(app.buttons["provider-omp"].exists)
        for provider in ["cursor", "codebuddy", "minimax", "copilot"] {
            XCTAssertFalse(app.buttons["provider-\(provider)"].exists, "Windows is offered \(provider)")
        }
        attach(app, "new-runtime-windows")
    }

    private func setDevice(_ more: [String: Any]) {
        let device: [String: Any] = ["deviceId": "mac-studio", "label": "Studio Mac", "access": "owner", "online": true,
                                     "metricsStatus": "offline", "metrics": NSNull(),
                                     "desktopRuntimeId": "local_507f1f77bcf86cd799439011_mac-studio"]
        responses["GET /agent/devices"] = ["status": 200, "body": ["devices": [device.merging(more) { $1 }]]]
    }

    private func setRuntimes(signedIn: Bool?, custom: Bool = false) {
        let providers = [("claude-code", "Claude Code"), ("codex", "Codex"), ("opencode", "OpenCode")] + (custom ? [("custom", "Custom ACP")] : [])
        let runtimes = providers.enumerated().map { index, item in
            ["id": "local_507f1f77bcf86cd799439011_mac-studio_\(item.0)_inst-\(index + 1)", "provider": item.0,
             "label": "\(item.1) in Studio Mac", "status": "active", "kind": "local",
             "local": ["ownerUserId": "507f1f77bcf86cd799439011", "deviceId": "mac-studio", "deviceLabel": "Studio Mac",
                       "agentLabel": item.1, "instanceId": "inst-\(index + 1)", "online": true, "signedIn": signedIn.map { $0 as Any } ?? NSNull()]] as [String: Any]
        }
        responses["GET /teams/\(teamId)/agent-runtimes"] = ["status": 200, "body": ["runtimes": runtimes]]
    }

    private func setCheck(_ instance: String, _ result: [String: Any]) {
        responses["POST /agent/devices/mac-studio/agents/\(instance)/custom-provider/check"] = ["status": 200, "body": result]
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

    private func open(_ name: String) throws -> XCUIApplication {
        let app = try list()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "\(name) is not listed")
        row.tap()
        XCTAssertTrue(app.buttons["remove-runtime-button"].waitForExistence(timeout: 15), "\(name) did not open")
        return app
    }

    private func openNewRuntime(_ app: XCUIApplication) {
        let actions = app.buttons["actions-device:mac-studio"]
        XCTAssertTrue(actions.waitForExistence(timeout: 30))
        actions.tap()
        let add = app.buttons["new-runtime-device:mac-studio"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        add.tap()
        XCTAssertTrue(app.buttons["provider-claude-code"].waitForExistence(timeout: 15))
    }

    private func type(_ text: String, into field: XCUIElement) {
        field.tap()
        field.typeText(text)
    }

    /// A field of several lines is a text view on some versions of iOS. A row still below the sheet does not exist yet.
    private func multiline(_ label: String, in app: XCUIApplication) -> XCUIElement {
        for _ in 0..<4 {
            for query in [app.textViews, app.textFields] where query[label].exists { return query[label].firstMatch }
            app.swipeUp()
        }
        return app.textFields[label].firstMatch
    }

    private func clear(_ field: XCUIElement) {
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: (field.value as? String)?.count ?? 0))
    }

    /// A row below the sheet does not exist yet. A tap scrolls to the row by itself; asking whether
    /// it is hittable fails while an iPad sheet clips it.
    private func reach(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<6 where !element.exists { app.swipeUp() }
    }

    /// The last JSON body sent with a request that ends this way.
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
