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


    /// One line: who can act, and where a missing account is added.
    private var hint: String {
        if picksCredentials && !session.ownsChat { return String(localized: "The task owner can choose credentials for this task.") }
        return store.selectedTeam?.isAdministrator == true
            ? String(localized: "Not connected yet? Add it in Connectors first.")
            : String(localized: "Not connected yet? Ask a team administrator to add it in Connectors.")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            QuestionTitle(text: part.input?["question"]?.stringValue ?? "", size: 17, identifier: "integration.title")
            VStack(alignment: .leading, spacing: 8) {
                if picksCredentials && session.ownsChat {
                    InboxOption(title: String(localized: "Choose credentials"), primary: true, height: 44, size: 15, fill: true) { choosingCredentials = true }
                        .accessibilityIdentifier("integration.chooseCredentials")
                }
                InboxOption(title: String(localized: "Open Connectors"), primary: !(picksCredentials && session.ownsChat), height: 44, size: 15, fill: true) { showingConnectors = true }
                    .accessibilityIdentifier("integration.openConnectors")
            }
            .padding(.top, 12)
            Text(hint)
                .font(Theme.Text.caption)
                .foregroundStyle(Theme.muted)
                .padding(.top, 10)
            if let error = session.error {
                Text(error).font(Theme.Text.caption).foregroundStyle(.red).padding(.top, 6)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(EdgeInsets(top: 14, leading: 16, bottom: 12, trailing: 16))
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
