import SwiftUI

/// "+" → New Group Chat, as Desktop's dialog: a name and who is in it, and nothing
/// exists until Create. Picking nobody is fine; people and Bots join later from Members.
/// It stays open, with the name and picks, when the chat could not be made.
struct NewGroupChatSheet: View {
    let created: (ChannelSession) -> Void
    @Environment(AgentStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var members: [TeamMember]?
    @State private var picked: Set<String> = []
    @State private var search = ""
    @State private var creating = false
    @State private var failure: String?

    /// The viewer's own Bots: only a Bot's owner may add it.
    private var bots: [AgentConversation] {
        let query = search.trimmingCharacters(in: .whitespaces)
        return store.bots.addable(to: []).filter { query.isEmpty || $0.displayTitle.localizedCaseInsensitiveContains(query) }
    }
    private var nobody: Bool {
        store.bots.addable(to: []).isEmpty && members?.contains { $0.id != store.userId && !$0.isRemoved } == false
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField("Name (optional)", text: $name)
                        // Counted in UTF-16, as the server and Desktop count; whole characters go.
                        .onChange(of: name) { while name.utf16.count > 200 { name.removeLast() } }
                } footer: {
                    Text("Without a name, the chat is called by the people in it.")
                }
                if nobody {
                    ContentUnavailableView {
                        Label { Text("It’s just you for now") } icon: { Image("lucide-users").renderingMode(.template) }
                    } description: {
                        Text("No one else is in \(store.selectedTeam?.name ?? "") and you have no Bots yet. Create the chat now and add people or Bots later from Members.")
                    }
                    .listRowBackground(Color.clear)
                } else {
                    if !bots.isEmpty {
                        Section {
                            ForEach(bots) { bot in
                                Button { toggle(bot.sessionId) } label: {
                                    HStack(spacing: 12) {
                                        AgentAvatar(agentId: bot.sessionId, runtime: bot.agentRuntime, size: 28)
                                        Text(bot.displayTitle).foregroundStyle(Theme.heading).lineLimit(1)
                                        Spacer(minLength: 8)
                                        PickMark(on: picked.contains(bot.sessionId))
                                    }
                                }
                                .accessibilityAddTraits(picked.contains(bot.sessionId) ? .isSelected : [])
                            }
                        } header: {
                            Text("Your Bots")
                        } footer: {
                            Text("Adding your Bot lets everyone here talk to it. Anything that needs approval still waits for you in its own chat.")
                        }
                    }
                    Section {
                        if let members {
                            InviteRows(members: members, joined: Set([store.userId].compactMap { $0 }), search: search, pending: nil, picked: picked) {
                                toggle($0.id)
                            }
                        } else {
                            ProgressView().frame(maxWidth: .infinity)
                        }
                    } header: {
                        if let team = store.selectedTeam { Text(team.name) }
                    }
                }
            }
            .disabled(creating)
            .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search teammates and Bots")
            .navigationTitle("New Group Chat")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CancelToolbarButton { dismiss() }.disabled(creating) }
                ToolbarItem(placement: .confirmationAction) {
                    if creating { ProgressView() } else { Button("Create", action: create) }
                }
            }
            .alert("Couldn’t create the group chat", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("\(failure ?? "") Nothing was created; your name and picks are kept, so you can try again.")
            }
            .task {
                guard members == nil, let team = store.selectedTeam?.id else { return }
                members = (try? await NuphosAPI.teamMembers(token: store.token, teamId: team, includeRemoved: false)) ?? []
            }
        }
        // Gone mid-create, the chat it makes would open after some later sheet instead.
        .interactiveDismissDisabled(creating)
        .presentationDetents([.large])
        .presentationSizing(.form)
    }

    private func toggle(_ id: String) {
        if picked.remove(id) == nil { picked.insert(id) }
    }

    private func create() {
        let botIds = Set(store.bots.map(\.sessionId))
        creating = true
        Task {
            defer { creating = false }
            do {
                guard let chat = try await store.createGroupChat(
                    title: name.trimmingCharacters(in: .whitespacesAndNewlines),
                    people: picked.filter { !botIds.contains($0) }.sorted(),
                    bots: picked.filter { botIds.contains($0) }.sorted()
                ) else { return }
                created(chat)
                dismiss()
            } catch {
                failure = error.localizedDescription
            }
        }
    }
}
