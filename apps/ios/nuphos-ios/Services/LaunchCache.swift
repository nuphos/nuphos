import Foundation
import CryptoKit

/// What the last launch showed, so the next one can paint it at once and
/// refresh behind it. Only a convenience: a missing or unreadable file means
/// a normal launch, and signing out deletes it.
enum LaunchCache {
    /// The signed-in user, for opening Home before `/auth/me` answers. Kept
    /// only with the AI notice version it was accepted under.
    struct User: Codable {
        let user: NuphosUser
        let aiConsentVersion: String
    }

    /// The home lists for the team they were showing: the Agent page's first
    /// page, the chats and Bots when they had loaded, and the pinned chats and
    /// Bots in shelf order when the favorites had been read.
    struct Agents: Codable {
        let team: Team
        let conversations: [AgentConversation]
        var accountKey: String? = nil
        var channels: [AgentConversation]? = nil
        var bots: [AgentConversation]? = nil
        var pins: [String]? = nil
    }

    /// The key of the last token asked about, so a list that asks per row hashes the token once.
    private static var lastAccountKey: (token: String, key: String)?

    static func accountKey(_ token: String) -> String {
        if let last = lastAccountKey, last.token == token { return last.key }
        let key = SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
        lastAccountKey = (token, key)
        return key
    }

    static func read<T: Decodable>(_ type: T.Type) -> T? {
        guard let directory, let data = try? Data(contentsOf: directory.appending(path: "\(T.self).json")) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    static func write<T: Encodable>(_ value: T) {
        guard let directory, let data = try? JSONEncoder().encode(value) else { return }
        save(data, to: directory.appending(path: "\(T.self).json"))
    }

    /// The last read of a chat, by name, so it opens on what it showed while it is read
    /// again, after a relaunch too. Only the chats read last are kept.
    static func chat(_ name: String, token: String) -> Data? {
        guard let url = chatURL(name, token: token) else { return nil }
        return try? Data(contentsOf: url)
    }

    /// Whether a chat is kept, without reading it.
    static func hasChat(_ name: String, token: String) -> Bool {
        guard let url = chatURL(name, token: token) else { return false }
        return FileManager.default.fileExists(atPath: url.path(percentEncoded: false))
    }

    static func storeChat(_ data: Data, as name: String, team: String, token: String) {
        if keeps(team, token: token) { store(data, as: name, token: token) }
    }

    /// A model picked in a chat but not used yet.
    static func storePick(_ data: Data, for sessionId: String, token: String) {
        store(data, as: "\(sessionId).model", token: token)
    }

    private static func store(_ data: Data, as name: String, token: String) {
        guard let url = chatURL(name, token: token) else { return }
        save(data, to: url)
        let keys: Set<URLResourceKey> = [.contentModificationDateKey]
        guard let files = try? FileManager.default.contentsOfDirectory(
            at: url.deletingLastPathComponent(), includingPropertiesForKeys: Array(keys)), files.count > chatLimit else { return }
        let date = { (file: URL) in (try? file.resourceValues(forKeys: keys))?.contentModificationDate ?? .distantPast }
        for file in files.sorted(by: { date($0) > date($1) }).dropFirst(chatLimit) {
            try? FileManager.default.removeItem(at: file)
        }
    }

    /// A chat keeps its read and, for a group chat, its agents: about twenty chats.
    static let chatLimit = 40

    /// Whether this team is one `settle` was last given.
    static func keeps(_ team: String, token: String) -> Bool {
        !TeamKeys.shared.encrypts(team) && settled(token)?.contains(team) == true
    }

    private static func settled(_ token: String) -> Set<String>? {
        guard let url = teamsURL(token), let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(Set<String>.self, from: data)
    }

    /// Chats are kept for these teams from now on. When one kept until now is not among them, this account's
    /// chats and home lists and every downloaded attachment are deleted and read again: a file does not name its team.
    static func settle(_ teams: Set<String>, token: String) {
        guard let directory, let known = teamsURL(token) else { return }
        let account = accountKey(token).prefix(16)
        let before = settled(token)
        guard before != teams else { return }
        if before?.isSubset(of: teams) != true {
            let chats = directory.appending(path: "chats")
            for file in (try? FileManager.default.contentsOfDirectory(at: chats, includingPropertiesForKeys: nil)) ?? []
            where file.lastPathComponent.hasPrefix("\(account)-") {
                try? FileManager.default.removeItem(at: file)
            }
            try? FileManager.default.removeItem(at: directory.appending(path: "\(Agents.self).json"))
            TransferFiles.clear()
        }
        if let data = try? JSONEncoder().encode(teams) { save(data, to: known) }
    }

    static func clear() {
        guard let directory else { return }
        try? FileManager.default.removeItem(at: directory)
    }

    private static func save(_ data: Data, to url: URL) {
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    private static func teamsURL(_ token: String) -> URL? {
        directory?.appending(path: "\(accountKey(token).prefix(16)).teams")
    }

    private static func chatURL(_ name: String, token: String) -> URL? {
        directory?.appending(path: "chats/\(accountKey(token).prefix(16))-\(name).json")
    }

    /// A preview run answers from a fixture, so there is nothing here worth painting and
    /// nothing worth keeping: this cache outlives a launch, and UI test suites share one
    /// installed app, so suite B would open on suite A's conversations. A test that
    /// relaunches onto its own cache names one, which no other run reads.
    private static var directory: URL? {
        #if DEBUG
        if PreviewIsolation.isActive {
            guard let run = ProcessInfo.processInfo.environment["NUPHOS_PREVIEW_LAUNCH_CACHE"] else { return nil }
            return URL.cachesDirectory.appending(path: "launch-preview-\(run)", directoryHint: .isDirectory)
        }
        #endif
        return URL.cachesDirectory.appending(path: "launch", directoryHint: .isDirectory)
    }
}
