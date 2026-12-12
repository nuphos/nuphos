import XCTest

/// A Box's OpenCode that moved from the free gift model to a model of its own no longer
/// spends the free credit, so a used-up `free_credit` window says nothing about it (#5637).
/// Desktop drops that window (`giftQuotas`); the Runtimes row must not say "Limit reached".
final class BoxFreeCreditUITests: XCTestCase {
    private let team = "64b5f1c2e4b0a1d2c3e4f5a6"
    private let box = "local_507f1f77bcf86cd799439011_box-one_opencode"

    func testABoxOnItsOwnModelDoesNotShowTheUsedUpFreeCredit() throws {
        let app = try launch(model: "anthropic/claude-sonnet-5")
        let limit = limitReached(app)
        attach(app, "box-own-model-runtimes")
        XCTAssertFalse(limit, "The Box on its own model says Limit reached")
    }

    func testABoxOnTheGiftModelStillShowsTheUsedUpFreeCredit() throws {
        let app = try launch(model: "openrouter/deepseek/deepseek-v4.1-flash")
        let limit = limitReached(app)
        attach(app, "box-gift-model-runtimes")
        XCTAssertTrue(limit, "The Box on the gift model does not say Limit reached")
    }

    private func launch(model: String) throws -> XCUIApplication {
        let fixtures = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures")
        var responses = try JSONSerialization.jsonObject(
            with: Data(contentsOf: fixtures.appending(path: "runtimes-desktop-responses.json"))) as! [String: Any]
        let runtimes = "GET /teams/\(team)/agent-runtimes"
        var listed = responses[runtimes] as! [String: Any], body = listed["body"] as! [String: Any]
        body["runtimes"] = (body["runtimes"] as! [Any]) + [[
            "id": box, "provider": "opencode", "label": "OpenCode in Box", "status": "active", "kind": "local",
            "local": [
                "ownerUserId": "507f1f77bcf86cd799439011", "deviceId": "box-one", "deviceLabel": "Box",
                "online": true, "signedIn": true, "box": ["provider": "instabox"],
            ],
        ]]
        listed["body"] = body
        responses[runtimes] = listed
        responses["\(runtimes)/quota"] = ["status": 200, "body": ["quotas": [[
            "runtimeId": box, "provider": "opencode", "fetchedAt": ISO8601DateFormatter().string(from: Date()),
            "available": true,
            "windows": [[
                "id": "free_credit", "label": "Free credit", "usedPercent": 100, "resetsAt": NSNull(),
                "remainingUsd": 0, "limitUsd": 1,
            ]],
        ]]]]
        responses["\(runtimes)/\(box)/model-config"] = ["status": 200, "body": [
            "status": "dormant",
            "options": [[
                "id": "model", "name": "Model", "kind": "model", "type": "select", "currentValue": model,
                "options": [["value": model, "name": model]],
            ]],
        ]]
        var devices = responses["GET /agent/devices"] as! [String: Any], list = devices["body"] as! [String: Any]
        list["devices"] = (list["devices"] as! [Any]) + [[
            "deviceId": "box-one", "label": "Box", "access": "owner", "online": true,
            "metricsStatus": "offline", "metrics": NSNull(),
        ]]
        devices["body"] = list
        responses["GET /agent/devices"] = devices
        let fixture = FileManager.default.temporaryDirectory.appending(path: "box-free-credit-responses.json")
        try JSONSerialization.data(withJSONObject: responses).write(to: fixture)

        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
        app.launch()
        let computers = app.buttons["Computers & runtimes"].firstMatch
        XCTAssertTrue(computers.waitForExistence(timeout: 10), "No Computers & runtimes on the toolbar")
        computers.tap()
        return app
    }

    /// Whether the Box's OpenCode row says "Limit reached", the only usage in this fixture.
    private func limitReached(_ app: XCUIApplication) -> Bool {
        let row = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "OpenCode")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15), "No row for the Box's OpenCode")
        // The usage and the model arrive after the runtimes.
        return app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", "Limit reached")).firstMatch
            .waitForExistence(timeout: 8)
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
