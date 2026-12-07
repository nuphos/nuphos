import SwiftUI

/// What an agent's integration question offers, in the transcript while it is open and in the
/// tool's detail: pick the connected account for this conversation, or add it in Connectors.
struct IntegrationActions: View {
    @Environment(AgentStore.self) private var store
    let part: ChatPart.ToolPart
    let session: ChatSession
    @State private var choosingCredentials = false
    @State private var showingConnectors = false

    /// A question naming only the member's own accounts has no team credential to pick.
    private var picksCredentials: Bool { !(part.integrationProviders ?? []).isEmpty }

    private var providers: [CredentialCatalog.Provider] {
        (part.integrationProviders ?? []).compactMap { id in
            CredentialCatalog.connectKeys[id].flatMap { key in CredentialCatalog.providers.first { $0.selectionKey == key } }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                Text(providers.count == 1 ? String(localized: "Connect \(providers[0].title)") : String(localized: "Connect apps to continue"))
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(Theme.heading)
                    .accessibilityAddTraits(.isHeader)
                Text(part.input?["question"]?.stringValue ?? "")
                    .font(.system(size: 14))
                    .foregroundStyle(Theme.muted)
                    .padding(.leading, 10)
                    .overlay(alignment: .leading) { Rectangle().fill(Theme.hairline).frame(width: 2) }
            }
            .padding(EdgeInsets(top: 14, leading: 16, bottom: 12, trailing: 16))
            ForEach(providers) { provider in
                HStack(spacing: 12) {
                    BrandLogo(name: provider.logo, size: 18)
                        .frame(width: 34, height: 34)
                        .background(Theme.control, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                    Text(provider.title).font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.heading)
                    Spacer(minLength: 8)
                    if session.ownsChat {
                        Button("Choose") { choosingCredentials = true }
                            .buttonStyle(.plain)
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(Theme.chatCanvas)
                            .padding(.horizontal, 16).frame(minHeight: 36)
                            .background(Theme.heading, in: Capsule())
                            .accessibilityIdentifier("integration.chooseCredentials")
                    } else {
                        Text("Owner only").font(Theme.Text.caption).foregroundStyle(Theme.muted)
                    }
                }
                .padding(.horizontal, 16).padding(.vertical, 10)
                .overlay(alignment: .top) { Rectangle().fill(Theme.hairline.opacity(0.6)).frame(height: 0.5) }
            }
            Button { showingConnectors = true } label: {
                HStack(spacing: 6) {
                    Text(store.selectedTeam?.isAdministrator == true ? "Not connected yet? Open Connectors" : "Not connected yet? Ask an administrator")
                    LucideIcon("arrow-up-right").font(.system(size: 11, weight: .semibold))
                }
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(Theme.muted)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .padding(.horizontal, 16)
                .overlay(alignment: .top) { Rectangle().fill(Theme.hairline.opacity(0.6)).frame(height: 0.5) }
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("integration.openConnectors")
            if let error = session.error {
                Text(error).font(Theme.Text.caption).foregroundStyle(.red).padding(.horizontal, 16).padding(.bottom, 10)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .raisedCard()
        .sheet(isPresented: $choosingCredentials) {
            CredentialPickerSheet(selection: Binding(
                get: { (session.credentialAccess ?? CredentialSelection()).reaching(store.credentialCatalog) },
                set: { session.setCredentials($0) }), providers: part.integrationProviders)
        }
        .sheet(isPresented: $showingConnectors) {
            NavigationStack {
                ConnectorsPage()
                    .navigationTitle("Connectors")
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) { Button("Done") { showingConnectors = false } }
                    }
            }
        }
    }
}

extension ChatSession {
    /// The transcript holds the notice that answered this decision.
    func isAnswered(_ part: ChatPart.ToolPart) -> Bool {
        messages.contains { message in
            message.metadata?["sender"]?["id"]?.stringValue == AnsweredQuestion.sender && message.event != nil
                && AnsweredQuestion.Notice(message.text.trimmingCharacters(in: .whitespacesAndNewlines))?.requestId == part.decisionRequestId
        }
    }
}
