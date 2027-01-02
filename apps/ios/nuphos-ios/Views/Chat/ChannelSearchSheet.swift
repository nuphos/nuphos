import SwiftUI

/// Search in a chat's ⋯: the messages with the words typed, newest first. A tap goes to the message.
struct ChannelSearchSheet: View {
    let search: ChannelSearch
    let onPick: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool
    @State private var typed = ""
    @State private var drawn = Self.page
    @State private var attempt = 0

    private static let page = 100

    private struct Reading: Equatable { let wanted: Bool, attempt: Int }
    private struct Matching: Equatable { let query: String, next: Int }

    private var query: String { typed.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            List {
                if !query.isEmpty {
                    ForEach(search.hits.prefix(drawn)) { hit in
                        Button { onPick(hit.id); dismiss() } label: { row(hit) }
                            .accessibilityIdentifier("search.hit")
                    }
                    if search.hits.count > drawn { Button("Show more") { drawn += Self.page } }
                    status
                }
            }
            .listStyle(.plain)
            .searchable(text: $typed, placement: .navigationBarDrawer(displayMode: .always), prompt: "Find in conversation")
            .searchFocused($focused)
            .autocorrectionDisabled()
            .navigationTitle("Search")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { LucideIcon("x") }.accessibilityLabel("Close")
                }
            }
        }
        .onAppear { focused = true }
        .onChange(of: query) { drawn = Self.page }
        .task(id: Reading(wanted: !query.isEmpty, attempt: attempt)) { if !query.isEmpty { await search.read() } }
        .task(id: Matching(query: query, next: search.next)) { await search.match(query) }
        .presentationDetents([.large])
        .presentationSizing(.form)
    }

    private func row(_ hit: ChannelSearch.Hit) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Text(hit.name).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                if let sentAt = hit.sentAt { Text(ChatTime.label(for: sentAt)).lineLimit(1).layoutPriority(1) }
            }
            .font(.footnote)
            .foregroundStyle(Theme.muted)
            Text(hit.excerpt.emphasized).font(.subheadline).foregroundStyle(Theme.body).lineLimit(2)
        }
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private var status: some View {
        Group {
            if search.failed {
                HStack {
                    Text("Could not load earlier messages").frame(maxWidth: .infinity, alignment: .leading)
                    Button("Retry") { attempt += 1 }.foregroundStyle(Theme.heading)
                }
            } else if !search.complete {
                HStack(spacing: 8) { ProgressView(); Text("Loading earlier messages…") }
            } else if search.hits.isEmpty {
                Text("No matches")
            }
            if search.unreadable { Text("Some messages could not be decrypted, so they were not searched.") }
        }
        .font(.footnote)
        .foregroundStyle(Theme.muted)
        .listRowSeparator(.hidden)
    }
}
