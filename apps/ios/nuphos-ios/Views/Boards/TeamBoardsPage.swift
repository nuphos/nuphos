import SwiftUI

/// The team's Boards list (#5413, #5790, #6480): pinned boards first, then folders and
/// unfiled boards in the team-shared order. Tapping a row opens the board in `TeamBoardDetailView`.
struct TeamBoardsPage: View {
    @Environment(AgentStore.self) private var store
    let boards: TeamBoardsStore?
    let canEdit: Bool
    let wide: Bool
    @State private var showWorkspaceSetup = false

    private static let margin: CGFloat = 16

    var body: some View {
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.canvas)
            .sheet(isPresented: $showWorkspaceSetup) { WorkspaceSetupSheet() }
    }

    @ViewBuilder
    private var content: some View {
        if store.phase == .loaded, store.selectedTeam == nil {
            SetupEmptyState(
                title: "No team yet",
                message: "Your team's Boards will show up here once you join a team.",
                actionTitle: "Set up a team"
            ) { showWorkspaceSetup = true }
        } else if let boards {
            if !boards.loaded, boards.error == nil {
                ProgressView().tint(Theme.muted)
            } else if boards.error != nil, boards.boards.isEmpty || boards.accessDenied {
                errorState(boards)
            } else if boards.boards.isEmpty && boards.folders.isEmpty {
                ScrollView {
                    PageEmptyState(
                        image: "home-tab-boards",
                        title: "Boards",
                        message: "Ask in a chat for a Board for your team. It shows up here.",
                        identifier: "boards.empty"
                    )
                    .frame(maxWidth: .infinity, minHeight: 420)
                }
                .refreshable { await boards.refresh() }
            } else {
                listContent(boards)
            }
        } else {
            ProgressView().tint(Theme.muted)
        }
    }

    private func errorState(_ boards: TeamBoardsStore) -> some View {
        VStack(spacing: 14) {
            Text("Could not load Boards.")
                .font(.subheadline)
                .foregroundStyle(Theme.muted)
                .multilineTextAlignment(.center)
            Button("Try again") {
                Task { await boards.refresh() }
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("boards.retry")
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func listContent(_ boards: TeamBoardsStore) -> some View {
        let pinned = boards.pinnedBoards
        let entries = boards.entries

        return List {
            if boards.foldersFailed {
                Section {
                    HStack(spacing: 10) {
                        Text("Could not load folders.")
                            .font(.footnote)
                            .foregroundStyle(Theme.muted)
                        Spacer(minLength: 0)
                        Button("Try again") {
                            Task { await boards.refresh() }
                        }
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.heading)
                        .buttonStyle(.borderless)
                    }
                    .listRowInsets(EdgeInsets(top: 8, leading: Self.margin + 14, bottom: 8, trailing: Self.margin + 14))
                    .listRowBackground(BoardCardBackground(first: true, last: true, selected: false))
                    .listRowSeparator(.hidden)
                }
            }

            if !pinned.isEmpty {
                Section {
                    ForEach(pinned) { board in
                        boardRow(
                            boards: boards,
                            board: board,
                            first: board.id == pinned.first?.id,
                            last: board.id == pinned.last?.id,
                            indented: false,
                            showPinBadge: true,
                            identifierPrefix: "boards.pinned.row"
                        )
                    }
                } header: {
                    HStack(spacing: 6) {
                        LucideIcon("pin", size: 13)
                            .foregroundStyle(Theme.muted)
                        Text("Pinned")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Theme.body)
                    }
                    .textCase(nil)
                    .listRowInsets(EdgeInsets(top: 0, leading: Self.margin + 4, bottom: 6, trailing: Self.margin))
                    .accessibilityIdentifier("boards.pinned.header")
                }
            }

            Section {
                ForEach(entries) { entry in
                    switch entry {
                    case .folder(let folder, let members):
                        folderRows(boards: boards, folder: folder, members: members)
                    case .board(let board):
                        boardRow(
                            boards: boards,
                            board: board,
                            first: isFirstInRun(entry, entries: entries),
                            last: isLastInRun(entry, entries: entries),
                            indented: false,
                            showPinBadge: board.isPinned,
                            identifierPrefix: "boards.row"
                        )
                    }
                }
            } header: {
                if !pinned.isEmpty {
                    Text("All Boards")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.body)
                        .textCase(nil)
                        .listRowInsets(EdgeInsets(top: 0, leading: Self.margin + 4, bottom: 6, trailing: Self.margin))
                }
            }
        }
        .listStyle(.grouped)
        .listSectionSpacing(wide ? 16 : 18)
        .environment(\.defaultMinListRowHeight, wide ? 44 : 46)
        .scrollContentBackground(.hidden)
        .refreshable { await boards.refresh() }
        .accessibilityIdentifier("boards.list")
        .onChange(of: wide ? boards.selectedId == nil : false, initial: true) { _, empty in
            // Read again: a Board link may have selected its Board since this was noted.
            if empty, boards.selectedId == nil {
                boards.selectedId = pinned.first?.id ?? firstBoard(in: entries)?.id
            }
        }
    }

    @ViewBuilder
    private func folderRows(boards: TeamBoardsStore, folder: TeamBoardFolder, members: [TeamBoardSummary]) -> some View {
        let expanded = boards.isFolderExpanded(folder.id)
        let showsChildren = expanded && !members.isEmpty

        Button {
            withAnimation(.snappy(duration: 0.2)) {
                boards.toggleFolder(folder.id)
            }
        } label: {
            HStack(spacing: 10) {
                LucideIcon(expanded ? "chevron-down" : "chevron-right", size: 13)
                    .foregroundStyle(Theme.muted)
                LucideIcon("folder", size: 16)
                    .foregroundStyle(Theme.muted)
                Text(folder.name)
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Theme.heading)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 8)
                Text(members.count, format: .number)
                    .font(.system(size: 13).monospacedDigit())
                    .foregroundStyle(Theme.muted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowInsets(EdgeInsets(top: 0, leading: Self.margin + 14, bottom: 0, trailing: Self.margin + 14))
        .listRowBackground(BoardCardBackground(first: true, last: !showsChildren, selected: false))
        .listRowSeparator(.hidden)
        .accessibilityIdentifier("boards.folder.\(folder.id)")
        .accessibilityValue(expanded ? "Expanded" : "Collapsed")

        if showsChildren {
            ForEach(members) { board in
                boardRow(
                    boards: boards,
                    board: board,
                    first: false,
                    last: board.id == members.last?.id,
                    indented: true,
                    showPinBadge: board.isPinned,
                    identifierPrefix: "boards.row"
                )
            }
        }
    }

    private func boardRow(
        boards: TeamBoardsStore,
        board: TeamBoardSummary,
        first: Bool,
        last: Bool,
        indented: Bool,
        showPinBadge: Bool,
        identifierPrefix: String
    ) -> some View {
        Button {
            boards.selectedId = board.id
        } label: {
            HStack(spacing: 10) {
                Image("home-tab-boards")
                    .resizable()
                    .scaledToFit()
                    .frame(width: 15, height: 15)
                    .foregroundStyle(Theme.muted)
                    .accessibilityHidden(true)
                Text(board.title)
                    .font(.system(size: 15))
                    .foregroundStyle(Theme.heading)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 8)
                if showPinBadge {
                    LucideIcon("pin", size: 12)
                        .foregroundStyle(Theme.muted)
                }
                if !wide {
                    LucideIcon("chevron-right", size: 12)
                        .foregroundStyle(Theme.faint)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowInsets(EdgeInsets(
            top: 0,
            leading: Self.margin + (indented ? 36 : 14),
            bottom: 0,
            trailing: Self.margin + 14
        ))
        .listRowBackground(BoardCardBackground(
            first: first,
            last: last,
            selected: wide && boards.selectedId == board.id
        ))
        .listRowSeparator(.hidden)
        .accessibilityIdentifier("\(identifierPrefix).\(board.id)")
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            if TeamBoardSummary.canEdit(access: board.access, teamWriter: canEdit) {
                Button {
                    Task { await boards.togglePin(board) }
                } label: {
                    Label(board.isPinned ? "Unpin" : "Pin", systemImage: board.isPinned ? "pin.slash" : "pin")
                }
                .tint(Theme.link)
            }
        }
        .contextMenu {
            if TeamBoardSummary.canEdit(access: board.access, teamWriter: canEdit) {
                Button {
                    Task { await boards.togglePin(board) }
                } label: {
                    DesignLabel(board.isPinned ? "Unpin" : "Pin", systemImage: board.isPinned ? "pin.slash" : "pin")
                }
            }
        }
    }

    /// Consecutive top-level boards (outside folders) share one card group, matching `InboxPage`.
    private func isFirstInRun(_ entry: TeamBoardOrder.Entry, entries: [TeamBoardOrder.Entry]) -> Bool {
        guard let idx = entries.firstIndex(of: entry), idx > 0 else { return true }
        if case .folder = entries[idx - 1] { return true }
        return false
    }

    private func isLastInRun(_ entry: TeamBoardOrder.Entry, entries: [TeamBoardOrder.Entry]) -> Bool {
        guard let idx = entries.firstIndex(of: entry), idx + 1 < entries.count else { return true }
        if case .folder = entries[idx + 1] { return true }
        return false
    }

    private func firstBoard(in entries: [TeamBoardOrder.Entry]) -> TeamBoardSummary? {
        for entry in entries {
            switch entry {
            case .board(let board): return board
            case .folder(_, let members):
                if let first = members.first { return first }
            }
        }
        return nil
    }
}

/// Rounded card row background matching `InboxPage`'s visual language.
private struct BoardCardBackground: View {
    let first: Bool
    let last: Bool
    let selected: Bool

    var body: some View {
        UnevenRoundedRectangle(
            topLeadingRadius: first ? 14 : 0,
            bottomLeadingRadius: last ? 14 : 0,
            bottomTrailingRadius: last ? 14 : 0,
            topTrailingRadius: first ? 14 : 0,
            style: .continuous
        )
        .fill(selected ? Theme.selected : Theme.surface)
        .overlay(alignment: .bottom) {
            if !last { Theme.separator.frame(height: 0.5).padding(.leading, 14) }
        }
        .padding(.horizontal, 16)
    }
}
