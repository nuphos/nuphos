#if targetEnvironment(simulator)
import XCTest
final class PanelTests: XCTestCase {
    @MainActor private func picker(_ app: XCUIApplication, mode: String = "") -> XCUIElement {
        continueAfterFailure = false
        app.launchArguments = ["picker", mode]
        app.launch()
        let box = app.descendants(matching: .any).matching(identifier: "picker").firstMatch
        XCTAssertTrue(box.waitForExistence(timeout: 6))
        XCTAssertEqual(box.frame.width, 162, accuracy: 1)
        XCTAssertEqual(box.frame.height, 197, accuracy: 1)
        XCTAssertFalse(app.staticTexts["正式"].exists)
        XCTAssertFalse(app.staticTexts["1/6"].exists)
        return box
    }

    @MainActor private func capture(_ box: XCUIElement, _ label: String) {
        let shot = XCTAttachment(screenshot: box.screenshot())
        shot.name = label
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// The portrait (picture and name) is the same size whether or not a pager and its page dots sit below it.
    @MainActor func testPortraitSizeIgnoresPageDots() {
        continueAfterFailure = false
        for size in ["162x197"] {
            var faces: [CGSize] = []
            for mode in ["", "switch"] {
                let app = XCUIApplication()
                app.launchArguments = ["picker", mode, "dots"] + []
                app.launch()
                let face = app.descendants(matching: .any).matching(identifier: "portrait-face").firstMatch
                XCTAssertTrue(face.waitForExistence(timeout: 6), "\(size) \(mode)")
                faces.append(face.frame.size)
                let shot = XCTAttachment(screenshot: app.screenshot())
                shot.name = "23-PortraitSize-\(size)-" + (mode.isEmpty ? "single" : "pager")
                shot.lifetime = .keepAlways
                add(shot)
                app.terminate()
            }
            XCTAssertEqual(faces[0].width, faces[1].width, accuracy: 0.5, "width at \(size)")
            XCTAssertEqual(faces[0].height, faces[1].height, accuracy: 0.5, "height at \(size)")
        }
    }

    @MainActor func testPagingPortrait() {
        let app = XCUIApplication()
        let box = picker(app)
        XCTAssertTrue(app.buttons["畫家"].isHittable)
        capture(box, "01-First")
        box.swipeUp(velocity: .slow)
        let next = app.buttons["音樂家"]
        XCTAssertTrue(next.waitForExistence(timeout: 3))
        XCTAssertTrue(next.isHittable)
        XCTAssertEqual(next.value as? String, "第 2 位，共 6 位")
        capture(box, "02-Second")
        next.tap()
        XCTAssertTrue(app.staticTexts["音樂家-calls-1"].waitForExistence(timeout: 3))
    }

    @MainActor private func page(_ app: XCUIApplication, _ name: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: "page-" + name).firstMatch
    }

