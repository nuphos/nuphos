import SwiftUI

/// Invitations to join a team, each answered with Accept or Reject. Accepting joins the team, reads
/// the teams again and switches to it.
struct TeamInvitationsList: View {
    @Environment(AgentStore.self) private var store
    let invitations: [TeamInvitation]
    /// Called with an invitation once it is no longer pending, and the team when this account joined it.
    var onAnswered: (TeamInvitation, Team?) -> Void
    @State private var answering: String?
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(spacing: 0) {
                ForEach(invitations) { invitation in
                    HStack(spacing: 12) {
                        TeamAvatar(team: invitation.asTeam, size: 36)
                        Text(invitation.teamName).font(.callout).foregroundStyle(Theme.heading).lineLimit(2)
                        Spacer(minLength: 8)
                        if answering == invitation.id {
                            ProgressView()
                        } else {
                            Button("Reject") { answer(invitation, accept: false) }
                                .font(.callout).foregroundStyle(Theme.body).frame(minHeight: 44)
                            Button("Accept") { answer(invitation, accept: true) }
                                .font(.callout.weight(.medium)).foregroundStyle(Theme.link).frame(minHeight: 44)
                        }
                    }
                    .padding(.horizontal, 12)
                    .disabled(answering != nil)
                }
            }
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.Radius.card))
            if let error { Text(error).font(.footnote).foregroundStyle(Theme.attention) }
        }
    }

    private func answer(_ invitation: TeamInvitation, accept: Bool) {
        answering = invitation.id
        error = nil
        Task {
            defer { answering = nil }
            var answeredElsewhere = false
            do {
                try await NuphosAPI.answerInvitation(token: store.token, id: invitation.id, accept: accept)
            } catch {
                // Answered or withdrawn meanwhile: the list is stale, not the action wrong.
                guard case AgentChatAPI.Conflict.other(let code, _, _) = error, code == "invitation_not_found" else {
                    self.error = error.localizedDescription
                    return
                }
                answeredElsewhere = true
            }
            guard accept else { return onAnswered(invitation, nil) }
            await store.loadTeams()
            let team = store.teams.first { $0.id == invitation.teamId }
            // A reload that failed, or joined one begun before the accept, leaves the team out. Keep the
            // row: accepting it again answers 404, which drops it and reads the teams once more.
            if let team { store.select(team: team) } else if !answeredElsewhere {
                error = String(localized: "Couldn't refresh your teams. Try again.")
                return
            }
            onAnswered(invitation, team)
        }
    }
}

/// The Home entry for invitations: a bar that opens them.
struct TeamInvitationsBanner: View {
    let count: Int
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                LucideIcon("users").foregroundStyle(Theme.link)
                Text("Team invitations").font(.callout.weight(.medium)).foregroundStyle(Theme.heading)
                Spacer()
                Text("\(count)").font(.callout).foregroundStyle(Theme.muted)
                Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Theme.muted).accessibilityHidden(true)
            }
            .padding(.horizontal, 16).frame(minHeight: 48)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.Radius.card))
            .padding(.horizontal, 16).padding(.vertical, 8)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Team invitations")
        .accessibilityValue("\(count)")
    }
}

/// Every invitation waiting for an answer; closes once none is left.
struct TeamInvitationsSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Binding var invitations: [TeamInvitation]

    var body: some View {
        NavigationStack {
            ScrollView {
                if invitations.isEmpty {
                    Text("No pending invitations.").font(.callout).foregroundStyle(Theme.muted).padding(24)
                } else {
                    TeamInvitationsList(invitations: invitations) { answered, _ in
                        invitations.removeAll { $0.id == answered.id }
                        if invitations.isEmpty { dismiss() }
                    }.padding(16)
                }
            }
            .background(Theme.canvas)
            .navigationTitle("Team invitations")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { LucideIcon("x") }.accessibilityLabel("Close")
                }
            }
        }
    }
}
