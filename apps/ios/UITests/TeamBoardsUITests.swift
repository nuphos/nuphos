import XCTest

/// Focused end-to-end UI tests for Team Boards on iOS:
/// list with pinned items, shared order, folder expand/collapse, opening a sandboxed board,
/// bridge item rendering, reload, and empty state. Uses fictional Acme Demo data only.
final class TeamBoardsUITests: XCTestCase {
    private static let teamId = "64b5f1c2e4b0a1d2c3e4f5a6"
    private static var releaseLink: String { "https://nuphos.ai/teams/\(teamId)/boards/\(boardReleaseId)" }
    private static let folderEngId = "64b5f1c2e4b0a1d2c3e40001"
    private static let folderOpsId = "64b5f1c2e4b0a1d2c3e40002"
    private static let boardReleaseId = "64b5f1c2e4b0a1d2c3e41001"
    private static let boardSprintId = "64b5f1c2e4b0a1d2c3e41002"
    private static let boardRunbookId = "64b5f1c2e4b0a1d2c3e41003"
    private static let boardOverviewId = "64b5f1c2e4b0a1d2c3e41004"

    private var fixtureFile: URL!

    override func tearDown() {
        if let fixtureFile { try? FileManager.default.removeItem(at: fixtureFile) }
        fixtureFile = nil
    }

    func testBoardsListFoldersPinningViewerAndReload() throws {
        continueAfterFailure = false
        let style = ProcessInfo.processInfo.environment["NUPHOS_UI_STYLE"] ?? "Light"
        let app = try launch(boards: Self.sampleBoards, folders: Self.sampleFolders, style: style)

        let boardsTab = app.tabBars.buttons["Boards"].firstMatch
        XCTAssertTrue(boardsTab.waitForExistence(timeout: 15), "Home tab bar has no Boards tab")
        XCTAssertTrue(boardsTab.isSelected, "Boards tab should be selected")

        let pinnedHeader = app.staticTexts["Pinned"].firstMatch
        XCTAssertTrue(pinnedHeader.waitForExistence(timeout: 10), "Pinned section did not render")
        XCTAssertTrue(app.buttons["boards.pinned.row.\(Self.boardReleaseId)"].waitForExistence(timeout: 5),
                      "Pinned board row missing")

        let engFolder = app.buttons["boards.folder.\(Self.folderEngId)"].firstMatch
        XCTAssertTrue(engFolder.waitForExistence(timeout: 5), "Engineering folder missing")
        let sprintRow = app.buttons["boards.row.\(Self.boardSprintId)"].firstMatch
        XCTAssertTrue(sprintRow.waitForExistence(timeout: 5), "Board inside Engineering folder missing")
        shot("boards-list-\(style.lowercased())")

        // Collapse and re-expand the Engineering folder.
        engFolder.tap()
        XCTAssertTrue(sprintRow.waitForNonExistence(timeout: 5), "Folder did not collapse")
        engFolder.tap()
        XCTAssertTrue(sprintRow.waitForExistence(timeout: 5), "Folder did not expand")

        // Open the pinned Release Readiness board and confirm the sandboxed WKWebView renders dynamic items.
        app.buttons["boards.pinned.row.\(Self.boardReleaseId)"].tap()
        let webView = app.webViews["boards.webview"].exists ? app.webViews["boards.webview"] : app.webViews.firstMatch
        XCTAssertTrue(webView.waitForExistence(timeout: 15), "Board web view did not appear")
        XCTAssertTrue(webView.staticTexts["Acme Demo Release Readiness"].waitForExistence(timeout: 15),
                      "Board HTML heading did not render")
        XCTAssertTrue(webView.staticTexts["API latency budget"].waitForExistence(timeout: 15),
                      "Board item loaded via window.nuphos.board.items.list() did not render")
        shot("boards-detail-\(style.lowercased())")

        // Trigger Reload from the toolbar.
        let reload = app.buttons["boards.reload"].firstMatch
        XCTAssertTrue(reload.waitForExistence(timeout: 5), "Reload button missing")
        reload.tap()
        XCTAssertTrue(webView.staticTexts["Acme Demo Release Readiness"].waitForExistence(timeout: 10),
                      "Board content missing after reload")
    }

