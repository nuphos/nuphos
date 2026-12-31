#if os(iOS)
import Foundation

enum NubieOnboardingImport {
    private static let key = "nuphos-guide"

    private struct Batch: Decodable {
        struct Item: Decodable {
            let key: String
            let sessionId: String
            let state: String
            let privateChatId: String?
            let error: String?
        }

        let id: String
        let items: [Item]
    }

    private struct Selection: Encodable {
        let botKeys: [String]
        let chatKeys: [String] = []
        let enableSchedules = false
    }

    /// The Bot is created on the runtime the person just signed in, by its id and provider.
    static func query(teamId: String, runtime: RuntimeInstance) -> [URLQueryItem] {
        [
            URLQueryItem(name: "teamId", value: teamId),
            URLQueryItem(name: "runtimeId", value: runtime.id),
            URLQueryItem(name: "agentRuntime", value: runtime.provider.rawValue),
        ]
    }

    /// With no `avatar`, or one refused, the Bot keeps the face it was given.
    static func run(
        token: String, teamId: String, runtime: RuntimeInstance, title: String, avatar: String?, locale: Locale,
        connectors picks: [String]
    ) async throws -> PushTarget {
        let connectors = OnboardingConnectors.connectable(picks, connectKeys: CredentialCatalog.connectKeys)
        // Named before preview: apply starts the Bot's first turn, which introduces it by this name (#7009).
        let archive = try zipManifest(manifest(name: title, locale: locale, connectors: connectors))
        let query = query(teamId: teamId, runtime: runtime)
        let preview = try await AgentChatAPI.send(
            "POST", "agent/bot-imports/preview", query: query, token: token,
            body: Optional<Selection>.none, zipBody: archive
        )
        let batch = try JSONDecoder().decode(Batch.self, from: preview)
        guard let previewItem = batch.items.first(where: { $0.key == key }) else {
            throw NuphosAPI.Failure.invalidResponse
        }

        let item: Batch.Item
        if previewItem.state == "applied" {
            item = previewItem
        } else {
            let applied = try await AgentChatAPI.send(
                "POST", "agent/bot-imports/\(batch.id)/apply", query: query, token: token,
                body: Selection(botKeys: [key]), timeout: 90
            )
            let result = try JSONDecoder().decode(Batch.self, from: applied)
            guard let appliedItem = result.items.first(where: { $0.key == key }) else {
                throw NuphosAPI.Failure.invalidResponse
            }
            item = appliedItem
        }

        guard item.state == "applied", let channelId = item.privateChatId, !channelId.isEmpty else {
            throw NuphosAPI.Failure.http(422, message: item.error ?? String(localized: "Couldn’t set up Nubie. Try again."))
        }
        try await AgentChatAPI.rename(token: token, teamId: teamId, sessionId: item.sessionId, title: title)
        // The Bot is made by now, so a refused face (one the workspace can't pick) still opens its chat.
        if let avatar {
            do {
                _ = try await AgentChatAPI.send(
                    "PATCH", "agent/conversations/\(item.sessionId)/avatar",
                    query: [URLQueryItem(name: "teamId", value: teamId)], token: token,
                    body: ["avatar": avatar]
                )
            } catch {
                try Task.checkCancellation()
            }
        }
        return PushTarget(
            teamId: teamId, sessionId: channelId, title: title,
            onboardingBotId: item.sessionId, onboardingConnectorKeys: connectors.map(\.key)
        )
    }

    private struct Manifest: Codable {
        struct Bot: Codable {
            let key: String
            var name: String
            var instructions: String
            var greeting: String?
            let schedules: [Schedule]
        }

        struct Source: Codable {
            let application: String
            let templateId: String
            let version: String
        }

        struct Schedule: Codable {
            let name: String
            let cron: String
            let timezone: String
            let prompt: String
        }

        let format: String
        let version: Int
        let source: Source
        let requirements: [String]
        var bots: [Bot]
    }

    /// The template's manifest with the picked name, the greeting, and the language and onboarding notes added
    /// to its instructions, keys sorted.
    static func manifest(name: String, locale: Locale, connectors: [OnboardingConnectors.Tool]) throws -> Data {
        guard let url = Bundle.main.url(forResource: "NubieOnboarding", withExtension: "json") else {
            throw NuphosAPI.Failure.invalidResponse
        }
        var manifest = try JSONDecoder().decode(Manifest.self, from: Data(contentsOf: url))
        guard let index = manifest.bots.firstIndex(where: { $0.key == key }) else {
            throw NuphosAPI.Failure.invalidResponse
        }

        manifest.bots[index].name = name
        let traditionalChinese = locale.identifier == "zh-Hant"
        manifest.bots[index].greeting = OnboardingConnectors.greeting(traditionalChinese: traditionalChinese, connectors: connectors)
        let language = traditionalChinese
            ? "使用者在 onboarding 選擇了繁體中文（台灣）。每輪都用繁體中文回覆。即使使用者只說 Hi、Hey、OK，或夾用英文產品名稱，也維持繁體中文。只有使用者明確要求改用其他語言時才切換。"
            : "The user selected \(Locale(identifier: "en").localizedString(forIdentifier: locale.identifier) ?? locale.identifier) during onboarding. Reply in that language every turn. A greeting, short acknowledgement, or product name in another language does not change this preference. Switch only when explicitly asked."
        manifest.bots[index].instructions = [
            language, manifest.bots[index].instructions, OnboardingConnectors.instructions(connectors: connectors),
        ].joined(separator: "\n\n")

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(manifest)
    }

    /// The import API expects a ZIP. A single stored manifest needs no compression.
    private static func zipManifest(_ manifest: Data) -> Data {
        let name = Data("manifest.json".utf8)
        let size = UInt32(manifest.count)
        let nameSize = UInt32(name.count)
        let crc = ~manifest.reduce(UInt32.max) { accumulator, byte in
            (0..<8).reduce(accumulator ^ UInt32(byte)) { value, _ in
                (value >> 1) ^ ((value & 1) == 0 ? 0 : 0xEDB88320)
            }
        }
        var archive = Data()
        func word(_ value: UInt32) { archive.append(contentsOf: [UInt8(truncatingIfNeeded: value), UInt8(truncatingIfNeeded: value >> 8)]) }
        func doubleWord(_ value: UInt32) { word(value); word(value >> 16) }
        doubleWord(0x04034B50)
        word(20); word(0); word(0); word(0); word(33)
        doubleWord(crc); doubleWord(size); doubleWord(size)
        word(nameSize); word(0)
        archive.append(name)
        archive.append(manifest)
        let directoryOffset = UInt32(archive.count)
        doubleWord(0x02014B50)
        word(20); word(20); word(0); word(0); word(0); word(33)
        doubleWord(crc); doubleWord(size); doubleWord(size)
        word(nameSize); word(0); word(0); word(0); word(0)
        doubleWord(0); doubleWord(0)
        archive.append(name)
        let directorySize = UInt32(archive.count) - directoryOffset
        doubleWord(0x06054B50)
        word(0); word(0); word(1); word(1)
        doubleWord(directorySize); doubleWord(directoryOffset)
        word(0)
        return archive
    }

}
#endif
