import Foundation
import SwiftUI
import Testing
@testable import nuphos_ios

enum BotAvatarTests {
    private static func sharedPreferenceSurvivesLegacyConflicts() {
        let prefix = "ai.nuphos.avatar-tests." + UUID().uuidString
        let legacyName = prefix + ".legacy", sharedName = prefix + ".shared"
        let legacy = UserDefaults(suiteName: legacyName)!, shared = UserDefaults(suiteName: sharedName)!
        defer {
            legacy.removePersistentDomain(forName: legacyName)
            shared.removePersistentDomain(forName: sharedName)
        }
        legacy.set(true, forKey: BotAvatars.enabledKey)
        let store = BotAvatars.migratedDefaults(legacy: legacy, shared: shared)
        #expect(store === shared && shared.bool(forKey: BotAvatars.enabledKey))
        // Account switches off after migration; stale standard defaults must not win.
        shared.set(false, forKey: BotAvatars.enabledKey)
        _ = BotAvatars.migratedDefaults(legacy: legacy, shared: shared)
        let off = AppStorage(wrappedValue: true, BotAvatars.enabledKey, store: store)
        #expect(!off.wrappedValue && legacy.bool(forKey: BotAvatars.enabledKey))
        // Switching back on must also ignore a conflicting legacy false.
        legacy.set(false, forKey: BotAvatars.enabledKey)
        shared.set(true, forKey: BotAvatars.enabledKey)
        _ = BotAvatars.migratedDefaults(legacy: legacy, shared: shared)
        let on = AppStorage(wrappedValue: true, BotAvatars.enabledKey, store: store)
        #expect(on.wrappedValue && !legacy.bool(forKey: BotAvatars.enabledKey))
        print("Shared avatar preference migration and conflicting legacy toggles passed")
    }

