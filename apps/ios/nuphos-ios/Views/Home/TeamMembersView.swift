import SwiftUI

/// The people in a team and its invitations. Anyone can read the list and leave; an administrator also
/// invites by email and changes or removes members. The backend decides what is allowed (the owner
/// and the last administrator are protected), so a refusal is shown in words rather than guarded here.
struct TeamMembersSheet: View {
    let store: AgentStore
    let team: Team
    @Environment(AuthSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var members: [TeamMember] = []
    @State private var invitations: [SentInvitation] = []
    @State private var loadGeneration = 0
    @State private var loaded = false
    @State private var busy = false
    @State private var leavePending = false
    @State private var error: String?
    @State private var notice: String?
    @State private var inviting = false
    @State private var removing: TeamMember?
    @State private var changingRole: RoleChange?
    @State private var cancelling: SentInvitation?
    @State private var leaving = false

    private var isAdmin: Bool { team.isAdministrator }
    private var me: String? { session.user?.id }

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
            List {
                // The result of a change shows at the top, so scroll back to it from a row below.
                if error != nil || notice != nil {
                    Section {
                        if let error { Text(error).font(.footnote).foregroundStyle(Theme.attention) }
                        if let notice { Text(notice).font(.footnote).foregroundStyle(Theme.body) }
                    }
                    .listRowBackground(Theme.surface).id("status")
                }
                Section {
                    ForEach(members.filter { !$0.isRemoved }) { member in memberRow(member) }
                    if isAdmin {
                        Button { inviting = true } label: {
                            Label { Text("Invite by email") } icon: { Image("lucide-user-plus").renderingMode(.template) }
                                .foregroundStyle(Theme.link)
                        }
                        .disabled(busy)
                        .accessibilityIdentifier("invite-by-email")
                    }
                } header: { Text("Members") }
                .listRowBackground(Theme.surface)
                if isAdmin, !invitations.isEmpty {
                    Section {
                        ForEach(invitations) { invitation in invitationRow(invitation) }
                    } header: { Text("Sent invitations") }
                    .listRowBackground(Theme.surface)
                }
                if me != nil, team.isOwner != true {
                    Section {
                        Button(role: .destructive) { leaving = true } label: {
                            Label { Text("Leave team") } icon: { Image("lucide-log-out").renderingMode(.template) }
                                .foregroundStyle(Theme.attention)
                        }
                        .disabled(busy).accessibilityIdentifier("leave-team")
                    }
                    .listRowBackground(Theme.surface)
                }
            }
            .onChange(of: error ?? notice) { _, message in
                if message != nil { withAnimation { proxy.scrollTo("status", anchor: .top) } }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .navigationTitle("Team members")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { LucideIcon("x") }
                        .accessibilityLabel("Close")
                        .disabled(leavePending)
                }
            }
            .overlay { if !loaded { ProgressView() } }
            .task { await load() }
            .sheet(isPresented: $inviting) {
                InviteByEmailSheet(store: store, team: team) { sent in
                    error = nil
                    notice = sent
                    Task { await load() }
                }
            }
            .confirmationDialog(changingRole.map { String(localized: "Change \($0.member.displayName) to \($0.role.title)?") } ?? "", isPresented: Binding(get: { changingRole != nil }, set: { if !$0 { changingRole = nil } }), titleVisibility: .visible, presenting: changingRole) { change in
                Button(change.role.title) { run { try await setRole(change.member, change.role) } }
            } message: { change in
                if let summary = TeamInvitationText.summary(change.role.rawValue) { Text(summary) }
            }
            .confirmationDialog("Remove this member?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible, presenting: removing) { member in
                Button("Remove \(member.displayName)", role: .destructive) { run { try await remove(member) } }
            } message: { member in
                Text("\(member.displayName) loses access to \(team.name).")
            }
            .confirmationDialog("Cancel this invitation?", isPresented: Binding(get: { cancelling != nil }, set: { if !$0 { cancelling = nil } }), titleVisibility: .visible, presenting: cancelling) { invitation in
                Button("Cancel invitation", role: .destructive) { run { try await cancel(invitation) } }
                Button("Keep", role: .cancel) {}
            } message: { invitation in
                Text("\(invitation.inviteeEmail) will no longer be able to join with it.")
            }
            .confirmationDialog("Leave \(team.name)?", isPresented: $leaving, titleVisibility: .visible) {
                Button("Leave team", role: .destructive) {
                    // Dismissal reloads the team list, so it must wait for the server.
                    leavePending = true
                    run { try await leave() }
                }
            } message: {
                Text("You lose access to its Bots and runtimes until someone invites you again.")
            }
            }
        }
        .interactiveDismissDisabled(leavePending)
    }

    private func memberRow(_ member: TeamMember) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(member.id == me ? String(localized: "\(member.displayName) (you)") : member.displayName)
                    .font(.callout).foregroundStyle(Theme.heading).lineLimit(1)
                if !member.email.isEmpty, member.email != member.displayName {
                    Text(member.email).font(.footnote).foregroundStyle(Theme.muted).lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            if isAdmin, member.id != me {
                Menu {
                    ForEach(TeamRole.allCases) { role in
                        // A menu cuts a role's summary short, so the confirmation says it in full (#6839).
                        Button { if role != TeamRole.named(member.role) { changingRole = RoleChange(member: member, role: role) } } label: {
                            if role == TeamRole.named(member.role) { Label(role.title, systemImage: "checkmark") } else { Text(role.title) }
                        }
                    }
                    Divider()
                    Button("Remove from team", role: .destructive) { removing = member }
                } label: {
                    HStack(spacing: 4) {
                        Text(TeamRole.named(member.role).title).font(.callout)
                        LucideIcon("chevrons-up-down", size: 14)
                    }
                    .foregroundStyle(Theme.muted).frame(minHeight: 44)
                }
                .disabled(busy)
                .accessibilityLabel(Text(member.displayName) + Text(verbatim: ", ") + Text(TeamRole.named(member.role).title))
                .accessibilityIdentifier("member-menu-\(member.id)")
            } else {
                Text(TeamRole.named(member.role).title).font(.callout).foregroundStyle(Theme.muted)
            }
        }
        .frame(minHeight: 44)
        .swipeActions {
            if isAdmin, member.id != me {
                Button("Remove", role: .destructive) { removing = member }.tint(.red)
            }
        }
    }

    /// Resend and cancel are a swipe away, and in the row's menu for anyone who does not swipe.
    private func invitationRow(_ invitation: SentInvitation) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(invitation.inviteeEmail).font(.callout).foregroundStyle(Theme.heading).lineLimit(1)
                Text(TeamRole.named(invitation.role).title).font(.footnote).foregroundStyle(Theme.muted)
            }
            Spacer(minLength: 8)
            Menu {
                Button { run { try await resend(invitation) } } label: { Label("Resend", image: "lucide-rotate-cw") }
                Button(role: .destructive) { cancelling = invitation } label: { Label("Cancel invitation", image: "lucide-x") }
            } label: {
                LucideIcon("ellipsis").foregroundStyle(Theme.muted).frame(width: 44, height: 44).contentShape(.rect)
            }
            .disabled(busy)
            .accessibilityLabel(Text("More") + Text(verbatim: ", ") + Text(invitation.inviteeEmail))
            .accessibilityIdentifier("invitation-menu-\(invitation.id)")
        }
        .swipeActions {
            Button("Cancel", role: .destructive) { cancelling = invitation }.tint(.red)
            Button("Resend") { run { try await resend(invitation) } }.tint(.blue)
        }
    }

    // MARK: Actions

    /// One change at a time. A refusal is shown; one that means the list is out of date reads it again.
    private func run(_ action: @escaping () async throws -> Void) {
        busy = true
        error = nil
        notice = nil
        Task {
            defer { busy = false }
            do { try await action() } catch {
                self.error = TeamRosterError.message(for: error)
                if TeamRosterError.isStale(error) { await load() }
            }
        }
    }

    private func load() async {
        loadGeneration += 1
        let generation = loadGeneration
        do {
            let people = try await NuphosAPI.teamMembers(token: store.token, teamId: team.id, includeRemoved: false)
            guard generation == loadGeneration, !Task.isCancelled else { return }
            members = people
            if isAdmin {
                let pending = try await NuphosAPI.sentInvitations(token: store.token, teamId: team.id)
                guard generation == loadGeneration, !Task.isCancelled else { return }
                invitations = pending
            }
        } catch {
            guard generation == loadGeneration, !Task.isCancelled else { return }
            self.error = error.localizedDescription
        }
        loaded = true
    }

    private func resend(_ invitation: SentInvitation) async throws {
        let delivered = try await NuphosAPI.resendInvitation(token: store.token, teamId: team.id, id: invitation.id)
        notice = delivered ? String(localized: "Invitation sent again to \(invitation.inviteeEmail).") : undelivered(invitation.inviteeEmail)
    }

    private func cancel(_ invitation: SentInvitation) async throws {
        try await NuphosAPI.cancelInvitation(token: store.token, teamId: team.id, id: invitation.id)
        await load()
    }

    private func setRole(_ member: TeamMember, _ role: TeamRole) async throws {
        try await NuphosAPI.setRole(token: store.token, teamId: team.id, memberId: member.id, role: role)
        await load()
    }

    private func remove(_ member: TeamMember) async throws {
        try await NuphosAPI.removeMember(token: store.token, teamId: team.id, memberId: member.id)
        await load()
    }

    private func leave() async throws {
        defer { leavePending = false }
        try await NuphosAPI.leaveTeam(token: store.token, teamId: team.id)
        // The sheet's onDismiss reloads the teams; doing it here would re-render this sheet under another team.
        dismiss()
    }
}

