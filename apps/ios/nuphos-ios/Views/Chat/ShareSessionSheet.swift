import SwiftUI

/// The backend refuses an invite with `computer_use_required` while an invitee
/// cannot use the session's computer, until the invite confirms giving them `use` of it.
enum ComputerUse {
    static func needsConfirmation(_ error: Error) -> Bool {
        if case AgentChatAPI.Conflict.other(code: "computer_use_required", _, _) = error { return true }
        return false
    }
}

/// Who may open this session — the desktop's Share card
/// (`SessionParticipants.tsx`). Inviting someone who cannot use the session's
/// computer asks before giving them use of it. Only the owner changes any of
/// it; everyone else sees who is here and what they may do.
struct ShareSessionSheet: View {
    let session: ChatSession

    @Environment(AuthSession.self) private var auth
    @Environment(\.dismiss) private var dismiss

    @State private var access: SessionAccess?
    @State private var members: [TeamMember]?
    @State private var membersError: String?
    /// An invite refused until it also gives this person use of the session's computer.
    @State private var needsComputer: (id: String, name: String)?
    @State private var search = ""
    /// What a request is changing: `access`, or a user id.
    @State private var pending: String?
    @State private var loadError: String?
    @State private var error: String?

    private var canManage: Bool { session.ownsChat }

