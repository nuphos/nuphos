import Foundation
import Testing
@testable import nuphos_ios

private func check(_ condition: Bool, _ message: String) {
    if !condition { Issue.record(Comment(rawValue: message)) }
}

/// The first Bot's manifest from the cloud tour (#7009): the import applies it under the name the
/// user picked, so the Bot's first turn, started at apply, introduces it by that name.
enum NubieOnboardingImportTests {
    @Test static func run() throws {
        let data = try NubieOnboardingImport.manifest(name: "Ada", locale: Locale(identifier: "en"), connectors: [])
        let root = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let bots = try #require(root["bots"] as? [[String: Any]])
        check(bots.count == 1, "The bundle holds one Bot, got \(bots.count)")
        let bot = try #require(bots.first)
        check(bot["name"] as? String == "Ada", "The Bot is imported under the picked name, got \(bot["name"] ?? "nil")")
        let instructions = try #require(bot["instructions"] as? String)
        check(!instructions.contains("Nubie the First"), "The instructions never name the template's Bot")
        check(instructions.hasPrefix("The user selected English during onboarding."), "The language note comes first")
        check(bot["greeting"] is String, "The greeting is added")
    }

    /// Reads only the bundled template, so it builds on commits before the import took a name.
    @Test static func templateNamesNoOne() throws {
        let url = try #require(Bundle.main.url(forResource: "NubieOnboarding", withExtension: "json"))
        let root = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let bot = try #require((root["bots"] as? [[String: Any]])?.first)
        let instructions = try #require(bot["instructions"] as? String)
        check(!instructions.contains("Nubie the First"), "The bundled template's instructions name its Bot \"Nubie the First\"")
    }
}
