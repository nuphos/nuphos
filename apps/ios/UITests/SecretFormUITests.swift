import XCTest

/// The secure input card for a website form's details: it names the site, takes each
/// detail in its own masked input, shows them on Reveal, and once sent becomes one line
/// that names the site. A single secret says where its value went, or that it did not get
/// there. Offline fixture; the values go nowhere.
final class SecretFormUITests: XCTestCase {
    func testAFormsDetailsAreTypedRevealedAndSent() {
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/secret-form-responses.json")
        let app = XCUIApplication()
        app.launchArguments = [
            "-preview-home", "-preview-no-push",
            "-open-links", "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/form-details",
        ]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
        app.launch()

        XCTAssertTrue(app.staticTexts["Details needed for www.clinic.example"].waitForExistence(timeout: 15), "The form card did not appear")
        let send = app.buttons["Send securely"]
        XCTAssertFalse(send.isEnabled, "An empty form can be sent")

        let id = app.secureTextFields["National ID number"]
        id.tap()
        id.typeText("A123456789")
        // One detail is not the form.
        XCTAssertFalse(send.isEnabled, "A form with an empty field can be sent")
        let birth = app.secureTextFields["Date of birth (YYYY-MM-DD)"]
        birth.tap()
        birth.typeText("1990-04-12")
        XCTAssertTrue(send.wait(for: \.isEnabled, toEqual: true, timeout: 5), "A filled form cannot be sent")
        XCTAssertFalse(app.staticTexts["A123456789"].exists || app.textFields["National ID number"].exists, "A masked value is shown")
        capture("typed-masked")

        app.buttons["Reveal values"].tap()
        XCTAssertEqual(app.textFields["National ID number"].value as? String, "A123456789")
        XCTAssertEqual(app.textFields["Date of birth (YYYY-MM-DD)"].value as? String, "1990-04-12")
        capture("revealed")

        send.tap()
        XCTAssertTrue(app.staticTexts["www.clinic.example saved on the task's runtime."].waitForExistence(timeout: 10), "The sent card did not become its saved line")
        XCTAssertFalse(app.staticTexts["Details needed for www.clinic.example"].exists, "The sent card still shows its inputs")
        capture("sent")
    }

    func testASealedValueSaysWhetherItWasSealed() throws {
        try sendTwice(name: "MCP_API_KEY", forConnector: true, path: "nuphos-sealed:fixture",
                      failed: "Could not seal it for the connector: Try again later.",
                      sent: "MCP_API_KEY sealed for the connector.")
    }

    func testAnOrdinarySecretStillSaysItIsSavedOnTheRuntime() throws {
        try sendTwice(name: "OPENAI_API_KEY", forConnector: false, path: "/tmp/fixture/VALUE",
                      failed: "Could not save it on the task's runtime: Try again later.",
                      sent: "OPENAI_API_KEY saved on the task's runtime.")
    }

    /// One secret whose first send is refused and second taken; then the task opened again,
    /// where only the reply says the value is in.
    private func sendTwice(name: String, forConnector: Bool, path: String, failed: String, sent: String) throws {
        let source = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/secret-form-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: source)) as? [String: Any])
        let read = "GET /agent/conversations/form-details"
        var conversation = try XCTUnwrap(responses[read] as? [String: Any])
        var body = try XCTUnwrap(conversation["body"] as? [String: Any])
        var messages = try XCTUnwrap(body["messages"] as? [[String: Any]])
        messages[1]["parts"] = [[
            "type": "tool-request_user_decision", "toolCallId": "ask-secret", "state": "output-available",
            "input": ["category": "credential", "question": "The task needs this key.", "secretName": name, "forConnector": forConnector],
            "output": ["ok": true, "status": "awaiting_user_decision", "requestId": "ask-secret"],
        ] as [String: Any]]
        // The preview reads this file again for every request.
        let fixture = URL.temporaryDirectory.appending(path: "secret-\(UUID()).json")
        addTeardownBlock { try? FileManager.default.removeItem(at: fixture) }
        func answer(_ status: Int, _ saved: [String: Any]) throws {
            body["messages"] = messages
            conversation["body"] = body
            responses[read] = conversation
            responses["POST /agent/conversations/form-details/secrets"] = ["status": status, "body": saved]
            try JSONSerialization.data(withJSONObject: responses).write(to: fixture, options: .atomic)
        }
        try answer(503, ["error": ["message": "Try again later."]])
        let app = XCUIApplication()
        app.launchArguments = [
            "-preview-home", "-preview-no-push",
            "-open-links", "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/form-details",
        ]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
        app.launch()

        let value = app.secureTextFields["Paste the value"]
        XCTAssertTrue(value.waitForExistence(timeout: 15), "The secret's card did not appear")
        value.tap()
        value.typeText("fictional-value")
        app.buttons["Send securely"].tap()
        XCTAssertTrue(app.staticTexts[failed].waitForExistence(timeout: 10), "The refused card does not say: \(failed)")
        capture("\(name)-failed")

        try answer(200, ["ok": true, "path": path])
        app.buttons["Send securely"].tap()
        XCTAssertTrue(app.staticTexts[sent].waitForExistence(timeout: 10), "The sent card does not say: \(sent)")
        capture("\(name)-sent")

        messages.append(["id": "user-reply", "role": "user", "parts": [["type": "text", "text": "🔒 \(name) saved to \(path)"]]])
        try answer(200, ["ok": true, "path": path])
        app.terminate()
        app.launch()
        XCTAssertTrue(app.staticTexts[sent].waitForExistence(timeout: 15), "The card opened again does not say: \(sent)")
    }

    /// Attached to the test's result; also written to `FORM_SHOTS` when that names a folder.
    private func capture(_ name: String) {
        let screenshot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let folder = ProcessInfo.processInfo.environment["FORM_SHOTS"] {
            try? screenshot.pngRepresentation.write(to: URL(filePath: folder).appending(path: "\(name).png"))
        }
    }
}
