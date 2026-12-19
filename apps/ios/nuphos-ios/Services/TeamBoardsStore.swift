import Foundation
import Observation

/// Holds one team's Boards and folders, shared between the Boards list and detail viewer.
@Observable
@MainActor
final class TeamBoardsStore {
    let token: String
    let teamId: String

    var boards: [TeamBoardSummary] = []
    var folders: [TeamBoardFolder] = []
    var loaded = false
    var loading = false
    var error: String?
    var accessDenied = false
    var foldersFailed = false
    var selectedId: String?
    var collapsedFolders: Set<String> = []
    var pinningIds: Set<String> = []

    init(token: String, teamId: String) {
        self.token = token
        self.teamId = teamId
    }

    var pinnedBoards: [TeamBoardSummary] {
        TeamBoardOrder.pinned(boards)
    }

    var entries: [TeamBoardOrder.Entry] {
        TeamBoardOrder.topLevel(boards: boards, folders: folders)
    }

    func isFolderExpanded(_ folderId: String) -> Bool {
        !collapsedFolders.contains(folderId)
    }

    func toggleFolder(_ folderId: String) {
        if collapsedFolders.contains(folderId) {
            collapsedFolders.remove(folderId)
        } else {
            collapsedFolders.insert(folderId)
        }
    }

    func refresh() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }

        async let boardsResult: Result<[TeamBoardSummary], Error> = {
            do { return .success(try await TeamBoardsAPI.list(token: token, teamId: teamId)) }
            catch { return .failure(error) }
        }()
        async let foldersResult: Result<[TeamBoardFolder]?, Error> = {
            do { return .success(try await TeamBoardsAPI.folders(token: token, teamId: teamId)) }
            catch { return .failure(error) }
        }()

        switch await boardsResult {
        case .success(let list):
            boards = list
            error = nil
            accessDenied = false
            loaded = true
        case .failure(let failure):
            accessDenied = TeamBoardsAPI.isAccessDenied(failure)
            if accessDenied || !loaded {
                error = failure.localizedDescription
            }
            if accessDenied {
                boards = []
                folders = []
                selectedId = nil
            }
        }

        switch await foldersResult {
        case .success(let list):
            folders = list ?? []
            foldersFailed = false
        case .failure:
            foldersFailed = !accessDenied
        }
    }

    func togglePin(_ board: TeamBoardSummary) async {
        guard !pinningIds.contains(board.id) else { return }
        pinningIds.insert(board.id)
        defer { pinningIds.remove(board.id) }

        do {
            let updated = try await TeamBoardsAPI.setPinned(
                token: token, teamId: teamId, boardId: board.id, pinned: !board.isPinned
            )
            if let index = boards.firstIndex(where: { $0.id == updated.id }) {
                boards[index] = updated
            }
        } catch {
            // Keep existing state; a subsequent refresh reconciles.
        }
    }
}
