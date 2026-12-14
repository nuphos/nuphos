#if targetEnvironment(simulator)
import XCTest
final class PanelTests: XCTestCase {
    @MainActor private func picker(_ app: XCUIApplication, mode: String = "", extra: [String] = []) -> XCUIElement {
        continueAfterFailure = false
        app.launchArguments = ["picker", mode] + extra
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

    // Inbox page (nuphos/nuphos#7000)
    // Page sync choices. `show:` lists the pages the phone offers.
    @MainActor private func show(_ app: XCUIApplication, _ code: String, persist: Bool = false, first: Bool = false) -> XCUIElement {
        picker(app, mode: "", extra: ["show:" + code] + (persist ? ["persist"] : []) + (first ? ["firstLaunch"] : []))
    }

    @MainActor func testSingleSectionHasNoPager() {
        let app = XCUIApplication()
        _ = show(app, "i")
        XCTAssertTrue(app.buttons["inbox-row-0"].waitForExistence(timeout: 3))
        XCTAssertFalse(page(app, "inbox").exists)
        app.terminate()
        _ = show(app, "b")
        XCTAssertTrue(app.buttons["畫家"].waitForExistence(timeout: 3))
        XCTAssertFalse(page(app, "bots").exists)
        XCTAssertFalse(app.buttons["inbox-row-0"].exists)
        app.terminate()
        _ = show(app, "g")
        XCTAssertTrue(app.buttons["群組，設計交流"].waitForExistence(timeout: 3))
        XCTAssertFalse(page(app, "groups").exists)
    }

    @MainActor func testTwoSections() {
        let app = XCUIApplication()
        var box = show(app, "ib")
        XCTAssertTrue(app.buttons["inbox-row-0"].waitForExistence(timeout: 3))
        XCTAssertEqual(page(app, "inbox").value as? String, "第 1 頁，共 2 頁")
        XCTAssertFalse(page(app, "groups").exists)
        capture(box, "37-InboxAndBots")
        box.swipeLeft(velocity: .slow)
        XCTAssertTrue(app.buttons["畫家"].waitForExistence(timeout: 3))
        XCTAssertEqual(page(app, "bots").value as? String, "第 2 頁，共 2 頁")
        capture(box, "38-InboxAndBotsBots")
        app.terminate()
        box = show(app, "ig")
        XCTAssertTrue(app.buttons["inbox-row-0"].waitForExistence(timeout: 3))
        XCTAssertFalse(page(app, "bots").exists)
        box.swipeLeft(velocity: .slow)
        XCTAssertTrue(app.buttons["群組，設計交流"].waitForExistence(timeout: 3))
        XCTAssertEqual(page(app, "groups").value as? String, "第 2 頁，共 2 頁")
        app.terminate()
        box = show(app, "bg")
        XCTAssertTrue(app.buttons["畫家"].waitForExistence(timeout: 3))
        XCTAssertEqual(page(app, "bots").value as? String, "第 1 頁，共 2 頁")
        XCTAssertFalse(page(app, "inbox").exists)
        box.swipeLeft(velocity: .slow)
        XCTAssertTrue(app.buttons["群組，設計交流"].waitForExistence(timeout: 3))
        XCTAssertEqual(page(app, "groups").value as? String, "第 2 頁，共 2 頁")
    }

    @MainActor func testAllThreeSections() {
        let app = XCUIApplication()
        let box = show(app, "ibg")
        XCTAssertTrue(app.buttons["inbox-row-0"].waitForExistence(timeout: 3))
        XCTAssertEqual(page(app, "inbox").value as? String, "第 1 頁，共 3 頁")
        capture(box, "39-AllThree")
        box.swipeLeft(velocity: .slow)
        XCTAssertTrue(app.buttons["畫家"].waitForExistence(timeout: 3))
        XCTAssertEqual(page(app, "bots").value as? String, "第 2 頁，共 3 頁")
        box.swipeLeft(velocity: .slow)
        XCTAssertTrue(app.buttons["群組，設計交流"].waitForExistence(timeout: 3))
        XCTAssertEqual(page(app, "groups").value as? String, "第 3 頁，共 3 頁")
    }

    @MainActor func testChangeWhileRunning() {
        let app = XCUIApplication()
        let box = show(app, "ibg", persist: true, first: true)
        XCTAssertTrue(app.buttons["inbox-row-0"].waitForExistence(timeout: 3))
        // Inbox goes off and Groups too: Bots stays, now without a pager.
        app.buttons["sections-b"].tap()
        XCTAssertTrue(app.buttons["畫家"].waitForExistence(timeout: 3))
        XCTAssertFalse(page(app, "bots").exists)
        XCTAssertFalse(app.buttons["inbox-row-0"].exists)
        capture(box, "40-BotsOnly")
        // All back: the page in use stays.
        app.buttons["sections-ibg"].tap()
        XCTAssertTrue(page(app, "bots").waitForExistence(timeout: 3))
        XCTAssertEqual(page(app, "bots").value as? String, "第 2 頁，共 3 頁")
        XCTAssertTrue(app.buttons["畫家"].isHittable)
        box.swipeLeft(velocity: .slow)
        XCTAssertTrue(app.buttons["群組，設計交流"].waitForExistence(timeout: 3))
        // Groups goes off while open: back to the first page left, the Inbox.
        app.buttons["sections-ib"].tap()
        XCTAssertTrue(app.buttons["inbox-row-0"].waitForExistence(timeout: 3))
        XCTAssertFalse(page(app, "groups").exists)
        XCTAssertEqual(page(app, "inbox").value as? String, "第 1 頁，共 2 頁")
        // Only Groups is left, and the page follows.
        app.buttons["sections-g"].tap()
        XCTAssertTrue(app.buttons["群組，設計交流"].waitForExistence(timeout: 3))
        XCTAssertFalse(page(app, "groups").exists)
    }

    @MainActor func testLastPageOnlyAmongOffered() {
        let app = XCUIApplication()
        var box = show(app, "ibg", persist: true, first: true)
        box.swipeLeft(velocity: .slow)
        XCTAssertTrue(app.buttons["畫家"].waitForExistence(timeout: 3))
        app.terminate()
        // Bots is not offered any more, so the first page that is, the Inbox.
        box = show(app, "ig", persist: true)
        XCTAssertTrue(app.buttons["inbox-row-0"].waitForExistence(timeout: 3))
        box.swipeLeft(velocity: .slow)
        XCTAssertTrue(app.buttons["群組，設計交流"].waitForExistence(timeout: 3))
        app.terminate()
        // Only Bots is offered: it is the page.
        _ = show(app, "b", persist: true)
        XCTAssertTrue(app.buttons["畫家"].waitForExistence(timeout: 3))
        app.terminate()
        // Groups is offered again and was the last one used.
        _ = show(app, "bg", persist: true)
        XCTAssertTrue(app.buttons["群組，設計交流"].waitForExistence(timeout: 3))
    }

    @MainActor func testFirstLaunchOpensInbox() {
        let app = XCUIApplication()
        let box = picker(app, mode: "switch", extra: ["persist", "firstLaunch", "inbox"])
        XCTAssertTrue(app.buttons["inbox-row-0"].waitForExistence(timeout: 3))
        XCTAssertEqual(page(app, "inbox").value as? String, "第 1 頁，共 3 頁")
        capture(box, "35-FirstLaunchInbox")
    }

    @MainActor func testRelaunchOpensLastPage() {
        let app = XCUIApplication()
        var box = picker(app, mode: "switch", extra: ["persist", "firstLaunch", "inbox"])
        box.swipeLeft(velocity: .slow)
        box.swipeLeft(velocity: .slow)
        XCTAssertTrue(app.buttons["群組，設計交流"].waitForExistence(timeout: 3))
        app.terminate()
        box = picker(app, mode: "switch", extra: ["persist", "inbox"])
        XCTAssertTrue(app.buttons["群組，設計交流"].waitForExistence(timeout: 3))
        XCTAssertEqual(page(app, "groups").value as? String, "第 3 頁，共 3 頁")
        capture(box, "36-RelaunchGroups")
        box.swipeRight(velocity: .slow)
        box.swipeRight(velocity: .slow)
        XCTAssertTrue(app.buttons["inbox-row-0"].waitForExistence(timeout: 3))
        app.terminate()
        _ = picker(app, mode: "switch", extra: ["persist", "inbox"])
        XCTAssertTrue(app.buttons["inbox-row-0"].waitForExistence(timeout: 3))
    }

    @MainActor func testReturnFromChatKeepsInboxPage() {
        let app = XCUIApplication()
        let box = picker(app, mode: "switch", extra: ["persist", "firstLaunch", "inbox"])
        XCTAssertTrue(app.buttons["inbox-row-0"].waitForExistence(timeout: 3))
        box.swipeLeft(velocity: .slow)
        XCTAssertTrue(app.buttons["畫家"].waitForExistence(timeout: 3))
        app.buttons["畫家"].tap()
        XCTAssertTrue(app.staticTexts["畫家-calls-1"].waitForExistence(timeout: 3))
        app.buttons["return"].tap()
        XCTAssertTrue(app.buttons["畫家"].waitForExistence(timeout: 3))
        XCTAssertEqual(page(app, "bots").value as? String, "第 2 頁，共 3 頁")
    }

    /// The title and count of the Inbox page stay whole on the 40 mm and 44 mm watch, at a large text size and with
    /// a count over 99. The left edge of the clock sits 63 pt in from the right.
    @MainActor func testInboxHeaderFits() {
        let cases: [(size: String, width: CGFloat, waiting: Int, type: String)] = [
            ("162x197", 162, 3, "large"), ("162x197", 162, 150, "large"), ("162x197", 162, 150, "accessibility3"),
            ("184x224", 184, 150, "xxxLarge"), ("184x224", 184, 7, "large"),
        ]
        for item in cases {
            let app = XCUIApplication()
            continueAfterFailure = false
            app.launchArguments = ["picker", "inbox", "persist", "firstLaunch", "size:" + item.size, "waiting:\(item.waiting)", "type:" + item.type]
            app.launch()
            let box = app.descendants(matching: .any).matching(identifier: "picker").firstMatch
            XCTAssertTrue(box.waitForExistence(timeout: 6))
            XCTAssertEqual(box.frame.width, item.width, accuracy: 1)
            let title = app.descendants(matching: .any).matching(identifier: "inbox-title").firstMatch
            let badge = app.descendants(matching: .any).matching(identifier: "inbox-badge").firstMatch
            _ = badge.waitForExistence(timeout: 3)
            capture(box, "22-InboxHeader-\(item.size)-\(item.waiting)-\(item.type)")
            XCTAssertTrue(title.exists)
            XCTAssertTrue(badge.exists)
            XCTAssertLessThanOrEqual(title.frame.maxX, badge.frame.minX, "title and count overlap")
            XCTAssertLessThanOrEqual(badge.frame.maxX, box.frame.maxX - 63 + 1, "count reaches the clock")
            XCTAssertGreaterThanOrEqual(title.frame.minX, box.frame.minX)
            XCTAssertGreaterThanOrEqual(title.frame.width, 28, "title is squeezed")
            XCTAssertGreaterThanOrEqual(badge.frame.width, 20, "count is squeezed")
            app.terminate()
        }
    }

    @MainActor func testInboxBetweenBotsAndGroups() {
        let app = XCUIApplication()
        let box = picker(app, mode: "inbox")
        // Bots stays the default page, with the Inbox one swipe to the right.
        XCTAssertEqual(page(app, "bots").value as? String, "第 2 頁，共 3 頁")
        XCTAssertTrue(app.buttons["畫家"].isHittable)
        box.swipeRight(velocity: .slow)
        XCTAssertTrue(app.buttons["inbox-row-0"].waitForExistence(timeout: 3))
        XCTAssertEqual(page(app, "inbox").value as? String, "第 1 頁，共 3 頁")
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "inbox-badge").firstMatch.exists)
        capture(box, "21-Inbox")
        box.swipeLeft(velocity: .slow)
        XCTAssertTrue(app.buttons["畫家"].waitForExistence(timeout: 3))
        box.swipeLeft(velocity: .slow)
        XCTAssertTrue(app.buttons["群組，設計交流"].waitForExistence(timeout: 3))
    }

    @MainActor func testInboxRowOpens() {
        let app = XCUIApplication()
        let box = picker(app, mode: "inbox")
        box.swipeRight(velocity: .slow)
        let row = app.buttons["inbox-row-1"]
        XCTAssertTrue(row.waitForExistence(timeout: 3))
        row.tap()
        XCTAssertTrue(app.staticTexts["open-新頁面要叫什麼名稱？-calls-0"].waitForExistence(timeout: 3))
    }

    @MainActor func testInboxEmptyAndError() {
        var app = XCUIApplication()
        var box = picker(app, mode: "inboxEmpty")
        box.swipeRight(velocity: .slow)
        XCTAssertTrue(app.staticTexts["沒有待處理的問題"].waitForExistence(timeout: 3))
        capture(box, "22-InboxEmpty")
        app.terminate()
        app = XCUIApplication()
        box = picker(app, mode: "inboxError")
        box.swipeRight(velocity: .slow)
        XCTAssertTrue(app.staticTexts["暫時無法更新。"].waitForExistence(timeout: 3))
        capture(box, "23-InboxError")
    }

    @MainActor private func detail(_ app: XCUIApplication, _ mode: String) -> XCUIElement {
        continueAfterFailure = false
        app.launchArguments = [mode]
        app.launch()
        let box = app.descendants(matching: .any).matching(identifier: "detail").firstMatch
        XCTAssertTrue(box.waitForExistence(timeout: 6))
        return box
    }

    @MainActor func testDetailChoiceNeedsPickThenSendsOnce() {
        let app = XCUIApplication()
        let box = detail(app, "detailChoice")
        XCTAssertFalse(app.buttons["sendMessage"].isEnabled)
        capture(box, "24-DetailChoice")
        app.buttons["inbox-option-1"].tap()
        XCTAssertEqual(app.buttons["inbox-option-1"].value as? String, "已勾選")
        capture(box, "25-DetailPicked")
        XCTAssertTrue(app.buttons["sendMessage"].isEnabled)
        app.buttons["sendMessage"].tap()
        XCTAssertTrue(app.staticTexts["inbox-choose1-calls-1"].waitForExistence(timeout: 3))
    }

    @MainActor func testDetailSnoozeAndDismissNeedsConfirm() {
        var app = XCUIApplication()
        _ = detail(app, "detailChoice")
        app.buttons["inbox-snooze-hour"].tap()
        XCTAssertTrue(app.staticTexts["inbox-snooze-hour-calls-1"].waitForExistence(timeout: 3))
        app.terminate()
        app = XCUIApplication()
        let box = detail(app, "detailChoice")
        app.buttons["inbox-dismiss"].tap()
        XCTAssertTrue(app.buttons["inbox-dismiss-confirm"].waitForExistence(timeout: 2))
        capture(box, "26-DismissConfirm")
        app.buttons["inbox-dismiss-cancel"].tap()
        XCTAssertTrue(app.buttons["inbox-dismiss"].waitForExistence(timeout: 2))
        XCTAssertFalse(app.staticTexts["inbox-dismiss-calls-1"].exists)
        app.buttons["inbox-dismiss"].tap()
        app.buttons["inbox-dismiss-confirm"].tap()
        XCTAssertTrue(app.staticTexts["inbox-dismiss-calls-1"].waitForExistence(timeout: 3))
    }

    @MainActor func testDetailTextShowsPreviewBeforeSend() {
        let app = XCUIApplication()
        let box = detail(app, "detailText")
        XCTAssertFalse(app.buttons["sendMessage"].exists)
        capture(box, "27-DetailText")
        let field = app.textFields["inbox-compose"]
        XCTAssertTrue(field.waitForExistence(timeout: 3))
        field.tap()
        field.typeText("好的\n")
        XCTAssertTrue(app.buttons["sendMessage"].waitForExistence(timeout: 3))
        capture(box, "28-DetailPreview")
        app.buttons["sendMessage"].tap()
        XCTAssertTrue(app.staticTexts["inbox-text-好的-calls-1"].waitForExistence(timeout: 3))
    }

    @MainActor func testDetailUnsupportedExplainsAndOffersLater() {
        let app = XCUIApplication()
        let box = detail(app, "detailUnsupported")
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "inbox-unsupported").firstMatch.exists)
        XCTAssertTrue(app.staticTexts["這題需要輸入機密或憑證，為了安全不能在手錶上回答。"].exists)
        XCTAssertFalse(app.buttons["sendMessage"].exists)
        XCTAssertFalse(app.staticTexts["在 iPhone 開啟"].exists)
        XCTAssertTrue(app.buttons["inbox-snooze-hour"].exists)
        XCTAssertTrue(app.buttons["inbox-dismiss"].exists)
        capture(box, "29-DetailUnsupported")
    }

    @MainActor func testDetailChoiceOtherWordsShowsPreview() {
        let app = XCUIApplication()
        let box = detail(app, "detailChoice")
        let field = app.textFields["inbox-other"]
        XCTAssertTrue(field.waitForExistence(timeout: 3))
        field.tap()
        field.typeText("橘色\n")
        XCTAssertTrue(app.buttons["sendMessage"].waitForExistence(timeout: 3))
        capture(box, "30-DetailChoiceOther")
        app.buttons["sendMessage"].tap()
        XCTAssertTrue(app.staticTexts["inbox-text-橘色-calls-1"].waitForExistence(timeout: 3))
    }

    @MainActor func testDetailFormStepsThroughQuestions() {
        let app = XCUIApplication()
        let box = detail(app, "detailForm")
        XCTAssertEqual(app.staticTexts["inbox-step"].label, "第 1 / 2 題")
        XCTAssertFalse(app.buttons["inbox-next"].isEnabled)
        XCTAssertFalse(app.buttons["inbox-prev"].exists)
        capture(box, "31-DetailForm1")
        app.buttons["inbox-option-1"].tap()
        XCTAssertTrue(app.buttons["inbox-next"].isEnabled)
        app.buttons["inbox-next"].tap()
        XCTAssertEqual(app.staticTexts["inbox-step"].label, "第 2 / 2 題")
        XCTAssertFalse(app.buttons["sendMessage"].isEnabled)
        app.buttons["inbox-option-0"].tap()
        app.buttons["inbox-option-1"].tap()
        capture(box, "32-DetailForm2")
        XCTAssertTrue(app.buttons["sendMessage"].isEnabled)
        app.buttons["inbox-prev"].tap()
        XCTAssertEqual(app.buttons["inbox-option-1"].value as? String, "已勾選")
        app.buttons["inbox-next"].tap()
        XCTAssertEqual(app.buttons["inbox-option-1"].value as? String, "已勾選")
        app.buttons["sendMessage"].tap()
        XCTAssertTrue(app.staticTexts["inbox-form-p1|p0,1-calls-1"].waitForExistence(timeout: 3))
    }

    @MainActor func testDetailMultiSelectSendsEveryPick() {
        let app = XCUIApplication()
        let box = detail(app, "detailMulti")
        XCTAssertFalse(app.buttons["sendMessage"].isEnabled)
        app.buttons["inbox-option-0"].tap()
        app.buttons["inbox-option-2"].tap()
        app.buttons["inbox-option-0"].tap()
        app.buttons["inbox-option-1"].tap()
        capture(box, "33-DetailMulti")
        app.buttons["sendMessage"].tap()
        XCTAssertTrue(app.staticTexts["inbox-form-p1,2-calls-1"].waitForExistence(timeout: 3))
    }

    @MainActor func testDetailApprovalShowsSummaryAndDecides() {
        var app = XCUIApplication()
        let box = detail(app, "detailApproval")
        XCTAssertTrue(app.staticTexts["inbox-body"].exists)
        XCTAssertTrue(app.buttons["inbox-approve"].exists)
        XCTAssertTrue(app.buttons["inbox-reject"].exists)
        capture(box, "34-DetailApproval")
        app.buttons["inbox-approve"].tap()
        XCTAssertTrue(app.staticTexts["inbox-approve-calls-1"].waitForExistence(timeout: 3))
        app.terminate()
        app = XCUIApplication()
        _ = detail(app, "detailApproval")
        app.buttons["inbox-reject"].tap()
        XCTAssertTrue(app.staticTexts["inbox-reject-calls-1"].waitForExistence(timeout: 3))
    }

    @MainActor private func link(_ state: String, extra: [String] = []) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["link:" + state] + extra
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "watch.link." + state).firstMatch.waitForExistence(timeout: 6))
        return app
    }

    @MainActor private func shoot(_ app: XCUIApplication, _ label: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = label
        shot.lifetime = .keepAlways
        add(shot)
    }

    @MainActor func testLinkDecisionCoversAllCombinations() {
        let app = XCUIApplication()
        app.launchArguments = ["linkLogic"]
        app.launch()
        XCTAssertTrue(app.staticTexts["logic-ok"].waitForExistence(timeout: 6))
    }

    @MainActor func testLinkUnsupportedHasNoButtons() {
        let app = link("unsupported")
        XCTAssertTrue(app.staticTexts["watch.linkHint"].exists)
        XCTAssertFalse(app.buttons["watch.openWatchApp"].exists)
        XCTAssertFalse(app.buttons["watch.recheck"].exists)
        shoot(app, "40-LinkUnsupported")
    }

    @MainActor func testLinkNotPairedOffersBoth() {
        let app = link("notPaired")
        XCTAssertTrue(app.buttons["watch.openWatchApp"].exists)
        app.buttons["watch.openWatchApp"].tap()
        app.buttons["watch.recheck"].tap()
        XCTAssertTrue(app.staticTexts["rechecks-1-opens-1"].waitForExistence(timeout: 3))
        shoot(app, "41-LinkNotPaired")
    }

    @MainActor func testLinkNotInstalledOffersBoth() {
        let app = link("notInstalled")
        XCTAssertTrue(app.buttons["watch.openWatchApp"].exists)
        XCTAssertTrue(app.buttons["watch.recheck"].exists)
        shoot(app, "42-LinkNotInstalled")
    }

    @MainActor func testLinkOpenButtonHiddenWhenUnavailable() {
        let app = link("notInstalled", extra: ["noOpen"])
        XCTAssertFalse(app.buttons["watch.openWatchApp"].exists)
        XCTAssertTrue(app.buttons["watch.recheck"].exists)
    }

    @MainActor func testLinkUnreachableOnlyRechecks() {
        let app = link("unreachable")
        XCTAssertFalse(app.buttons["watch.openWatchApp"].exists)
        XCTAssertTrue(app.buttons["watch.recheck"].exists)
        shoot(app, "43-LinkUnreachable")
    }

    @MainActor func testLinkReadyHasNoButtons() {
        let app = link("ready")
        XCTAssertFalse(app.buttons["watch.openWatchApp"].exists)
        XCTAssertFalse(app.buttons["watch.recheck"].exists)
        shoot(app, "44-LinkReady")
    }

    @MainActor func testLinkChecking() {
        let app = link("checking")
        XCTAssertTrue(app.buttons["watch.recheck"].exists)
        XCTAssertFalse(app.buttons["watch.openWatchApp"].exists)
    }

    @MainActor func testGroupIconRules() {
        let app = XCUIApplication()
        app.launchArguments = ["iconLogic"]
        app.launch()
        XCTAssertTrue(app.staticTexts["icons-ok"].waitForExistence(timeout: 6))
    }

    @MainActor func testGroupIconsByRule() {
        let app = XCUIApplication()
        let box = picker(app, mode: "show:g", extra: ["groupFaces"])
        let names = ["照片群", "單一成員", "兩人群", "三人群", "沒有成員"]
        XCTAssertTrue(app.buttons["群組，" + names[0]].waitForExistence(timeout: 3))
        capture(box, "50-GroupPhoto")
        for (index, name) in names.dropFirst().enumerated() {
            box.swipeUp(velocity: .slow)
            XCTAssertTrue(app.buttons["群組，" + name].waitForExistence(timeout: 3))
            capture(box, "5\(index + 1)-Group-" + name)
        }
    }

    @MainActor private func toggles(_ extra: [String]) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["toggles"] + extra
        app.launch()
        XCTAssertTrue(app.switches["Inbox"].waitForExistence(timeout: 6))
        return app
    }

    @MainActor func testToggleColoursLightAndDark() {
        for (style, name) in [("Light", "L"), ("Dark", "D")] {
            for (tint, label) in [([], "Accent"), (["tinted"], "Tinted")] {
                let app = toggles(["-AppleInterfaceStyle", style] + tint)
                shoot(app, "6\(name)-Toggles\(style)-\(label)")
                app.terminate()
            }
        }
    }
}
#endif