/// A role picked from a member's menu, waiting for the administrator to confirm it.
private struct RoleChange {
    let member: TeamMember
    let role: TeamRole
}

/// An address and a role, sent from the top bar as iOS sends a new message. The sheet stays until the
/// server answers, so a refusal shows under the address it refused.
private struct InviteByEmailSheet: View {
    let store: AgentStore
    let team: Team
    let sent: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var role = TeamRole.editor
    @State private var sending = false
    @State private var failure: String?
    @FocusState private var focused: Bool

    private var address: String { email.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var valid: Bool { address.wholeMatch(of: /[^@\s]+@[^@\s]+\.[^@\s]+/) != nil }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Email address", text: $email)
                        .textContentType(.emailAddress).keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .submitLabel(.send).onSubmit { if valid { send() } }
                        .focused($focused)
                        .accessibilityIdentifier("invite-email")
                    Picker("Role", selection: $role) {
                        ForEach(TeamRole.allCases) { Text($0.title).tag($0) }
                    }
                    // The chosen role in one line, and a link to what each role can do.
                    if let summary = TeamInvitationText.summary(role.rawValue) {
                        RoleSummary(summary: summary)
                    }
                } footer: {
                    if let failure { Text(failure).foregroundStyle(Theme.attention) }
                }
                .listRowBackground(Theme.surface)
            }
            .disabled(sending)
            .scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .navigationTitle("Invite by email")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CancelToolbarButton { dismiss() }.disabled(sending) }
                ToolbarItem(placement: .confirmationAction) {
                    if sending {
                        ProgressView()
                    } else {
                        Button("Send", action: send).disabled(!valid).accessibilityIdentifier("send-invitation")
                    }
                }
            }
            .interactiveDismissDisabled(sending)
            .task { focused = true }
        }
    }

    private func send() {
        let address = address
        sending = true
        failure = nil
        Task {
            defer { sending = false }
            do {
                let delivered = try await NuphosAPI.invite(token: store.token, teamId: team.id, email: address, role: role)
                sent(delivered ? String(localized: "Invitation sent to \(address).") : undelivered(address))
                dismiss()
            } catch {
                failure = TeamRosterError.message(for: error)
            }
        }
    }
}

/// The invitation exists but no email went out, so the invitee has to be told another way.
private func undelivered(_ address: String) -> String {
    String(localized: "The invitation for \(address) was created, but its email could not be sent. Tell them to join from the Nuphos app.")
}
