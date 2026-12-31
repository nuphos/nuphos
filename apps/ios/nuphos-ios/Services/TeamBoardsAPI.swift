import Foundation

/// REST client for Team Boards (`/teams/:teamId/boards` and `/teams/:teamId/board-folders`).
/// Reuses `AgentChatAPI.send` so auth headers, step-up retry, self-hosted origins, and preview fixtures work identically.
enum TeamBoardsAPI {
    private static func boardsPath(_ teamId: String) -> String { "teams/\(teamId)/boards" }
    private static func boardPath(_ teamId: String, _ boardId: String) -> String { "\(boardsPath(teamId))/\(boardId)" }
    private static func itemPath(_ teamId: String, _ boardId: String, _ itemId: String) -> String { "\(boardPath(teamId, boardId))/items/\(itemId)" }
    private static func foldersPath(_ teamId: String) -> String { "teams/\(teamId)/board-folders" }

    static func list(token: String, teamId: String) async throws -> [TeamBoardSummary] {
        struct Envelope: Decodable { let boards: [TeamBoardSummary]? }
        let data = try await AgentChatAPI.send("GET", boardsPath(teamId), token: token, body: Optional<Int>.none, timeout: 20)
        return try JSONDecoder().decode(Envelope.self, from: data).boards ?? []
    }

    /// Returns `nil` when talking to an older backend that serves `/boards` without `/board-folders`.
    static func folders(token: String, teamId: String) async throws -> [TeamBoardFolder]? {
        struct Envelope: Decodable { let folders: [TeamBoardFolder]? }
        do {
            let data = try await AgentChatAPI.send("GET", foldersPath(teamId), token: token, body: Optional<Int>.none, timeout: 20)
            return try JSONDecoder().decode(Envelope.self, from: data).folders ?? []
        } catch let error as AgentChatAPI.Conflict where isMissingRoute(error) {
            return nil
        }
    }

    static func get(token: String, teamId: String, boardId: String) async throws -> TeamBoard {
        let data = try await AgentChatAPI.send("GET", boardPath(teamId, boardId), token: token, body: Optional<Int>.none, timeout: 20)
        return try JSONDecoder().decode(TeamBoard.self, from: data)
    }

    static func items(token: String, teamId: String, boardId: String) async throws -> [TeamBoardItem] {
        struct Envelope: Decodable { let items: [TeamBoardItem]? }
        let data = try await AgentChatAPI.send("GET", "\(boardPath(teamId, boardId))/items", token: token, body: Optional<Int>.none, timeout: 20)
        return try JSONDecoder().decode(Envelope.self, from: data).items ?? []
    }

    static func createItem(token: String, teamId: String, boardId: String, data payload: JSONValue) async throws -> TeamBoardItem {
        let data = try await AgentChatAPI.send(
            "POST", "\(boardPath(teamId, boardId))/items", token: token,
            body: JSONValue.object(["data": payload]), timeout: 20
        )
        return try JSONDecoder().decode(TeamBoardItem.self, from: data)
    }

    static func updateItem(token: String, teamId: String, boardId: String, itemId: String, version: Int, data payload: JSONValue) async throws -> TeamBoardItem {
        let data = try await AgentChatAPI.send(
            "PATCH", itemPath(teamId, boardId, itemId), token: token,
            body: JSONValue.object(["version": .number(Double(version)), "data": payload]), timeout: 20
        )
        return try JSONDecoder().decode(TeamBoardItem.self, from: data)
    }

    static func deleteItem(token: String, teamId: String, boardId: String, itemId: String, version: Int) async throws {
        _ = try await AgentChatAPI.send(
            "DELETE", itemPath(teamId, boardId, itemId), token: token,
            body: JSONValue.object(["version": .number(Double(version))]), timeout: 20
        )
    }

    static func setPinned(token: String, teamId: String, boardId: String, pinned: Bool) async throws -> TeamBoardSummary {
        let data = try await AgentChatAPI.send(
            pinned ? "PUT" : "DELETE", "\(boardPath(teamId, boardId))/pin",
            token: token, body: Optional<Int>.none, timeout: 20
        )
        return try JSONDecoder().decode(TeamBoardSummary.self, from: data)
    }

    static func isAccessDenied(_ error: Error) -> Bool {
        if case NuphosAPI.Failure.unauthorized = error { return true }
        if case let AgentChatAPI.Conflict.other(code, _, status) = error {
            return status == 401 || status == 403 || code == "forbidden" || code == "unauthorized"
        }
        return false
    }

    static func isBoardMissing(_ error: Error) -> Bool {
        if case let AgentChatAPI.Conflict.other(code, _, status) = error {
            return status == 404 || code == "board_not_found" || code == "not_found"
        }
        return false
    }

    static func isMissingRoute(_ error: AgentChatAPI.Conflict) -> Bool {
        guard case let .other(code, message, status) = error else { return false }
        if code == "route_not_found" { return true }
        return status == 404 && (code == "not_found" || message.hasPrefix("Route GET "))
    }
}

/// One Board's runners: scripts that write its data. Only editors may run them.
struct TeamBoardRunners {
    private struct Runner: Decodable { let id: String; let running: Bool }
    private struct Envelope: Decodable { let runners: [Runner] }

    let token: String
    let teamId: String
    let boardId: String

    private var path: String { "teams/\(teamId)/boards/\(boardId)/runners" }

    /// No runners from a backend older than them.
    private func list() async throws -> [Runner] {
        do {
            let data = try await AgentChatAPI.send("GET", path, token: token, body: JSONValue?.none, timeout: 20)
            return try JSONDecoder().decode(Envelope.self, from: data).runners
        } catch let error as AgentChatAPI.Conflict where TeamBoardsAPI.isMissingRoute(error) {
            return []
        }
    }

    func anyRunning() async throws -> Bool { try await list().contains(where: \.running) }

    /// Starts every runner not already running. One that cannot start does not stop the others.
    func startAll() async throws {
        var failure: Error?
        for runner in try await list() where !runner.running {
            do {
                _ = try await AgentChatAPI.send("POST", "\(path)/\(runner.id)/run", token: token, body: JSONValue?.none, timeout: 20)
            } catch AgentChatAPI.Conflict.other("board_runner_running", _, _) {
            } catch {
                failure = error
            }
        }
        if let failure { throw failure }
    }
}
