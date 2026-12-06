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

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(part.input?["question"]?.stringValue ?? "")
                .font(Theme.Text.body)
                .foregroundStyle(Theme.heading)
            if picksCredentials {
                if session.ownsChat {
                    Button("Choose credentials") { choosingCredentials = true }
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier("integration.chooseCredentials")
                    Text("Choose a connected account to let this task use it.")
                        .font(Theme.Text.caption)
                        .foregroundStyle(Theme.muted)
                } else {
                    Text("The task owner can choose credentials for this task.")
                        .font(Theme.Text.caption)
                        .foregroundStyle(Theme.muted)
                }
            }
            Button("Open Connectors") { showingConnectors = true }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("integration.openConnectors")
            Text(store.selectedTeam?.isAdministrator == true
                 ? "Account not connected yet? Add it in Connectors, then return here and choose it."
                 : "Account not connected yet? Ask a team administrator to add it in Connectors, then return here and choose it.")
                .font(Theme.Text.caption)
                .foregroundStyle(Theme.muted)
            if let error = session.error {
                Text(error).font(Theme.Text.caption).foregroundStyle(.red)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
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
