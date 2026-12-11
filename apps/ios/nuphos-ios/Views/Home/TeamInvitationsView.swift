import SwiftUI

/// Invitations to join a team, a card each with Accept and Reject. Accepting joins the team, reads
/// the teams again and switches to it.
struct TeamInvitationsList: View {
    @Environment(AgentStore.self) private var store
    let invitations: [TeamInvitation]
    /// The invitations are still being read: cards stand in for them.
    var loading = false
    /// Called with an invitation once it is no longer pending, and the team when this account joined it.
    var onAnswered: (TeamInvitation, Team?) -> Void
    @State private var answering: String?
    @State private var failures: [String: Failure] = [:]

    /// What went wrong with one invitation's answer, and which answer to try again.
    private struct Failure {
        let accept: Bool
        let message: String
    }

    var body: some View {
        VStack(spacing: 12) {
            if loading && invitations.isEmpty {
                TeamInvitationSkeleton()
                TeamInvitationSkeleton()
            }
            ForEach(invitations) { invitation in
                TeamInvitationCard(
                    invitation: invitation,
                    busy: answering == invitation.id,
                    locked: answering != nil,
                    failure: failures[invitation.id]?.message,
                    onAnswer: { answer(invitation, accept: $0) },
                    onRetry: { answer(invitation, accept: failures[invitation.id]?.accept ?? true) }
                )
            }
        }
    }

    private func answer(_ invitation: TeamInvitation, accept: Bool) {
        answering = invitation.id
        failures[invitation.id] = nil
        Task {
            defer { answering = nil }
            var answeredElsewhere = false
            do {
                try await NuphosAPI.answerInvitation(token: store.token, id: invitation.id, accept: accept)
            } catch {
                // Answered or withdrawn meanwhile: the list is stale, not the action wrong.
                guard case AgentChatAPI.Conflict.other(let code, _, _) = error, code == "invitation_not_found" else {
                    failures[invitation.id] = Failure(accept: accept, message: error.localizedDescription)
                    return
                }
                answeredElsewhere = true
            }
            guard accept else { return onAnswered(invitation, nil) }
            await store.loadTeams()
            let team = store.teams.first { $0.id == invitation.teamId }
            // A reload that failed, or joined one begun before the accept, leaves the team out. Keep the
            // card: accepting it again answers 404, which drops it and reads the teams once more.
            if let team { store.select(team: team) } else if !answeredElsewhere {
                failures[invitation.id] = Failure(accept: true, message: String(localized: "Couldn't refresh your teams. Try again."))
                return
            }
            onAnswered(invitation, team)
        }
    }
}

/// One invitation: who invited you to what, and the two answers.
private struct TeamInvitationCard: View {
    let invitation: TeamInvitation
    let busy: Bool
    /// Another card's answer is out, so this one waits.
    let locked: Bool
    let failure: String?
    var onAnswer: (Bool) -> Void
    var onRetry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 12) {
                TeamAvatar(team: invitation.asTeam, size: 48, tint: Theme.sunken, ringed: true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(invitation.teamName).font(.headline).foregroundStyle(Theme.heading).lineLimit(2)
                    if let detail = TeamInvitationText.detail(for: invitation) {
                        Text(detail).font(.footnote).foregroundStyle(Theme.muted)
                    }
                }
                Spacer(minLength: 0)
            }
            if let failure {
                Text(failure).font(.footnote).foregroundStyle(Theme.attention).fixedSize(horizontal: false, vertical: true)
            }
            // Side by side, or stacked with the filled one first when the labels outgrow the row.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { reject; accept }
                VStack(spacing: 8) { accept; reject }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .raisedCard()
    }

    private var reject: some View {
        Button { onAnswer(false) } label: { Text("Reject").frame(maxWidth: .infinity) }
            .buttonStyle(InvitationSecondaryButtonStyle())
            .disabled(locked)
    }

    /// Keeps its size while the answer is out, so the card does not jump; after a failure it tries again.
    private var accept: some View {
        Button { if failure == nil { onAnswer(true) } else { onRetry() } } label: {
            ZStack {
                Group { if failure == nil { Text("Accept") } else { Text("Retry") } }.opacity(busy ? 0 : 1)
                if busy { ProgressView().tint(Theme.surface) }
            }
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(DesignPrimaryButtonStyle(minimumHeight: 44))
        .disabled(locked && !busy)
        .allowsHitTesting(!busy)
    }
}

