import Foundation
import Observation

/// Account › What's New: the changelog, kept on this device, and the newest article its owner has seen.
@Observable
@MainActor
final class WhatsNew {
    static let shared = WhatsNew()
    static let freshness: TimeInterval = 6 * 60 * 60

    /// Newest first, as published; nil until a feed has been read.
    private(set) var entries: [ChangelogEntry]?
    /// The website prefix of the language `entries` were read in. Copies saved before it was kept are English.
    private(set) var entriesPrefix: String
    /// Whether the latest attempt failed; `entries` is then what was saved before it.
    private(set) var failed = false
    private(set) var seenSlug: String?

    var unread: Bool { entries?.first.map { $0.slug != seenSlug } ?? false }

    @ObservationIgnored private let defaults: UserDefaults
    /// The website prefix of the language the app is shown in now, asked again at every refresh.
    @ObservationIgnored private let sitePrefix: () -> String
    @ObservationIgnored private let download: (_ prefix: String) async throws -> Data
    @ObservationIgnored private let now: () -> Date
    @ObservationIgnored private var refreshing: (prefix: String, task: Task<Void, Never>)?

    private static let feedKey = "whatsNewFeed"
    private static let prefixKey = "whatsNewFeedPrefix"
    private static let fetchedAtKey = "whatsNewFetchedAt"
    private static let seenKey = "whatsNewSeenSlug"

    init(defaults: UserDefaults = .standard, now: @escaping () -> Date = Date.init,
         sitePrefix: @escaping () -> String = { ChangelogFeed.sitePrefix(language: AgentChatAPI.appLanguage) },
         download: @escaping (_ prefix: String) async throws -> Data = WhatsNew.downloadFeed) {
        self.defaults = defaults
        self.now = now
        self.sitePrefix = sitePrefix
        self.download = download
        entries = defaults.data(forKey: Self.feedKey).flatMap(ChangelogFeed.parse)
        entriesPrefix = defaults.string(forKey: Self.prefixKey) ?? ""
        seenSlug = defaults.string(forKey: Self.seenKey)
    }

    /// News about Nuphos Cloud and its apps; an account on a self-hosted server never asks nuphos.ai for it.
    static func isOffered(token: String?) -> Bool {
        #if DEBUG
        if PreviewIsolation.isActive { return CommandLine.arguments.contains("-preview-whats-new") }
        #endif
        return NuphosAPI.baseURL(for: token) == NuphosAPI.defaultBaseURL
    }

    /// Reads the feed again unless the last good copy is recent and in the app's language. `force` is Try again.
    func refresh(force: Bool = false) async {
        let wanted = sitePrefix()
        while let running = refreshing {
            await running.task.value
            if running.prefix == wanted { return }
        }
        let age = now().timeIntervalSince1970 - defaults.double(forKey: Self.fetchedAtKey)
        if !force, entries != nil, entriesPrefix == wanted, (0..<Self.freshness).contains(age) { return }
        // On its own, so closing the page that asked does not count as a failure.
        let task = Task {
            await load(wanted)
            refreshing = nil
        }
        refreshing = (wanted, task)
        await task.value
    }

    /// A language that can't be read gives way to English, and is asked for again next time.
    private func load(_ wanted: String) async {
        if entries == nil { failed = false }
        for prefix in wanted.isEmpty ? [""] : [wanted, ""] {
            guard let data = try? await download(prefix), let read = ChangelogFeed.parse(data) else { continue }
            entries = read
            entriesPrefix = prefix
            failed = false
            defaults.set(data, forKey: Self.feedKey)
            defaults.set(prefix, forKey: Self.prefixKey)
            defaults.set(now().timeIntervalSince1970, forKey: Self.fetchedAtKey)
            return
        }
        failed = true
    }

    /// The list has been shown, saved copy or not.
    func markSeen() {
        guard let newest = entries?.first?.slug, newest != seenSlug else { return }
        seenSlug = newest
        defaults.set(newest, forKey: Self.seenKey)
    }

    /// No session, cookies or app headers: this is a public file on another host.
    nonisolated static func downloadFeed(prefix: String) async throws -> Data {
        var url = ChangelogFeed.feedURL(prefix: prefix)
        #if DEBUG
        if PreviewIsolation.isActive { url = ChangelogFeed.feedURL(prefix: prefix, site: PreviewIsolation.apiBase) }
        #endif
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForResource = 10
        let session = URLSession(configuration: configuration)
        defer { session.finishTasksAndInvalidate() }
        let (data, response) = try await session.data(from: url)
        guard (response as? HTTPURLResponse)?.statusCode == 200, data.count <= ChangelogFeed.maxBytes else {
            throw URLError(.badServerResponse)
        }
        return data
    }
}
