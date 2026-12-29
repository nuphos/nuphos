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
    /// Whether the latest attempt failed; `entries` is then what was saved before it.
    private(set) var failed = false
    private(set) var seenSlug: String?

    var unread: Bool { entries?.first.map { $0.slug != seenSlug } ?? false }

    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let download: () async throws -> Data
    @ObservationIgnored private let now: () -> Date
    @ObservationIgnored private var refreshing: Task<Void, Never>?

    private static let feedKey = "whatsNewFeed"
    private static let fetchedAtKey = "whatsNewFetchedAt"
    private static let seenKey = "whatsNewSeenSlug"

    init(defaults: UserDefaults = .standard, now: @escaping () -> Date = Date.init,
         download: @escaping () async throws -> Data = WhatsNew.downloadFeed) {
        self.defaults = defaults
        self.now = now
        self.download = download
        entries = defaults.data(forKey: Self.feedKey).flatMap(ChangelogFeed.parse)
        seenSlug = defaults.string(forKey: Self.seenKey)
    }

    /// News about Nuphos Cloud and its apps; an account on a self-hosted server never asks nuphos.ai for it.
    static func isOffered(token: String?) -> Bool {
        #if DEBUG
        if PreviewIsolation.isActive { return CommandLine.arguments.contains("-preview-whats-new") }
        #endif
        return NuphosAPI.baseURL(for: token) == NuphosAPI.defaultBaseURL
    }

    /// Reads the feed again unless the last good copy is recent. `force` is Try again.
    func refresh(force: Bool = false) async {
        if let refreshing { return await refreshing.value }
        let age = now().timeIntervalSince1970 - defaults.double(forKey: Self.fetchedAtKey)
        if !force, entries != nil, (0..<Self.freshness).contains(age) { return }
        // On its own, so closing the page that asked does not count as a failure.
        let task = Task { await load() }
        refreshing = task
        await task.value
        refreshing = nil
    }

    private func load() async {
        if entries == nil { failed = false }
        do {
            let data = try await download()
            guard let read = ChangelogFeed.parse(data) else { throw URLError(.cannotParseResponse) }
            entries = read
            failed = false
            defaults.set(data, forKey: Self.feedKey)
            defaults.set(now().timeIntervalSince1970, forKey: Self.fetchedAtKey)
        } catch {
            failed = true
        }
    }

    /// The list has been shown, saved copy or not.
    func markSeen() {
        guard let newest = entries?.first?.slug, newest != seenSlug else { return }
        seenSlug = newest
        defaults.set(newest, forKey: Self.seenKey)
    }

    /// No session, cookies or app headers: this is a public file on another host.
    nonisolated static func downloadFeed() async throws -> Data {
        var url = ChangelogFeed.url
        #if DEBUG
        if PreviewIsolation.isActive { url = PreviewIsolation.apiBase.appending(path: "changelog/feed.json") }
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
