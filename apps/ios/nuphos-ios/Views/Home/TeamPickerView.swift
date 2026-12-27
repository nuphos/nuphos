import SwiftUI

struct TeamPickerView: View {
    let store: AgentStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        List {
            Section {
                ForEach(store.teams) { team in
                    Button {
                        store.select(team: team)
                        dismiss()
                    } label: {
                        HStack(spacing: 12) {
                            TeamSelectionLabel(team: team)
                            if store.selectedTeam?.id == team.id {
                                LucideIcon("check")
                                    .foregroundStyle(Theme.heading)
                                    .accessibilityLabel("Current team")
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(store.selectedTeam?.id == team.id ? .isSelected : [])
                }
            }
            .listRowBackground(Theme.surface)
        }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .navigationTitle("Team")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct TeamSelectionLabel: View {
    let team: Team

    var body: some View {
        HStack(spacing: 12) {
            TeamAvatar(team: team, size: 28)
            Text(team.name)
                .font(.body.weight(.medium)).foregroundStyle(Theme.heading)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(minHeight: 36)
    }
}

/// Team identity, shown in the Account sheet's Team section and wherever a team is listed.
struct TeamAvatar: View {
    let team: Team
    var size: CGFloat = 24
    /// The placeholder's background.
    var tint: Color = Theme.heading.opacity(0.10)
    /// A thin ring around the image, for an avatar shown on a card.
    var ringed = false

    var body: some View {
        CachedAsyncImage(url: team.avatarUrl.flatMap(URL.init(string:))) { image in
            image.resizable().scaledToFill()
        } placeholder: {
            ZStack {
                tint
                Text(String(team.name.prefix(2)).uppercased())
                    .font(.system(size: size * 0.4, weight: .semibold))
                    .foregroundStyle(Theme.body)
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: size * 0.25))
        .overlay { if ringed { RoundedRectangle(cornerRadius: size * 0.25).strokeBorder(Theme.hairline, lineWidth: 1) } }
        .accessibilityHidden(true)
    }
}