/// The quieter answer beside the filled one: the sunken fill, the heading's ink.
private struct InvitationSecondaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.callout.weight(.medium))
            .padding(.horizontal, 16)
            .frame(minHeight: 44)
            .foregroundStyle(enabled ? Theme.heading : Theme.muted)
            .background(Theme.sunken, in: RoundedRectangle(cornerRadius: Theme.Radius.button))
            .scaleEffect(configuration.isPressed && enabled ? 0.97 : 1)
    }
}

enum TeamInvitationText {
    static func roleName(_ role: String?) -> String? {
        switch role {
        case "ADMINISTRATOR": return String(localized: "Administrator")
        case "EDITOR": return String(localized: "Editor")
        case "VIEWER": return String(localized: "Viewer")
        default: return nil
        }
    }

    /// "Editor · invited 2 days ago"; whichever half is unknown is left out.
    static func detail(for invitation: TeamInvitation, now: Date = .now) -> String? {
        let role = roleName(invitation.role)
        var when: String?
        if let date = invitation.invitedDate {
            let relative = RelativeDateTimeFormatter()
            // The language the rest of the line is shown in; English in tests.
            relative.locale = Locale(identifier: Bundle.main.preferredLocalizations.first ?? "en")
            when = relative.localizedString(for: min(date, now), relativeTo: now)
        }
        switch (role, when) {
        case let (role?, when?): return String(localized: "\(role) · invited \(when)")
        case let (role?, nil): return role
        case let (nil, when?): return String(localized: "Invited \(when)")
        case (nil, nil): return nil
        }
    }
}

/// A card's place while the invitations are read.
struct TeamInvitationSkeleton: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 12) {
                RoundedRectangle(cornerRadius: 12).fill(Theme.sunken).frame(width: 48, height: 48)
                VStack(alignment: .leading, spacing: 8) {
                    RoundedRectangle(cornerRadius: 4).fill(Theme.sunken).frame(width: 140, height: 14)
                    RoundedRectangle(cornerRadius: 4).fill(Theme.sunken).frame(width: 96, height: 10)
                }
                Spacer(minLength: 0)
            }
            HStack(spacing: 8) {
                RoundedRectangle(cornerRadius: Theme.Radius.button).fill(Theme.sunken).frame(height: 44)
                RoundedRectangle(cornerRadius: Theme.Radius.button).fill(Theme.sunken).frame(height: 44)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .raisedCard()
        .accessibilityHidden(true)
    }
}

/// The Home entry for invitations: a card naming the team that invited you, or counting them, that
/// opens them.
struct TeamInvitationsBanner: View {
    let invitations: [TeamInvitation]
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                avatars
                Text(title).font(.callout.weight(.medium)).foregroundStyle(Theme.heading).lineLimit(2)
                Spacer(minLength: 8)
                Text("Review").font(.callout.weight(.medium)).foregroundStyle(Theme.link)
                Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Theme.muted).accessibilityHidden(true)
            }
            .padding(.horizontal, 16).padding(.vertical, 10).frame(minHeight: 56)
            .raisedCard()
            .padding(.horizontal, 16).padding(.vertical, 8)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityIdentifier("invitations.banner")
    }

    private var title: String {
        if invitations.count == 1, let invitation = invitations.first, !invitation.teamName.isEmpty {
            return String(localized: "\(invitation.teamName) invited you")
        }
        if invitations.count == 1 { return String(localized: "You have a team invitation") }
        return String(localized: "\(invitations.count) team invitations")
    }

    /// The team's own avatar for one invitation; the first few, overlapping, for several.
    @ViewBuilder private var avatars: some View {
        if invitations.count == 1, let invitation = invitations.first {
            TeamAvatar(team: invitation.asTeam, size: 32, tint: Theme.sunken, ringed: true)
        } else {
            HStack(spacing: -10) {
                ForEach(Array(invitations.prefix(3).enumerated()), id: \.element.id) { _, invitation in
                    TeamAvatar(team: invitation.asTeam, size: 28, tint: Theme.sunken, ringed: true)
                        .overlay(RoundedRectangle(cornerRadius: 7).stroke(Theme.raised, lineWidth: 2))
                }
            }
        }
    }
}

/// Nothing to answer: what shows up here.
struct TeamInvitationsEmpty: View {
    var body: some View {
        VStack(spacing: 12) {
            LucideIcon("users", size: 32).foregroundStyle(Theme.muted).accessibilityHidden(true)
            Text("No pending invitations").font(.title3.weight(.semibold)).foregroundStyle(Theme.heading)
            Text("An invitation to join a team shows up here.")
                .font(.callout).foregroundStyle(Theme.body).multilineTextAlignment(.center)
        }
        .padding(32).frame(maxWidth: .infinity)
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
                    TeamInvitationsEmpty()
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
        .presentationDetents([.medium, .large])
    }
}
