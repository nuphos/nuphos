import XCTest

extension XCUIApplication {
    /// Opens the composer's settings popover, then the row of one setting.
    func openComposerSetting(_ row: String) {
        let chip = buttons["Composer settings"]
        XCTAssertTrue(chip.waitForExistence(timeout: 10), "The composer has no settings button")
        chip.tap()
        let setting = buttons["composer.setting.\(row)"]
        XCTAssertTrue(setting.waitForExistence(timeout: 5), "The composer settings have no \(row)")
        setting.tap()
    }
}