    var body: some View {
        NavigationStack {
            List {
                if let link = SessionLink.url(teamId: session.teamId, sessionId: session.sessionId) {
                    Section {
                        ShareLink(item: link) { Label("Share link", image: "lucide-link") }
                    }
                    .listRowBackground(Theme.surface)
                }
                if let access {
                    sections(access)
                } else if let loadError {
                    Text(loadError).foregroundStyle(Theme.muted).listRowBackground(Theme.surface)
                } else {
                    ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .navigationTitle("Add people")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .alert("Couldn't update sharing", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
                Button("OK") { error = nil }
            } message: {
                Text(error ?? "")
            }
            .computerUseConfirmation($needsComputer, message: "Adding this person to the task also gives them use of this computer. Continue?") {
                invite($0, grantComputerUse: true)
            }
            .task {
                do { access = try await session.access("GET") } catch { if !Task.isCancelled { loadError = error.localizedDescription } }
            }
            .task {
                guard canManage else { return }
                do { members = try await session.teamMembers() } catch { if !Task.isCancelled { membersError = error.localizedDescription } }
            }
        }
        .tint(Theme.heading)
    }

    @ViewBuilder
    private func sections(_ access: SessionAccess) -> some View {
        Section {
            if canManage {
                Picker("Team access", selection: Binding(get: { access.generalAccess }, set: { value in
                    change("access") { try await session.access("PATCH", "access", body: ["generalAccess": value.rawValue]) }
                })) {
                    ForEach(SessionAccess.General.allCases.filter { $0 != .reply || access.generalAccess == .reply }, id: \.self) { Text($0.title).tag($0) }
                }
                .disabled(pending != nil)
            } else {
                LabeledContent("Team access") { Text(access.generalAccess.title) }
            }
        } header: {
            Text("General access")
        }
        .listRowBackground(Theme.surface)

        Section {
            ForEach(access.participants) { participant in
                participantRow(participant)
            }
        } header: {
            Text("In this task")
        } footer: {
            if !canManage { Text("Only the owner can change who has access.") }
        }
        .listRowBackground(Theme.surface)

        if canManage { inviteSection(joined: Set(access.participants.map(\.id))) }
    }

    private func participantRow(_ participant: SessionAccess.Participant) -> some View {
        let label: LocalizedStringKey = participant.canReply ? "Can reply" : "Can view"
        return HStack(spacing: 12) {
            AvatarView(user: participant.user, size: 28)
                .opacity(participant.deactivated == true ? 0.5 : 1)
            Text(participant.id == auth.user?.id ? "\(participant.user.displayName) (you)" : participant.user.displayName)
                .lineLimit(1)
            Spacer(minLength: 8)
            if participant.isOwner {
                Text("Owner").foregroundStyle(Theme.muted)
            } else if canManage {
                if pending == participant.id {
                    ProgressView()
                } else {
                    Menu {
                        if !participant.canReply {
                            // Inviting them again offers them use of the computer.
                            DesignButton("Let them reply", image: "lucide-message-circle") {
                                invite(participant.id, name: participant.user.displayName)
                            }
                        }
                        DesignButton("Remove", image: "lucide-user-minus", role: .destructive) {
                            change(participant.id) { try await session.access("DELETE", "participants/\(participant.id)") }
                        }
                    } label: {
                        HStack(spacing: 2) {
                            Text(label)
                            LucideIcon("chevrons-up-down").imageScale(.small)
                        }
                        .foregroundStyle(Theme.body)
                    }
                    .disabled(pending != nil)
                }
            } else {
                Text(label).foregroundStyle(Theme.muted)
            }
        }
    }

    private func inviteSection(joined: Set<String>) -> some View {
        Section {
            if let membersError {
                Text(membersError).foregroundStyle(Theme.muted)
            } else if let members {
                TextField("Search teammates", text: $search)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                InviteRows(members: members, joined: joined, search: search, pending: pending) {
                    invite($0.id, name: $0.displayName)
                }
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        } header: {
            Text("Add people")
        }
        .listRowBackground(Theme.surface)
    }

    /// Always says whether to give use of the computer: a request without it
    /// comes from a release that predates asking, and invites to read only.
    private func invite(_ id: String, name: String = "", grantComputerUse: Bool = false) {
        struct Body: Encodable { let userIds: [String]; let grantComputerUse: Bool }
        pending = id
        Task {
            defer { pending = nil }
            do {
                access = try await session.access("POST", body: Body(userIds: [id], grantComputerUse: grantComputerUse))
            } catch where !grantComputerUse && ComputerUse.needsConfirmation(error) {
                needsComputer = (id, name)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func change(_ key: String, _ request: @escaping () async throws -> SessionAccess) {
        pending = key
        Task {
            defer { pending = nil }
            do { access = try await request() } catch { self.error = error.localizedDescription }
        }
    }
}

/// The team's people not yet in, matching a search, each invited with a tap:
/// a Task's Add people sheet and a chat's Add people list. New Group Chat
/// passes `picked`: a tap there picks or unpicks, and each row says which.
struct InviteRows: View {
    let members: [TeamMember]
    let joined: Set<String>
    let search: String
    /// The person being invited, if any; every row waits for them.
    let pending: String?
    var picked: Set<String>? = nil
    let invite: (TeamMember) -> Void

    static func invitable(members: [TeamMember], joined: Set<String>, search: String) -> [TeamMember] {
        members.filter { !joined.contains($0.id) && !$0.isRemoved && matches(search, $0.displayName, $0.email) }
    }

    /// Whether `search` is empty or in one of `fields`.
    nonisolated static func matches(_ search: String, _ fields: String...) -> Bool {
        let query = search.trimmingCharacters(in: .whitespaces)
        return query.isEmpty || fields.contains { $0.localizedCaseInsensitiveContains(query) }
    }

    var body: some View {
        ForEach(Self.invitable(members: members, joined: joined, search: search)) { member in
            Button {
                invite(member)
            } label: {
                HStack(spacing: 12) {
                    AvatarView(user: member.asUser, size: 28)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(member.displayName).foregroundStyle(Theme.heading).lineLimit(1)
                        Text(member.email).font(.caption).foregroundStyle(Theme.muted).lineLimit(1)
                    }
                    Spacer(minLength: 8)
                    if pending == member.id { ProgressView() }
                    else if let picked { PickMark(on: picked.contains(member.id)) }
                    else { LucideIcon("circle-plus").foregroundStyle(Theme.brandText) }
                }
            }
            .disabled(pending != nil)
            .accessibilityAddTraits(picked?.contains(member.id) == true ? .isSelected : [])
        }
    }
}

extension View {
    /// Asks before an invite refused with `computer_use_required` is sent again giving use of the computer.
    func computerUseConfirmation(
        _ person: Binding<(id: String, name: String)?>, message: LocalizedStringKey, confirm: @escaping (String) -> Void
    ) -> some View {
        alert("Also give use of this computer?", isPresented: Binding(get: { person.wrappedValue != nil }, set: { if !$0 { person.wrappedValue = nil } }),
              presenting: person.wrappedValue) { person in
            Button("Continue") { confirm(person.id) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text(message)
        }
    }
}

/// Whether a row is picked: a filled check, or an empty ring.
struct PickMark: View {
    let on: Bool

    var body: some View {
        ZStack {
            if on {
                Circle().fill(Theme.heading)
                LucideIcon("check", size: 14).foregroundStyle(Theme.canvas)
            } else {
                Circle().strokeBorder(Theme.muted.opacity(0.5), lineWidth: 1.5)
            }
        }
        .frame(width: 24, height: 24)
        .accessibilityHidden(true)
    }
}
