import SwiftUI

/// What an agent's integration question offers, in the transcript while it is open and in the
/// tool's detail: pick the connected account for this conversation, or add it in Connectors.
struct IntegrationActions: View {
    @Environment(AgentStore.self) private var store
    let part: ChatPart.ToolPart
    let session: ChatSession
    @State private var showingConnectors = false

    private var providers: [CredentialCatalog.Provider] {
        (part.integrationProviders ?? []).compactMap { id in
            CredentialCatalog.connectKeys[id].flatMap { key in CredentialCatalog.providers.first { $0.selectionKey == key } }
        }
    }

    /// What answers a question asking for this provider, as the credential picker lists it: an
    /// account of that kind, or the member's own credential of that name.
    private func accounts(of provider: CredentialCatalog.Provider) -> [CredentialCatalog.Item] {
        let names = CredentialCatalog.connectKeys.filter { $0.value == provider.selectionKey }.map(\.key)
        return store.credentialCatalog?.answering(names).allItems ?? []
    }

    private var selection: CredentialSelection {
        (session.credentialAccess ?? CredentialSelection()).reaching(store.credentialCatalog)
    }

    private var title: String {
        guard providers.count == 1, let name = providers.first?.title else { return String(localized: "Connect apps to continue") }
        return accounts(of: providers[0]).isEmpty ? String(localized: "Connect \(name)") : String(localized: "Choose a \(name) account")
    }

    private func divider() -> some View {
        Rectangle().fill(Theme.hairline.opacity(0.6)).frame(height: 0.5)
    }

    private func tile(_ logo: String?) -> some View {
        Group {
            if let logo { BrandLogo(name: logo, size: 18) } else { LucideIcon("plus", size: 16).foregroundStyle(Theme.muted) }
        }
        .frame(width: 34, height: 34)
        .background(Theme.control, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
    }

    private func account(_ item: CredentialCatalog.Item) -> some View {
        let picked = selection.contains(item)
        return Button {
            var next = selection
            next.toggle(item)
            session.setCredentials(next)
        } label: {
            HStack(spacing: 12) {
                tile(item.provider.logo)
                VStack(alignment: .leading, spacing: 1) {
                    Text(item.label).font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.heading).lineLimit(1)
                    if let detail = item.detail { Text(detail).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1) }
                }
                Spacer(minLength: 8)
                if picked { LucideIcon("check", size: 16).foregroundStyle(Theme.heading) }
            }
            .padding(.horizontal, 16).frame(minHeight: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!session.ownsChat)
        .accessibilityAddTraits(picked ? .isSelected : [])
        .accessibilityIdentifier("integration.account.\(item.id)")
    }

    private func connect(_ name: String, logo: String?) -> some View {
        let admin = store.selectedTeam?.isAdministrator == true
        return Button { showingConnectors = true } label: {
            HStack(spacing: 12) {
                tile(logo)
                VStack(alignment: .leading, spacing: 1) {
                    Text(name).font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.heading).lineLimit(1)
                    if !admin { Text("A team administrator adds it in Connectors").font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1) }
                }
                Spacer(minLength: 8)
                LucideIcon("arrow-up-right", size: 14).foregroundStyle(Theme.muted)
            }
            .padding(.horizontal, 16).frame(minHeight: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("integration.openConnectors")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                Text(title)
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
                ForEach(accounts(of: provider)) { item in
                    divider()
                    account(item)
                }
                divider()
                if accounts(of: provider).isEmpty {
                    connect(String(localized: "Connect \(provider.title)"), logo: provider.logo)
                } else {
                    connect(String(localized: "Connect another \(provider.title) account"), logo: nil)
                }
            }
            // A question naming only the member's own credentials has no provider to list.
            if providers.isEmpty {
                divider()
                connect(String(localized: "Open Connectors"), logo: nil)
            }
            if !session.ownsChat && providers.contains(where: { !accounts(of: $0).isEmpty }) {
                Text("The task owner can choose credentials for this task.")
                    .font(Theme.Text.caption).foregroundStyle(Theme.muted)
                    .padding(.horizontal, 16).padding(.vertical, 10)
            }
            if store.credentialCatalog == nil, let error = store.credentialCatalogError {
                Text(error).font(Theme.Text.caption).foregroundStyle(.red).padding(.horizontal, 16).padding(.bottom, 10)
            }
            if let error = session.error {
                Text(error).font(Theme.Text.caption).foregroundStyle(.red).padding(.horizontal, 16).padding(.bottom, 10)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .raisedCard()
        .task { await store.loadCredentialOptions(force: true) }
        .sheet(isPresented: $showingConnectors, onDismiss: { Task { await store.loadCredentialOptions(force: true) } }) {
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
