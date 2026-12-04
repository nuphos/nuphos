import XCTest

/// A video sent in a Bot's chat shows its first frame while it uploads, not a
/// file icon, and its post never shows without it once the chat has it. The
/// upload and the read of the posted files are slowed, so each shows on screen.
/// Offline fixture with made-up chats; the preview transport reads it on every request.
final class ChannelVideoUploadUITests: XCTestCase {
    private static let team = "64b5f1c2e4b0a1d2c3e4f5a6"
    private static let chat = "agent/conversations/chat-bot-trip"

    func testASentVideoShowsItsFrameAndNeverDropsOut() throws {
        let fixtures = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures")
        let live = fixtures.appending(path: "channel-video-upload-live.json")
        let sent = FileManager.default.temporaryDirectory.appending(path: "channel-video-upload-requests.log")
        try? FileManager.default.removeItem(at: sent)
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(
            with: Data(contentsOf: fixtures.appending(path: "bot-header-responses.json"))) as? [String: Any])
        responses["POST /teams/\(Self.team)/file-transfers"] = ["status": 200, "body": [
            "groupId": "g-vid", "files": [["relPath": "1-Video.mp4", "uploadUrl": "https://api.preview.invalid/upload/1-Video.mp4"]]]]
        responses["PUT /upload/1-Video.mp4"] = ["status": 200, "body": [:], "delayMs": 4000]
        responses["POST /teams/\(Self.team)/file-transfers/g-vid/finalize"] = ["status": 200, "body": ["status": "ready"]]
        responses["GET /\(Self.chat)/attachments/g-vid"] = ["status": 200, "delayMs": 3000, "body": [
            "groupId": "g-vid", "createdAt": "2026-11-08T09:40:00.000Z", "expiresAt": "2027-12-31T00:00:00.000Z",
            "files": [["id": "f-vid", "fileName": "Video.mp4", "contentType": "video/mp4", "status": "ready",
                       "downloadUrl": "file://$FIXTURE_DIR/media/clip.mp4"]]]]
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }

        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path, "NUPHOS_PREVIEW_REQUESTS": sent.path,
                                 "NUPHOS_PREVIEW_VIDEO": fixtures.appending(path: "media/clip.mp4").path]
        app.launch()
        let row = app.staticTexts["Trip planner"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15), "The Bots page does not list Trip planner")
        row.tap()
        XCTAssertTrue(app.collectionViews["chat.transcript"].cells.firstMatch.waitForExistence(timeout: 15), "Trip planner did not load")
        let send = app.buttons["Send"].firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 10), "The composer has no Send button")
        XCTAssertFalse(app.staticTexts["MP4"].exists, "The composer shows the video as a file icon")
        send.tap()

        let progress = app.descendants(matching: .any)["upload.progress"].firstMatch
        XCTAssertTrue(progress.waitForExistence(timeout: 10), "A sending post shows no upload progress bar")
        XCTAssertFalse(app.staticTexts["MP4"].exists, "The sending post shows the video as a file icon")
        add(shot(app, "video-sending"))

        // The chat stores the post once it is sent.
        let id = try XCTUnwrap(postId(in: sent, within: 20), "The post was never sent")
        try store(id, in: &responses, live: live)

        // From here the post shows its video at every look: first as it was sent, then as posted.
        let posted = app.buttons["Open Video.mp4"].firstMatch
        let start = Date()
        while !posted.exists, Date().timeIntervalSince(start) < 20 {
            if !progress.exists, !posted.exists {
                add(shot(app, "video-dropped-out"))
                return XCTFail("The post showed without its video")
            }
            usleep(50_000)
        }
        XCTAssertTrue(posted.exists, "The posted video never showed")
        add(shot(app, "video-posted"))
    }

    /// The id the app sent its post with, from the request log.
    private func postId(in log: URL, within seconds: TimeInterval) -> String? {
        let start = Date()
        while Date().timeIntervalSince(start) < seconds {
            let lines = (try? String(contentsOf: log, encoding: .utf8))?.split(separator: "\n") ?? []
            for line in lines where line.contains("channel-messages") {
                let json = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
                if let id = (json?["body"] as? [String: Any])?["id"] as? String { return id }
            }
            usleep(100_000)
        }
        return nil
    }

    /// The chat as it reads once the post is stored: the text and the video's group.
    private func store(_ id: String, in responses: inout [String: Any], live: URL) throws {
        var detail = try XCTUnwrap(responses["GET /\(Self.chat)"] as? [String: Any])
        var body = try XCTUnwrap(detail["body"] as? [String: Any])
        var messages = try XCTUnwrap(body["messages"] as? [[String: Any]])
        let at = "2026-11-08T09:40:00.000Z"
        messages.append(["id": id, "role": "user", "createdAt": at,
                         "parts": [["type": "transfer-upload", "groupId": "g-vid", "status": "ready",
                                    "files": [["fileName": "Video.mp4", "size": 25916, "status": "ready"]]]],
                         "metadata": ["version": 1, "sentAt": at,
                                      "sender": ["type": "user", "id": "507f1f77bcf86cd799439011", "displayName": "Preview User"]]])
        body["messages"] = messages
        body["messageCount"] = messages.count
        body["transcriptUpdatedAt"] = at
        body["activitySeq"] = 16
        body["readSeq"] = 16
        detail["body"] = body
        responses["GET /\(Self.chat)"] = detail
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }

    private func shot(_ app: XCUIApplication, _ name: String) -> XCTAttachment {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        return shot
    }
}