    /// A Bot's background is learned with its face and gone with it (#3504). AvatarBackgroundUITests checks the paint.
    private static func backgroundsFollowTheirFace() throws {
        try MainActor.assumeIsolated {
            let faces = BotFaces()
            faces.learn("bot", avatar: "07-ada", background: "sky")
            #expect(faces.background(for: "bot") == "sky")
            faces.learn("bot", avatar: "07-ada", background: nil)
            #expect(faces.background(for: "bot") == nil)
            // A Task has no background, whatever a row says.
            faces.learn("bot", avatar: nil, background: "sky")
            #expect(faces.background(for: "bot") == nil)
            let row = #"{"id":"b","name":"B","agent":{"avatar":"07-ada","avatarBackground":"mint"}}"#
            let face = try JSONDecoder().decode(ChatFace.self, from: Data(row.utf8))
            #expect(face.agent?.avatarBackground == "mint")
            let agent = try JSONDecoder().decode(ChannelAgent.self, from: Data(#"{"sessionId":"b","title":"B","ownerId":"o","avatar":"07-ada","avatarBackground":"rose"}"#.utf8))
            #expect(agent.avatarBackground == "rose")
        }
        print("Bot avatar backgrounds passed")
    }

    @Test static func ompNotificationShots() throws {
        for (name, style) in [("light", UIUserInterfaceStyle.light), ("dark", .dark)] {
            var png: Data?
            UITraitCollection(userInterfaceStyle: style).performAsCurrent {
                png = BotAvatars.notificationPNG(avatar: nil, provider: "omp")
            }
            try #require(png).write(to: URL(filePath: "/tmp/omp-shots/ios-notification-\(name).png"))
        }
    }

    @Test static func run() throws {
        sharedPreferenceSurvivesLegacyConflicts()
        try backgroundsFollowTheirFace()
        #expect(BotAvatars.notificationIdentity([:]) == nil)
        #expect(BotAvatars.notificationIdentity(["sessionId": "old-session", "teamId": "team"]) == nil)
        #expect(BotAvatars.notificationIdentity(["sessionId": "task", "agentIdentity": ["isBot": false]]) == nil)
        #expect(BotAvatars.notificationIdentity(["agentIdentity": ["isBot": false, "provider": "future-provider"]]) == nil)
        let task = BotAvatars.notificationIdentity(["agentIdentity": ["isBot": false, "avatar": "07-ada", "provider": "codex"]])!
        #expect(task.avatar == nil && task.provider == "codex" && task.background == nil)
        let tinted = BotAvatars.notificationIdentity(["agentIdentity": ["isBot": true, "avatar": "07-ada", "background": "mint"]])!
        #expect(tinted.background == "mint" && BotAvatars.backgroundHex("mint") == 0xD3EEDF)
        // No Bot is see-through: unset, None and a tint this build doesn't know all paint white.
        for name in [nil, "", "none", "teal"] as [String?] { #expect(BotAvatars.backgroundHex(name) == 0xFFFFFF) }
        // A scene is an image, not a tint; a tint, unset or a name this build doesn't know has none.
        #expect(BotAvatars.scene("winter-grove") == "bot-background-winter-grove")
        for name in [nil, "", "none", "mint", "future-scene"] as [String?] { #expect(BotAvatars.scene(name) == nil) }
        #expect(BotAvatars.backgroundHex("winter-grove") == 0xFFFFFF)
        #expect(BotAvatars.notificationIdentity(["agentIdentity": ["isBot": true, "avatar": "future-face"]]) == nil)
        for provider in ["codex", "grok", "future-provider"] {
            let identity = BotAvatars.notificationIdentity(["agentIdentity": ["isBot": true, "avatar": "07-ada", "provider": provider]])!
            #expect(identity.avatar == "07-ada" && identity.provider == provider)
            #expect(BotAvatars.runtimeLogo(provider) == (provider == "future-provider" ? nil : provider == "codex" ? "logo-openai" : "logo-grok"))
        }
        let legacyBot = BotAvatars.notificationIdentity(["agentIdentity": ["isBot": true, "avatar": "07-ada"]])!
        #expect(legacyBot.provider == nil && BotAvatars.runtimeLogo(legacyBot.provider) == nil)
        #expect(["claude-code", "omp"].allSatisfy(BotAvatars.originalColor) && !BotAvatars.originalColor("codex"))
        for raw in [nil, "", "future-provider"] as [String?] {
            #expect(RuntimeInstance.Provider.logo(raw) == nil)
        }
        for (raw, logo) in [("codex", "openai"), ("claude-code", "claude"), ("grok", "grok"), ("opencode", "opencode"), ("antigravity", "antigravity"), ("dsh", "deepseek")] {
            #expect(RuntimeInstance.Provider.logo(raw) == "logo-" + logo)
        }
        #expect(RuntimeInstance.Provider.detail("codex", instance: "Codex") == "Codex")
        #expect(RuntimeInstance.Provider.detail("codex", instance: "Studio laptop") == "Codex · Studio laptop")
        #expect(RuntimeInstance.Provider.name("custom") == "Custom ACP")
        #expect(RuntimeInstance.Provider.name("future-provider") == "Unknown runtime")
        let unknown = try JSONDecoder().decode(RuntimeInstance.Provider.self, from: Data("\"future-provider\"".utf8))
        #expect(unknown.rawValue == "future-provider")
        let encodedUnknown = try JSONEncoder().encode(unknown)
        #expect(String(data: encodedUnknown, encoding: .utf8) == "\"future-provider\"")
        struct Fixture: Decodable { let id: String; let file: String }
        let fixtures = try JSONDecoder().decode([Fixture].self, from: Data(contentsOf: fixture("bot-avatars.json")))
        for fixture in fixtures {
            #expect(BotAvatars.file(for: fixture.id) == fixture.file, "Desktop/Swift mapping differs: \(fixture.id)")
        }
        #expect(Set(fixtures.map(\.file)).count == 28)
        print("Shared Desktop/iOS avatar mapping: \(fixtures.count) fixtures passed")

        let id = "a155f25d-32b1-45d4-837c-9bb6d4e5155e"
        var tool = ChatPart.ToolPart(toolCallId: "message", toolName: "send_message_to_thread", isDynamic: false, state: .outputAvailable, input: .object(["threadId": .string(id)]))
        #expect(ThreadReference(tool)?.id == id)
        #expect(!ToolRuns.isPlainTool(tool))
        for state in [ChatPart.ToolPart.State.approvalRequested, .outputError, .outputDenied, .inputStreaming] {
            tool.state = state
            #expect(ThreadReference(tool) == nil, "Never hide approval or failed tools")
        }
        tool.state = .outputAvailable
        tool.toolName = "create_thread"
        tool.input = .object(["title": .string("  Research  ")])
        let receipt = JSONValue.object(["threadId": .string(id)])
        for output in [receipt, .string(receipt.compact), .array([.object(["type": .string("text"), "text": .string(receipt.compact)])])] {
            tool.output = output
            #expect(ThreadReference(tool)?.id == id)
            #expect(ThreadReference(tool)?.title == "Research")
            #expect(ThreadReference(tool)?.verb == "Started")
        }
        tool.output = .object(["threadId": .string("not-a-thread")])
        #expect(ThreadReference(tool) == nil)
        print("Thread receipt parsing and approval/error fallbacks passed")
    }
}
