import SwiftUI

/// In place of `QuestionConnect` on a question that signs in to a custom MCP server, in the Inbox and a Bot's chat.
struct QuestionDesktopSignIn: View {
    var body: some View {
        Text("Finish signing in on Nuphos Desktop.")
            .font(.subheadline)
            .foregroundStyle(Theme.body)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("question.desktopSignIn")
    }
}

/// An integration question's "Choose credentials", the same in the Inbox and a Bot's chat: the
/// member's own credentials are added as named, with no picker, after signing in to any not
/// connected yet; otherwise the asking conversation's picker opens on its own selection, offering
/// only the providers the question asks for. Closing it saves the selection; the server answers
/// the question it covers, and the card says why if not.
struct QuestionConnect: View {
    @Environment(AgentStore.self) private var store
    @Environment(ConnectorsStore.self) private var connectors: ConnectorsStore?
    let questions: OpenQuestions
    let question: BotQuestion
    let height: CGFloat
    let size: CGFloat
    var fill = false
    /// In a question's sheet: its bottom button.
    var inSheet = false

    /// The picker shows, on the asking conversation's selection as edited there.
    @State private var connecting = false
    @State private var selection = CredentialSelection()

    var body: some View {
        Group {
            if inSheet {
                Button(label) { Task { await connect() } }.buttonStyle(QuestionButtonStyle())
            } else {
                InboxOption(title: label, primary: true, height: height, size: size, fill: fill) { Task { await connect() } }
            }
        }
            .sheet(isPresented: $connecting, onDismiss: save) {
                CredentialPickerSheet(selection: $selection, providers: question.request.providers).presentationDetents([.medium, .large])
            }
    }

    /// "Use your own GitHub" for a question naming the member's own credential; otherwise the picker.
    private var label: String {
        guard let names = question.personalCredentialNames else { return String(localized: "Choose credentials") }
        return String(localized: "Use your own \(names)")
    }

    private func connect() async {
        if let own = question.personalCredentials {
            let signedIn = { store.credentialCatalog.map { catalog in
                Set(catalog.allItems.filter { $0.provider.selectionKey == "personalCredentialIds" }.map(\.id))
            } }
            await store.loadCredentialOptions()
            var connected = signedIn()
            // One not connected yet is signed in to here, as onboarding does, then selected.
            if let missing = connected.map({ c in own.filter { !c.contains($0) } }), !missing.isEmpty, let connectors {
                questions.fail(question, nil)
                for provider in missing {
                    connectors.connectError = nil
                    guard await connectors.connectPersonal(provider: provider, teamId: questions.teamId) else {
                        // Cancelled says nothing; the card stays to try again.
                        questions.fail(question, connectors.connectError)
                        connectors.connectError = nil
                        return
                    }
                }
                // Reloaded so the next question finds it; counted even if the list lags the sign-in.
                await store.loadCredentialOptions(force: true)
                connected = (signedIn() ?? connected)?.union(missing)
            }
            await questions.useOwn(own, for: question, connected: connected)
            return
        }
        guard let current = await questions.storedSelection(for: question) else { return }
        selection = current
        connecting = true
    }

    private func save() {
        let chosen = selection
        let question = question
        Task { await questions.select(chosen, for: question) }
    }
}
