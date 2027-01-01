import Foundation

/// A Team Board summary returned by `GET /teams/:teamId/boards` (#5413, #5790, #6480).
struct TeamBoardSummary: Codable, Identifiable, Equatable, Hashable, Sendable {
    let id: String
    let title: String
    let botId: String?
    let folderId: String?
    let position: Double?
    let pinnedAt: String?
    let createdAt: String?
    let updatedAt: String?
    /// `view` or `edit`, as the backend says for this member; unset from one without per-Board permissions.
    let access: String?

    var isPinned: Bool { pinnedAt != nil }

    /// The Board's own answer; the team role only where the backend gives none.
    static func canEdit(access: String?, teamWriter: Bool) -> Bool {
        access.map { $0 == "edit" } ?? teamWriter
    }

    var pinnedDate: Date? {
        pinnedAt.flatMap(NuphosAPI.parseDate)
    }

    init(
        id: String,
        title: String,
        botId: String? = nil,
        folderId: String? = nil,
        position: Double? = nil,
        pinnedAt: String? = nil,
        createdAt: String? = nil,
        updatedAt: String? = nil,
        access: String? = nil
    ) {
        self.id = id
        self.title = title
        self.botId = botId
        self.folderId = folderId
        self.position = position
        self.pinnedAt = pinnedAt
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.access = access
    }
}

/// A full Team Board with its HTML markup (`GET /teams/:teamId/boards/:boardId`).
struct TeamBoard: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let botId: String?
    let folderId: String?
    let position: Double?
    let pinnedAt: String?
    let createdAt: String?
    let updatedAt: String?
    let html: String
    var access: String?

    var summary: TeamBoardSummary {
        TeamBoardSummary(
            id: id, title: title, botId: botId, folderId: folderId,
            position: position, pinnedAt: pinnedAt, createdAt: createdAt, updatedAt: updatedAt,
            access: access
        )
    }
}

/// One JSON record on a Board; `version` guards writes against concurrent changes.
struct TeamBoardItem: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let version: Int
    let data: JSONValue
}

/// A Team Board folder (`GET /teams/:teamId/board-folders`).
struct TeamBoardFolder: Codable, Identifiable, Equatable, Hashable, Sendable {
    let id: String
    let name: String
    let position: Double?
    let createdAt: String?
    let updatedAt: String?

    init(id: String, name: String, position: Double? = nil, createdAt: String? = nil, updatedAt: String? = nil) {
        self.id = id
        self.name = name
        self.position = position
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

/// Team-shared ordering and pinning rules matching backend `board-order-placement.ts` (#6480).
enum TeamBoardOrder {
    enum Entry: Identifiable, Equatable, Sendable {
        case folder(TeamBoardFolder, boards: [TeamBoardSummary])
        case board(TeamBoardSummary)

        var id: String {
            switch self {
            case .folder(let folder, _): "folder:\(folder.id)"
            case .board(let board): "board:\(board.id)"
            }
        }

        fileprivate var rawId: String {
            switch self {
            case .folder(let folder, _): folder.id
            case .board(let board): board.id
            }
        }

        fileprivate var isFolder: Bool {
            if case .folder = self { return true }
            return false
        }

        fileprivate var position: Double? {
            switch self {
            case .folder(let folder, _): folder.position
            case .board(let board): board.position
            }
        }

        fileprivate var label: String {
            switch self {
            case .folder(let folder, _): folder.name
            case .board(let board): board.title
            }
        }
    }

    /// Pinned boards in the order they were pinned (oldest `pinnedAt` first), then title and id.
    static func pinned(_ boards: [TeamBoardSummary]) -> [TeamBoardSummary] {
        boards.filter(\.isPinned).sorted { a, b in
            switch (a.pinnedDate, b.pinnedDate) {
            case let (ad?, bd?) where ad != bd: return ad < bd
            case (.some, .none): return true
            case (.none, .some): return false
            default:
                if let ar = a.pinnedAt, let br = b.pinnedAt, ar != br { return ar < br }
                return compareLabel(a.title, a.id, b.title, b.id)
            }
        }
    }

    /// Top-level entries (folders + unfiled boards) in shared team order.
    /// Boards referencing an unknown folder ID remain visible at the top level.
    static func topLevel(boards: [TeamBoardSummary], folders: [TeamBoardFolder]) -> [Entry] {
        let folderIds = Set(folders.map(\.id))
        var byFolder: [String: [TeamBoardSummary]] = [:]
        var unfiled: [TeamBoardSummary] = []

        for board in boards {
            if let folderId = board.folderId, folderIds.contains(folderId) {
                byFolder[folderId, default: []].append(board)
            } else {
                unfiled.append(board)
            }
        }

        var entries: [Entry] = folders.map { folder in
            let members = (byFolder[folder.id] ?? []).sorted(by: compareBoard)
            return .folder(folder, boards: members)
        }
        entries += unfiled.map(Entry.board)
        return entries.sorted(by: compareEntry)
    }

    static func compareBoard(_ a: TeamBoardSummary, _ b: TeamBoardSummary) -> Bool {
        comparePosition(a.position, b.position)
            ?? compareLabel(a.title, a.id, b.title, b.id)
    }

    private static func compareEntry(_ a: Entry, _ b: Entry) -> Bool {
        if let ordered = comparePosition(a.position, b.position) { return ordered }
        if a.isFolder != b.isFolder { return a.isFolder }
        return compareLabel(a.label, a.rawId, b.label, b.rawId)
    }

    private static func comparePosition(_ a: Double?, _ b: Double?) -> Bool? {
        switch (a, b) {
        case let (ap?, bp?) where ap != bp: return ap < bp
        case (.some, .none): return true
        case (.none, .some): return false
        default: return nil
        }
    }

    private static func compareLabel(_ aLabel: String, _ aId: String, _ bLabel: String, _ bId: String) -> Bool {
        let result = aLabel.localizedStandardCompare(bLabel)
        if result != .orderedSame { return result == .orderedAscending }
        return aId < bId
    }
}
