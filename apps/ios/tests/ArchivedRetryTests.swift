import Foundation
import Observation

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); exit(1) }
}

/// Stand-ins for what the sources under test only name.
final class Analytics {
    static let shared = Analytics()
    func track(_ event: String, teamID: String? = nil, properties: [String: Any] = [:]) {}
}

@Observable final class AuthSession { var user: NuphosUser? }

/// Answers the archived list: the first page is `firstPage` and names a next page, which is
/// `page-two`. A page in `failing` (`first` or `next`) is a 500. Everything else is a 404.
private final class Backend: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var firstPage = ["old-1", "old-2"]
    nonisolated(unsafe) static var failing: Set<String> = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        var status = 404
        var body = "{}"
        if request.httpMethod == "GET", url.lastPathComponent == "conversations",
           query.contains(where: { $0.name == "sort" && $0.value == "archived" }) {
            let next = query.contains { $0.name == "cursor" && $0.value == "page-2" }
            let (rows, failed) = DispatchQueue.main.sync {
                (next ? ["page-two"] : Self.firstPage, Self.failing.contains(next ? "next" : "first"))
            }
            let json = rows.map {
                #"{"sessionId":"\#($0)","teamId":"team","title":"\#($0)","createdAt":"2026-09-28T12:00:00Z","lastActiveAt":"2026-09-28T12:00:00Z"}"#
            }
            status = failed ? 500 : 200
            body = failed ? #"{"error":{"message":"Synthetic failure"}}"#
                : #"{"conversations":[\#(json.joined(separator: ","))],"nextCursor":\#(next ? "null" : #""page-2""#),"hasMore":\#(!next)}"#
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1",
                                                               headerFields: ["Content-Type": "application/json"])!,
                            cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

/// Retry repeats the archived read that failed (#5470).
@main
enum ArchivedRetryTests {
    @MainActor
    static func main() async {
        URLProtocol.registerClass(Backend.self)
        await retryAfterAFailedReopenReadsTheFirstPage()
        await retryAfterAFailedNextPageReadsTheNextPage()
        print("Archived retry passed")
    }

    @MainActor
    private static func store() -> AgentStore {
        let store = AgentStore(token: "token", loadsHistory: false)
        store.select(team: try! JSONDecoder().decode(Team.self, from: Data(#"{"id":"team","name":"Demo Studio"}"#.utf8)))
        return store
    }

    /// A reopen that fails keeps the rows shown, which must not make Retry read the next page.
    @MainActor
    private static func retryAfterAFailedReopenReadsTheFirstPage() async {
        Backend.firstPage = ["old-1", "old-2"]
        Backend.failing = []
        let store = store()
        await store.loadArchived()
        check(store.archived.map(\.sessionId) == ["old-1", "old-2"], "The first page did not load")

        Backend.failing = ["first"]
        await store.loadArchived()
        check(store.archivedFailed, "The failed reopen was not shown")
        check(store.archived.map(\.sessionId) == ["old-1", "old-2"], "The failed reopen dropped the rows shown")

        Backend.failing = []
        Backend.firstPage = ["fresh", "old-1", "old-2"]
        await store.retryArchived()
        check(!store.archivedFailed, "Retry left the failure shown")
        check(store.archived.map(\.sessionId) == ["fresh", "old-1", "old-2"],
              "Retry after a failed reopen showed \(store.archived.map(\.sessionId)), not the first page again")
    }

    @MainActor
    private static func retryAfterAFailedNextPageReadsTheNextPage() async {
        Backend.firstPage = ["old-1", "old-2"]
        Backend.failing = ["next"]
        let store = store()
        await store.loadArchived()
        await store.loadArchived(more: true)
        check(store.archivedFailed, "The failed next page was not shown")

        Backend.failing = []
        await store.retryArchived()
        check(!store.archivedFailed, "Retry left the failure shown")
        check(store.archived.map(\.sessionId) == ["old-1", "old-2", "page-two"],
              "Retry after a failed next page showed \(store.archived.map(\.sessionId))")
    }
}