    @MainActor func testSwipePages() {
        let app = XCUIApplication()
        let box = picker(app, mode: "switch")
        XCTAssertEqual(page(app, "bots").value as? String, "第 1 頁，共 2 頁")
        XCTAssertTrue(app.buttons["畫家"].isHittable)
        // The last portrait is a portrait, not a switch button.
        box.swipeUp(velocity: .slow)
        XCTAssertTrue(app.buttons["音樂家"].isHittable)
        capture(box, "11-LastBot")
        box.swipeLeft(velocity: .slow)
        XCTAssertTrue(app.buttons["群組，設計交流"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.buttons["群組，設計交流"].isHittable)
        XCTAssertEqual(page(app, "groups").value as? String, "第 2 頁，共 2 頁")
        capture(box, "13-FirstGroup")
        box.swipeUp(velocity: .slow)
        XCTAssertTrue(app.buttons["群組，產品討論"].isHittable)
        box.swipeRight(velocity: .slow)
        XCTAssertTrue(app.buttons["音樂家"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.buttons["音樂家"].isHittable)
        capture(box, "12-BackToBots")
    }

    @MainActor func testReturnToSamePage() {
        let app = XCUIApplication()
        let box = picker(app, mode: "switch")
        box.swipeLeft(velocity: .slow)
        box.swipeUp(velocity: .slow)
        XCTAssertTrue(app.buttons["群組，產品討論"].isHittable)
        app.buttons["群組，產品討論"].tap()
        XCTAssertTrue(app.staticTexts["產品討論-calls-1"].waitForExistence(timeout: 3))
        app.buttons["return"].tap()
        // Same page, same portrait.
        XCTAssertTrue(app.buttons["群組，產品討論"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.buttons["群組，產品討論"].isHittable)
        box.swipeRight(velocity: .slow)
        XCTAssertTrue(app.buttons["畫家"].waitForExistence(timeout: 3))
        app.buttons["畫家"].tap()
        XCTAssertTrue(app.staticTexts["畫家-calls-2"].waitForExistence(timeout: 3))
    }

    @MainActor func testNoGroupsPageWhenOff() {
        let app = XCUIApplication()
        let box = picker(app)
        XCTAssertFalse(page(app, "groups").exists)
        box.swipeLeft(velocity: .slow)
        // Nothing to swipe to: no pager appears and the Bots portraits stay.
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label != ''")).firstMatch.exists)
        XCTAssertFalse(app.staticTexts["目前沒有群組聊天"].exists)
        XCTAssertFalse(page(app, "bots").exists)
        XCTAssertFalse(page(app, "groups").exists)
    }

    @MainActor func testEmptyGroups() {
        let app = XCUIApplication()
        let box = picker(app, mode: "empty")
        box.swipeLeft(velocity: .slow)
        XCTAssertTrue(app.staticTexts["目前沒有群組聊天"].waitForExistence(timeout: 3))
        capture(box, "15-Empty")
        box.swipeRight(velocity: .slow)
        XCTAssertTrue(app.buttons["音樂家"].isHittable || app.buttons["畫家"].isHittable)
        app.buttons["畫家"].tap()
        XCTAssertTrue(app.staticTexts["畫家-calls-1"].waitForExistence(timeout: 3))
    }

    @MainActor func testLoadingKeepsPortrait() {
        let app = XCUIApplication()
        let box = picker(app, mode: "loading")
        let portrait = app.buttons["畫家"]
        XCTAssertTrue(portrait.waitForExistence(timeout: 4))
        XCTAssertFalse(portrait.isEnabled)
        XCTAssertEqual(portrait.value as? String, "載入中")
        capture(box, "10-Loading")
        box.swipeUp(velocity: .slow)
        XCTAssertTrue(portrait.isHittable)
        XCTAssertFalse(app.buttons["音樂家"].isHittable)
    }

    @MainActor func testOnePortrait() {
        let app = XCUIApplication()
        let box = picker(app, mode: "one")
        capture(box, "03-Single")
        box.swipeUp(velocity: .slow)
        app.buttons["畫家"].tap()
        XCTAssertTrue(app.staticTexts["畫家-calls-1"].waitForExistence(timeout: 3))
    }

    @MainActor func testWindowedPortrait() {
        let app = XCUIApplication()
        let box = picker(app, mode: "many")
        capture(box, "07-Window")
        XCTAssertTrue(app.buttons["測試八"].isHittable)
        box.swipeUp(velocity: .slow)
        let last = app.buttons["測試九"]
        XCTAssertTrue(last.isHittable)
        XCTAssertEqual(last.value as? String, "第 9 位，共 9 位")
        last.tap()
        XCTAssertTrue(app.staticTexts["測試九-calls-1"].waitForExistence(timeout: 3))
    }

    @MainActor func testReducedMotion() {
        let app = XCUIApplication()
        let box = picker(app, mode: "reduced")
        capture(box, "08-Reduced")
        box.swipeUp(velocity: .slow)
        capture(box, "09-ReducedSecond")
        app.buttons["音樂家"].tap()
        XCTAssertTrue(app.staticTexts["音樂家-calls-1"].waitForExistence(timeout: 3))
    }

    @MainActor func testLastPortrait() {
        let app = XCUIApplication()
        let box = picker(app)
        for i in 1...5 {
            box.swipeUp(velocity: .slow)
            if i == 3 { capture(box, "04-Long") }
            if i == 4 { capture(box, "05-Initial") }
        }
        capture(box, "06-Last")
        XCTAssertTrue(app.buttons["飛行員"].isHittable)
        box.swipeDown(velocity: .slow)
        app.buttons["測試"].tap()
        XCTAssertTrue(app.staticTexts["測試-calls-1"].waitForExistence(timeout: 3))
    }

    @MainActor private func tap(_ key: String, _ app: XCUIApplication, _ number: Int = 0) {
        let button = app.buttons.matching(identifier:key).element(boundBy:number)
        XCTAssertTrue(button.waitForExistence(timeout:5))
        let scroll = app.scrollViews.firstMatch
        for _ in 0..<22 {
            let center = CGPoint(x:button.frame.midX, y:button.frame.midY)
            if button.isHittable && scroll.frame.insetBy(dx:0,dy:4).contains(center) { break }
            let delta = scroll.frame.midY - center.y
            let start = scroll.coordinate(withNormalizedOffset:CGVector(dx:0.48,dy:delta < 0 ? 0.84 : 0.16))
            let gap = max(-80.0,min(80.0,delta))
            let end = start.withOffset(CGVector(dx:0,dy:gap))
            start.press(forDuration:0.08,thenDragTo:end,withVelocity:.slow,thenHoldForDuration:0.19)
        }
        XCTAssertTrue(button.isHittable)
        button.tap()
    }
    @MainActor func testInlineSelectAndSendOnce() {
        continueAfterFailure = false
        for single in [false,true] {
            let app = XCUIApplication()
            if single { app.launchArguments = ["single"] }
            app.launch()
            let send = app.buttons["sendPreference"]
            XCTAssertTrue(send.waitForExistence(timeout:7))
            XCTAssertFalse(send.isEnabled)
            XCTAssertFalse(app.buttons["reviewPreference"].exists)
            tap("option-0",app)
            XCTAssertTrue(send.isEnabled)
            tap("option-0",app)
            XCTAssertFalse(send.isEnabled)
            tap("option-0",app)
            tap("option-1",app)
            XCTAssertEqual(send.value as? String,single ? "已選 1 項" : "已選 2 項")
            if !single { tap("option-1",app) }
            tap("option-2",app)
            tap("sendPreference",app)
            XCTAssertTrue(app.staticTexts[single ? "checked-2-calls-1" : "checked-02-calls-1"].waitForExistence(timeout:3))
            app.terminate()
        }
    }
    @MainActor func testAnswerSecondKeepFirst() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["pair"]
        app.launch()
        tap("option-0",app)
        XCTAssertEqual(app.buttons.matching(identifier:"sendPreference").count, 2)
        tap("option-2",app,1)
        tap("sendPreference",app,1)
        XCTAssertTrue(app.buttons["back"].label.contains("測試通過"))
        XCTAssertEqual(app.buttons.matching(identifier:"sendPreference").count,1)
        tap("sendPreference",app)
        XCTAssertTrue(app.staticTexts["checked-0-calls-2"].waitForExistence(timeout:4))
    }
    @MainActor func testConversationTitle() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let name = app.staticTexts["設計助手"]
        XCTAssertTrue(name.waitForExistence(timeout: 6))
        XCTAssertEqual(name.label, "設計助手")
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "正式")).firstMatch.exists)
        app.terminate()
        app.launchArguments = ["inactive"]
        app.launch()
        XCTAssertTrue(app.staticTexts["Nuphos"].waitForExistence(timeout: 6))
        XCTAssertFalse(name.exists)
    }

    @MainActor func testBackDoesNotSubmit() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        tap("option-0",app)
        app.buttons["back"].tap()
        XCTAssertTrue(app.staticTexts["back-calls-0"].waitForExistence(timeout:3))
    }
    @MainActor func testGroupDraft() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["groupDraft"]
        app.launch()
        let action = app.buttons["sendMessage"]
        XCTAssertTrue(action.waitForExistence(timeout: 6))
        XCTAssertTrue(action.isHittable)
        XCTAssertEqual(action.label, "傳到群組，設計交流")
        XCTAssertGreaterThanOrEqual(action.frame.width, 60)
        capture(app.descendants(matching:.any).matching(identifier:"draftPanel").firstMatch, "16-GroupDraft")
        action.tap()
        XCTAssertTrue(app.staticTexts["sent-calls-1"].waitForExistence(timeout: 3))
    }

    @MainActor func testDraftSendOnce() {
        let app = XCUIApplication()
        app.launchArguments = ["draft"]
        app.launch()
        let button = app.buttons["sendMessage"]
        XCTAssertTrue(button.waitForExistence(timeout:6))
        XCTAssertTrue(button.label.contains("測試"))
        XCTAssertTrue(button.isHittable)
        XCTAssertGreaterThanOrEqual(button.frame.width,40)
        button.tap()
        XCTAssertTrue(app.staticTexts["sent-calls-1"].waitForExistence(timeout:3))
    }
}
#endif
