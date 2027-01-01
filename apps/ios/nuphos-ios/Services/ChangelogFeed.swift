import Foundation

nonisolated struct ChangelogEntry: Equatable, Identifiable, Sendable {
    let slug: String
    let title: String
    let summary: String
    /// Midnight UTC of the day it was published.
    let date: Date
    let url: URL
    var id: String { slug }
}

/// The public changelog on nuphos.ai, in the website's languages; an entry not translated yet stays in English.
nonisolated enum ChangelogFeed {
    private static let website = URL(string: "https://nuphos.ai")!
    static let maxBytes = 1 << 20
    /// The website's languages other than English, which has no prefix.
    private static let sitePrefixes: Set<String> = ["zh-TW", "zh-CN", "ja", "ko", "th", "id", "es"]

    /// The feed in `prefix`'s language; without a prefix, in English. `site` is another host in previews.
    static func feedURL(prefix: String, site: URL = website) -> URL {
        (prefix.isEmpty ? site : site.appending(path: prefix)).appending(path: "changelog/feed.json")
    }

    /// The same rules as Desktop's changelog-feed.ts: nil for a feed this app can't read; a broken entry is left out.
    static func parse(_ data: Data) -> [ChangelogEntry]? {
        guard let feed = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let version = feed["version"] as? NSNumber, version == 1, CFGetTypeID(version) != CFBooleanGetTypeID(),
              let entries = feed["entries"] as? [Any] else { return nil }
        return entries.compactMap { ($0 as? [String: Any]).flatMap(entry) }
    }

    private static func entry(_ fields: [String: Any]) -> ChangelogEntry? {
        guard let slug = text(fields["slug"]), let title = text(fields["title"]), let summary = fields["summary"] as? String,
              let date = (fields["date"] as? String).flatMap(day),
              let url = (fields["url"] as? String).flatMap(URL.init(string:)), articleURL(url) != nil else { return nil }
        return ChangelogEntry(slug: slug, title: title, summary: summary, date: date, url: url)
    }

    private static func text(_ value: Any?) -> String? {
        guard let value = value as? String, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return value
    }

    private static func day(_ value: String) -> Date? {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = .gmt
        formatter.dateFormat = "yyyy-MM-dd"
        formatter.isLenient = false
        return formatter.date(from: String(value.prefix(10)))
    }

    /// The page the app opens for a changelog address: without the site's header and footer, and in `prefix`'s
    /// language when given. Not `embedded`, the same page for the browser. Nil for any other address.
    /// Without `lang`, the site may switch the page to a language it remembers.
    static func articleURL(_ address: URL, prefix: String? = nil, embedded: Bool = true) -> URL? {
        guard var parts = URLComponents(url: address, resolvingAgainstBaseURL: true),
              parts.scheme?.lowercased() == "https", parts.host?.lowercased() == "nuphos.ai", (parts.port ?? 443) == 443,
              parts.user == nil, parts.password == nil else { return nil }
        var path = parts.path.split(separator: "/").map(String.init)
        var language = ""
        if let first = path.first, sitePrefixes.contains(first) { language = path.removeFirst() }
        guard path.count >= 2, path[0] == "changelog", !path.contains(".."), !path.contains(".") else { return nil }
        if let prefix { language = prefix }
        parts.path = "/" + ((language.isEmpty ? [] : [language]) + path).joined(separator: "/")
        parts.queryItems = (parts.queryItems ?? []).filter { !["embed", "lang"].contains($0.name) }
            + (embedded ? [URLQueryItem(name: "embed", value: "1")] : [])
            + [URLQueryItem(name: "lang", value: language.isEmpty ? "en" : language)]
        return parts.url
    }

    /// The website prefix for the language the app is shown in; French has no website version, so it reads English.
    static func sitePrefix(language: String) -> String {
        let locale = Locale(identifier: language)
        switch locale.language.languageCode?.identifier {
        case "zh": return locale.language.script == .hanTraditional ? "zh-TW" : "zh-CN"
        case let code? where sitePrefixes.contains(code): return code
        default: return ""
        }
    }

    /// How many of the first `entries` came after `seen`. Only the first when `seen` is unknown or no longer listed.
    static func newCount(_ entries: [ChangelogEntry], seen: String?) -> Int {
        guard !entries.isEmpty else { return 0 }
        return entries.firstIndex { $0.slug == seen } ?? 1
    }
}