    /// The Board's own `access` decides, not the team role (#8023).
    func testAdministratorCannotEditABoardSharedAsCanView() throws {
        continueAfterFailure = false
        let app = try launch(boards: Self.sharedBoards, folders: [], style: "Light")

        let row = app.buttons["boards.row.\(Self.boardReleaseId)"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15), "Board row missing")
        row.swipeLeft()
        XCTAssertFalse(app.buttons["Pin"].firstMatch.waitForExistence(timeout: 5), "A view-only Board offers Pin")
        // No runners are answered in the fixture, so asking to start them would raise the alert.
        // A row with no actions may already have taken the swipe as a tap.
        let reload = app.buttons["boards.reload"].firstMatch
        if !reload.waitForExistence(timeout: 3) { row.tap() }
        XCTAssertTrue(reload.waitForExistence(timeout: 10), "Reload button missing")
        reload.tap()
        XCTAssertFalse(app.alerts["Refresh failed"].waitForExistence(timeout: 5), "A view-only Board's runners were started")
        shot("access-view-board")
    }

    func testViewerCanEditABoardTheyHoldAndLegacyBoardsFollowTheRole() throws {
        continueAfterFailure = false
        let app = try launch(boards: Self.sharedBoards, folders: [], style: "Light", role: "VIEWER")

        let held = app.buttons["boards.row.\(Self.boardSprintId)"].firstMatch
        XCTAssertTrue(held.waitForExistence(timeout: 15), "Board row missing")
        held.swipeLeft()
        let pin = app.buttons["Pin"].firstMatch
        XCTAssertTrue(pin.waitForExistence(timeout: 10), "A Board with edit access offers no Pin")
        shot("access-edit-swipe")
        held.swipeRight()
        XCTAssertTrue(pin.waitForNonExistence(timeout: 5), "The row's actions did not close")

        // Edit access alone doesn't let a Viewer run scripts: Reload only reads the Board again.
        let board = "/teams/\(Self.teamId)/boards/\(Self.boardSprintId)"
        try answer([
            "GET \(board)": ["status": 200, "body": ["id": Self.boardSprintId, "title": "My Private Notes (can edit)",
                                                    "access": "edit", "html": "<h1>Notes</h1>"]],
            "GET \(board)/items": ["status": 200, "body": ["items": []]],
            "GET \(board)/runners": ["status": 200, "body": ["runners": [["id": "runner-1", "running": false]]]],
            "POST \(board)/runners/runner-1/run": ["status": 403, "body": ["error": ["message": "Forbidden"]]],
        ])
        held.tap()
        let reload = app.buttons["boards.reload"].firstMatch
        XCTAssertTrue(reload.waitForExistence(timeout: 10), "Reload button missing")
        XCTAssertTrue(app.webViews.staticTexts["Notes"].waitForExistence(timeout: 15), "Board did not render")
        reload.tap()
        XCTAssertFalse(app.alerts["Refresh failed"].waitForExistence(timeout: 5), "A Viewer's Reload started a runner")
        shot("access-viewer-reload")

        // A row without actions opens on a swipe, so the legacy Board comes last.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        let legacy = app.buttons["boards.row.\(Self.boardOverviewId)"].firstMatch
        XCTAssertTrue(legacy.waitForExistence(timeout: 10), "Legacy Board row missing")
        legacy.swipeLeft()
        XCTAssertFalse(pin.waitForExistence(timeout: 5), "A Viewer can pin a legacy Board")
    }

    func testEmptyBoardsState() throws {
        continueAfterFailure = false
        let style = ProcessInfo.processInfo.environment["NUPHOS_UI_STYLE"] ?? "Light"
        let app = try launch(boards: [], folders: [], style: style)

        let empty = app.otherElements["boards.empty"].firstMatch
        let fallbackText = app.staticTexts["Ask in a chat for a Board for your team. It shows up here."].firstMatch
        XCTAssertTrue(empty.waitForExistence(timeout: 15) || fallbackText.waitForExistence(timeout: 5),
                      "Empty Boards state did not render")
        shot("boards-empty-\(style.lowercased())")
    }

    func testBoardLinkFromBotsOpensTheBoard() throws {
        continueAfterFailure = false
        let app = try launch(boards: Self.sampleBoards, folders: Self.sampleFolders, style: "Light",
                             extra: ["-open-links", Self.releaseLink])

        XCTAssertTrue(app.webViews.staticTexts["Acme Demo Release Readiness"].waitForExistence(timeout: 20),
                      "The Board link did not open the Board")
        shot("board-link-from-bots")
    }

    /// A Task started on the Boards tab stays open over the Boards page.
    func testBoardLinkInATaskStartedOnBoardsOpensTheBoard() throws {
        continueAfterFailure = false
        let app = try launch(boards: Self.sampleBoards, folders: Self.sampleFolders, style: "Light",
                             extra: ["-page", "boards"])
        try answerNextSend(with: "\(Self.releaseLink) is the release board.")

        let create = app.buttons["Create"].firstMatch
        XCTAssertTrue(create.waitForExistence(timeout: 15), "Boards has no Create button")
        XCTAssertTrue(create.wait(for: \.isEnabled, toEqual: true, timeout: 10))
        create.tap()
        app.buttons["New Task"].firstMatch.tap()
        let composer = app.textViews.firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 10), "New Task has no composer")
        composer.tap()
        composer.typeText("Where is the release board?")
        app.buttons["Send"].firstMatch.tap()

        let message = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "is the release board.")).firstMatch
        XCTAssertTrue(message.waitForExistence(timeout: 15), "The Task did not show the message")
        shot("board-link-in-task")
        message.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 24, dy: 10)).tap()

        XCTAssertTrue(app.webViews.staticTexts["Acme Demo Release Readiness"].waitForExistence(timeout: 20),
                      "The Task stayed over the linked Board")
        XCTAssertFalse(message.exists, "The Task is still on screen")
        shot("board-link-from-task")
    }

    func testBoardLinkToAnotherPersonsTeamSaysItCouldNotLoad() throws {
        continueAfterFailure = false
        let link = "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4ffff/boards/\(Self.boardReleaseId)"
        let app = try launch(boards: Self.sampleBoards, folders: Self.sampleFolders, style: "Light",
                             extra: ["-open-links", link])

        XCTAssertTrue(app.alerts["Could not load this Board."].waitForExistence(timeout: 20),
                      "The link did nothing")
        shot("board-link-other-team")
    }

    func testRefreshRunsTheBoardsRunners() throws {
        continueAfterFailure = false
        let app = try launch(boards: Self.sampleBoards, folders: Self.sampleFolders, style: "Light")
        let board = "/teams/\(Self.teamId)/boards/\(Self.boardReleaseId)"
        // The run is refused, which shows that Refresh asked for one.
        try answer([
            "GET \(board)/runners": ["status": 200, "body": ["runners": [["id": "runner-1", "running": false]]]],
            "POST \(board)/runners/runner-1/run": ["status": 500, "body": ["error": ["message": "Runtime offline"]]],
        ])
        app.buttons["boards.pinned.row.\(Self.boardReleaseId)"].tap()
        let webView = app.webViews.firstMatch
        XCTAssertTrue(webView.staticTexts["API latency budget"].waitForExistence(timeout: 15), "Board did not render")
        let reload = app.buttons["boards.reload"].firstMatch
        reload.tap()
        let alert = app.alerts["Refresh failed"]
        XCTAssertTrue(alert.waitForExistence(timeout: 10), "Refresh did not run the Board's runner")
        shot("boards-refresh-failed")
        alert.buttons["OK"].tap()

        // While the runner runs, what it writes shows without another tap and Reload stays usable.
        try answer(["GET \(board)/runners": ["status": 200, "body": ["runners": [["id": "runner-1", "running": true]]]]])
        reload.tap()
        try answer(["GET \(board)/items": ["status": 200, "body": ["items": [
            ["id": "item-1", "version": 2, "data": ["label": "p95 latency 182 ms", "status": "Green", "owner": "Core"]],
        ]]]])
        XCTAssertTrue(webView.staticTexts["p95 latency 182 ms"].waitForExistence(timeout: 15), "The runner's numbers did not show")
        XCTAssertTrue(reload.wait(for: \.isEnabled, toEqual: true, timeout: 5), "Reload is locked while a runner runs")
        shot("boards-refreshing")
        try answer(["GET \(board)/runners": ["status": 200, "body": ["runners": [["id": "runner-1", "running": false]]]]])
        // The follow loop looks every two seconds.
        Thread.sleep(forTimeInterval: 6)
        shot("boards-refreshed")
    }

    /// Opt-in live non-production E2E against a local backend + MongoDB.
    /// Skipped in CI unless `NUPHOS_LIVE_BACKEND_URL`, `NUPHOS_LIVE_EMAIL`, and `NUPHOS_LIVE_BACKEND_LOG` are set.
    func testLiveLocalBackendBoardsFlow() throws {
        let env = ProcessInfo.processInfo.environment
        guard let backendURL = env["NUPHOS_LIVE_BACKEND_URL"],
              let email = env["NUPHOS_LIVE_EMAIL"],
              let logPath = env["NUPHOS_LIVE_BACKEND_LOG"] else {
            throw XCTSkip("Live local backend E2E requires NUPHOS_LIVE_BACKEND_URL, NUPHOS_LIVE_EMAIL, and NUPHOS_LIVE_BACKEND_LOG")
        }
        continueAfterFailure = false

        let app = XCUIApplication()
        app.launchArguments = ["-apiBaseURL", backendURL, "-preview-no-push", "-AppleInterfaceStyle", "Light"]
        app.launch()

        // Sign in through the real email OTP flow against the local non-prod backend.
        let emailField = app.textFields["login.email"]
        if emailField.waitForExistence(timeout: 10) {
            emailField.tap()
            emailField.typeText(email)
            app.buttons["login.submit"].tap()

            let codeField = app.textFields["login.code"]
            XCTAssertTrue(codeField.waitForExistence(timeout: 10), "OTP field did not appear")

            let code = try readLatestDevOtp(from: logPath, timeout: 10)
            codeField.tap()
            codeField.typeText(code)
        }

        // Open the Boards tab and verify live MongoDB-backed folders, pinning, and sandboxed WebView rendering.
        let boardsTab = app.tabBars.buttons["Boards"].firstMatch
        XCTAssertTrue(boardsTab.waitForExistence(timeout: 20), "Boards tab did not appear after live sign-in")
        boardsTab.tap()

        XCTAssertTrue(app.staticTexts["Pinned"].waitForExistence(timeout: 15), "Live pinned section missing")
        XCTAssertTrue(app.staticTexts["Engineering"].waitForExistence(timeout: 10), "Live Engineering folder missing")
        XCTAssertTrue(app.staticTexts["Q4 Release Readiness"].firstMatch.waitForExistence(timeout: 10), "Live board missing")
        shot("boards-live-list")

        app.staticTexts["Q4 Release Readiness"].firstMatch.tap()
        let webView = app.webViews["boards.webview"].exists ? app.webViews["boards.webview"] : app.webViews.firstMatch
        XCTAssertTrue(webView.waitForExistence(timeout: 15), "Live board WebView did not appear")
        XCTAssertTrue(webView.staticTexts["Live Local Board"].waitForExistence(timeout: 15), "Live board HTML did not render")
        XCTAssertTrue(webView.staticTexts["Live backend check — Verified"].waitForExistence(timeout: 15),
                      "Live board item from MongoDB did not render via bridge")
        shot("boards-live-detail")

        let reload = app.buttons["boards.reload"].firstMatch
        XCTAssertTrue(reload.waitForExistence(timeout: 5), "Reload button missing")
        reload.tap()
        XCTAssertTrue(webView.staticTexts["Live Local Board"].waitForExistence(timeout: 10),
                      "Live board missing after reload")
    }

    private func readLatestDevOtp(from path: String, timeout: TimeInterval) throws -> String {
        let deadline = Date().addingTimeInterval(timeout)
        let pattern = try NSRegularExpression(pattern: #""sign_in_code":"([0-9]{6})""#)
        while Date() < deadline {
            if let text = try? String(contentsOfFile: path, encoding: .utf8) {
                let matches = pattern.matches(in: text, range: NSRange(text.startIndex..., in: text))
                if let last = matches.last, let range = Range(last.range(at: 1), in: text) {
                    return String(text[range])
                }
            }
            Thread.sleep(forTimeInterval: 0.25)
        }
        XCTFail("Timed out waiting for dev OTP code in \(path)")
        return ""
    }

    private func launch(boards: [[String: Any]], folders: [[String: Any]], style: String,
                        extra: [String] = ["-page", "boards"], role: String = "ADMINISTRATOR") throws -> XCUIApplication {
        let baseFixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: baseFixture)) as? [String: Any])

        // Replace team name with fictional Acme Demo for clean screenshots.
        responses["GET /teams"] = ["status": 200, "body": ["teams": [[
            "id": Self.teamId, "name": "Acme Demo", "isOwner": role == "ADMINISTRATOR", "role": role,
        ]]]]
        responses["GET /teams/\(Self.teamId)/boards"] = ["status": 200, "body": ["boards": boards]]
        responses["GET /teams/\(Self.teamId)/board-folders"] = ["status": 200, "body": ["folders": folders]]
        responses["GET /teams/\(Self.teamId)/boards/\(Self.boardReleaseId)"] = ["status": 200, "body": [
            "id": Self.boardReleaseId,
            "title": "Q4 Release Readiness",
            "botId": NSNull(),
            "folderId": Self.folderEngId,
            "position": 1024,
            "pinnedAt": "2026-12-10T09:00:00Z",
            "createdAt": "2026-12-09T10:00:00Z",
            "updatedAt": "2026-12-16T08:30:00Z",
            "html": Self.sampleBoardHTML,
        ]]
        responses["GET /teams/\(Self.teamId)/boards/\(Self.boardReleaseId)/items"] = ["status": 200, "body": ["items": [
            ["id": "item-1", "version": 1, "data": ["label": "API latency budget", "status": "Green", "owner": "Core"]],
            ["id": "item-2", "version": 2, "data": ["label": "iOS offline cache check", "status": "In Review", "owner": "Mobile"]],
            ["id": "item-3", "version": 1, "data": ["label": "Canary rollout checklist", "status": "Ready", "owner": "Release"]],
        ]]]

        fixtureFile = FileManager.default.temporaryDirectory.appending(path: "boards-\(UUID().uuidString).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: fixtureFile)

        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-AppleInterfaceStyle", style] + extra
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixtureFile.path]
        app.launch()
        return app
    }

    /// The agent's streamed reply to the next message sent.
    private func answerNextSend(with text: String) throws {
        let frames: [[String: String]] = [
            ["type": "start", "messageId": "reply-1"], ["type": "text-start", "id": "t"],
            ["type": "text-delta", "id": "t", "delta": text], ["type": "text-end", "id": "t"], ["type": "finish"],
        ]
        let stream = try frames.map { try "data: \(String(decoding: JSONSerialization.data(withJSONObject: $0), as: UTF8.self))\n\n" }
            .joined() + "data: [DONE]\n\n"
        try answer(["POST /agent/chat": ["status": 200, "headers": ["Content-Type": "text/event-stream"],
                                         "bodyBase64": Data(stream.utf8).base64EncodedString()]])
    }

    /// The preview transport reads the fixtures again for every request.
    private func answer(_ changes: [String: Any]) throws {
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixtureFile)) as? [String: Any])
        responses.merge(changes) { $1 }
        try JSONSerialization.data(withJSONObject: responses).write(to: fixtureFile, options: .atomic)
    }

    private func shot(_ name: String) {
        let screenshot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["NUPHOS_SHOTS"] {
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try? screenshot.pngRepresentation.write(to: URL(filePath: dir).appending(path: "\(name).png"))
        }
    }

    private static let sampleFolders: [[String: Any]] = [
        ["id": folderEngId, "name": "Engineering", "position": 1024],
        ["id": folderOpsId, "name": "Operations", "position": 2048],
    ]

    private static let sampleBoards: [[String: Any]] = [
        [
            "id": boardReleaseId, "title": "Q4 Release Readiness", "botId": NSNull(),
            "folderId": folderEngId, "position": 1024, "pinnedAt": "2026-12-10T09:00:00Z",
            "createdAt": "2026-12-09T10:00:00Z", "updatedAt": "2026-12-16T08:30:00Z",
        ],
        [
            "id": boardSprintId, "title": "Sprint 14 Tracker", "botId": NSNull(),
            "folderId": folderEngId, "position": 2048, "pinnedAt": NSNull(),
            "createdAt": "2026-12-11T10:00:00Z", "updatedAt": "2026-12-15T14:00:00Z",
        ],
        [
            "id": boardRunbookId, "title": "On-Call Handoff", "botId": NSNull(),
            "folderId": folderOpsId, "position": 1024, "pinnedAt": "2026-12-12T11:00:00Z",
            "createdAt": "2026-12-12T10:00:00Z", "updatedAt": "2026-12-15T18:00:00Z",
        ],
        [
            "id": boardOverviewId, "title": "Weekly Metrics", "botId": NSNull(),
            "folderId": NSNull(), "position": 3072, "pinnedAt": NSNull(),
            "createdAt": "2026-12-08T10:00:00Z", "updatedAt": "2026-12-16T07:00:00Z",
        ],
    ]

    private static let sharedBoards: [[String: Any]] = [
        ["id": boardReleaseId, "title": "Hiring Plan (can view)", "position": 1024, "access": "view"],
        ["id": boardSprintId, "title": "My Private Notes (can edit)", "position": 2048, "access": "edit"],
        ["id": boardOverviewId, "title": "Weekly Metrics (legacy)", "position": 3072],
    ]

    private static let sampleBoardHTML = """
    <!doctype html>
    <html>
    <head>
      <style>
        body { padding: 18px 16px 32px; font-family: -apple-system, BlinkMacSystemFont, sans-serif; }
        .kicker { font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--nuphos-text-secondary); margin: 0 0 6px; }
        h1 { font-size: 22px; line-height: 1.25; margin: 0 0 14px; color: var(--nuphos-text); }
        .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 16px; }
        .metric { background: var(--nuphos-surface); border: 1px solid var(--nuphos-border); border-radius: 12px; padding: 10px 12px; }
        .metric .v { font-size: 20px; font-weight: 700; color: var(--nuphos-text); }
        .metric .l { font-size: 11px; color: var(--nuphos-text-secondary); margin-top: 2px; }
        .card { background: var(--nuphos-surface); border: 1px solid var(--nuphos-border); border-radius: 12px; padding: 12px 14px; margin-bottom: 10px; display: flex; justify-content: space-between; align-items: center; gap: 10px; }
        .title { font-size: 15px; font-weight: 600; color: var(--nuphos-text); }
        .meta { font-size: 12px; color: var(--nuphos-text-secondary); margin-top: 2px; }
        .pill { font-size: 12px; font-weight: 600; padding: 4px 10px; border-radius: 999px; background: var(--nuphos-subtle); border: 1px solid var(--nuphos-border); color: var(--nuphos-text); white-space: nowrap; }
      </style>
    </head>
    <body>
      <p class="kicker">Acme Demo · Engineering</p>
      <h1>Acme Demo Release Readiness</h1>
      <div class="grid">
        <div class="metric"><div class="v">99.98%</div><div class="l">Uptime</div></div>
        <div class="metric"><div class="v">3 / 3</div><div class="l">Checks</div></div>
        <div class="metric"><div class="v">v0.77</div><div class="l">Target</div></div>
      </div>
      <div id="items"></div>
      <script>
        function render(items) {
          var host = document.getElementById('items');
          host.innerHTML = '';
          (items || []).forEach(function(item) {
            var d = item.data || {};
            var row = document.createElement('div');
            row.className = 'card';
            var left = document.createElement('div');
            var title = document.createElement('div');
            title.className = 'title';
            title.textContent = d.label || 'Untitled';
            var meta = document.createElement('div');
            meta.className = 'meta';
            meta.textContent = 'Owner: ' + (d.owner || 'Team');
            left.appendChild(title);
            left.appendChild(meta);
            var pill = document.createElement('span');
            pill.className = 'pill';
            pill.textContent = d.status || 'Open';
            row.appendChild(left);
            row.appendChild(pill);
            host.appendChild(row);
          });
        }
        if (window.nuphos && window.nuphos.board) {
          window.nuphos.board.items.list().then(render);
          window.nuphos.board.onChange(render);
        }
      </script>
    </body>
    </html>
    """
}
