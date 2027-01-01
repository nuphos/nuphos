import SwiftUI

/// Points a computer's runtime at the user's own gateway or a compatible API instead of an account,
/// as Desktop's custom provider form does. The key goes to that computer and is never shown again.
struct CustomEndpointView: View {
    @Environment(AuthSession.self) private var auth
    @Environment(\.dismiss) private var dismiss
    let team: Team
    let runtime: RuntimeInstance
    /// Called once the computer has saved it: the runtime is ready to use.
    let onSaved: () -> Void
    /// Called once the saved one is gone: the runtime needs a sign-in again.
    let onRemoved: () -> Void

    @State private var draft: CustomEndpoint.Draft
    /// What is saved is known, so the form can show it.
    @State private var loaded = false
    @State private var busy = false
    @State private var testing = false
    @State private var check: CustomEndpoint.Check?
    @State private var error: String?
    @State private var confirmingRemoval = false

    init(team: Team, runtime: RuntimeInstance, onSaved: @escaping () -> Void, onRemoved: @escaping () -> Void) {
        self.team = team
        self.runtime = runtime
        self.onSaved = onSaved
        self.onRemoved = onRemoved
        _draft = State(initialValue: .init(provider: runtime.provider))
    }

    private var name: String { runtime.providerName }
    private var computer: String { runtime.local?.deviceLabel ?? "" }
    private var path: String {
        "agent/devices/\(runtime.local?.deviceId ?? "")/agents/\(RuntimeRemoval.localRemovalId(for: runtime) ?? "")/custom-provider"
    }

    var body: some View {
        ScrollViewReader { proxy in
        Form {
            Section {
                VStack(spacing: 12) {
                    ProviderIcon(provider: runtime.provider, size: 64)
                    Text("\(name) endpoint").font(.title3.weight(.semibold)).multilineTextAlignment(.center)
                    Text(draft.azure ? "Your Azure OpenAI resource." : "Your gateway or a compatible API.")
                        .font(.subheadline).foregroundStyle(Theme.body).multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
                .listRowBackground(Color.clear)
            }
            if loaded {
                Group {
                    fields
                    test
                    if draft.saved != nil { removal }
                }
                .disabled(busy)
            } else if error == nil {
                Section { HStack { Spacer(); ProgressView(); Spacer() } }
            } else {
                Section { Button("Try Again") { Task { await load() } }.frame(maxWidth: .infinity) }
            }
            if let error {
                Section { Label(error, image: "lucide-triangle-alert").foregroundStyle(.red).font(.footnote) }.id("error")
            }
        }
        .onChange(of: error) { if error != nil { withAnimation { proxy.scrollTo("error", anchor: .bottom) } } }
        .onChange(of: check) { if check != nil { withAnimation { proxy.scrollTo("check", anchor: .center) } } }
        }
        .navigationTitle("Custom Endpoint")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(busy)
        .interactiveDismissDisabled(busy)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if busy, !testing {
                    ProgressView()
                } else {
                    Button(check?.reached == false ? "Save Anyway" : "Save") { save() }
                        .glassProminentButton()
                        .disabled(!loaded || busy || !draft.complete)
                }
            }
        }
        // A result is about what was tested, not what is typed since.
        .onChange(of: draft) { check = nil; error = nil }
        .task { await load() }
    }

    // MARK: - Fields

    @ViewBuilder
    private var fields: some View {
        if CustomEndpoint.azureProviders.contains(runtime.provider) {
            Section {
                Picker("API type", selection: $draft.azure) {
                    Text("Compatible API").tag(false)
                    Text(verbatim: "Azure OpenAI").tag(true)
                }
            }
        }
        if draft.azure {
            Section {
                TextField("", text: $draft.resource, prompt: Text(verbatim: "acme-openai")).code("Resource name")
            } header: {
                Text("Resource name")
            } footer: {
                if draft.addressProblem {
                    Text("Enter only the resource name, such as acme-openai, not the full URL.").foregroundStyle(.red)
                } else {
                    Text(verbatim: String(localized: "The name in \("https://<resource>.openai.azure.com")."))
                }
            }
        } else {
            Section {
                TextField("", text: $draft.baseURL, prompt: Text(verbatim: "https://gateway.example.com")).code("Base URL")
            } header: {
                Text("Base URL")
            } footer: {
                if draft.addressProblem {
                    Text("The base URL must use https://, or http:// to that computer.").foregroundStyle(.red)
                } else {
                    Text("https://, or http:// to that computer.")
                }
            }
        }
        Section {
            if draft.keepsKey {
                HStack {
                    Text("•••• saved").foregroundStyle(Theme.muted)
                    Spacer()
                    Button("Replace") { draft.replacingKey = true }
                }
            } else {
                HStack {
                    SecureField("", text: $draft.apiKey, prompt: Text(verbatim: "")).code("API key").notAPassword()
                    PasteButton(payloadType: String.self) { values in
                        guard let value = values.first else { return }
                        Task { @MainActor in draft.apiKey = value }
                    }
                    .labelStyle(.iconOnly)
                    .buttonBorderShape(.circle)
                }
            }
        } header: {
            Text("API key")
        } footer: {
            if runtime.provider == .opencode, !draft.azure { Text("Optional for a gateway on that computer.") }
        }
        Section {
            TextField("", text: $draft.models, prompt: Text(verbatim: ""), axis: .vertical)
                .lineLimit(2...8)
                .code(draft.azure ? "Deployment names" : "Model IDs")
        } header: {
            Text(draft.azure ? "Deployment names" : "Model IDs")
        } footer: {
            if draft.azure {
                Text("Not the model name. One per line; the first one is the default.")
            } else if draft.needsModels {
                Text("Required. One per line; the first one is the default.")
            } else {
                Text("Optional. One per line; the first one is the default.")
            }
        }
    }

    // MARK: - Test

    private var test: some View {
        Section {
            Button { runTest() } label: {
                HStack {
                    Text("Test Connection")
                    Spacer()
                    if testing {
                        ProgressView()
                    } else {
                        Text("Sends one request").font(.footnote).foregroundStyle(Theme.muted)
                    }
                }
            }
            .disabled(!draft.complete)
            if let check { result(check).id("check") }
        } footer: {
            Text("The key is kept on \(computer) for this runtime only and never shown again. Usage and quota show as unknown.")
        }
    }

    private func result(_ check: CustomEndpoint.Check) -> some View {
        let bad = check.failure != nil
        return VStack(alignment: .leading, spacing: 6) {
            if check.reached {
                line(true, Text("Reached \(check.host) in \(check.ms ?? 0) ms"))
                switch check.failure?.reason {
                case nil: line(true, Text("Key accepted"))
                case "key": line(false, Text("The provider turned down this key."))
                case "redirect": line(false, Text(draft.azure
                    ? "This resource redirects to another address. Check the resource name."
                    : "This URL redirects to another address. Use the base URL your provider answers at."))
                default: line(false, Text(wrongAPI))
                }
                if let models = check.models {
                    line(models.answered == models.total, Text("\(models.answered) of \(models.total) model IDs answered"))
                }
                if let request = check.failure?.request, !request.isEmpty {
                    Text(verbatim: request).font(.caption.monospaced()).foregroundStyle(Theme.body).textSelection(.enabled)
                }
            } else {
                Label("Couldn’t reach \(check.host) within 10 s. You can still save; \(name) will fail to start until it answers.", image: "lucide-wifi-off")
            }
        }
        .font(.footnote)
        .foregroundStyle(Theme.heading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .listRowBackground((!check.reached ? Color.orange : bad ? .red : .green).opacity(0.12))
        .accessibilityIdentifier("endpoint-check")
    }

    private func line(_ ok: Bool, _ text: Text) -> some View {
        Label { text } icon: { LucideIcon(ok ? "check" : "x").foregroundStyle(ok ? .green : .red) }
            .foregroundStyle(ok ? Theme.heading : .red)
    }

    private var wrongAPI: LocalizedStringKey {
        if draft.azure { return "This resource doesn’t answer as Azure OpenAI does. Check the resource name." }
        switch runtime.provider {
        case .codex: return "Codex needs the OpenAI Responses API, which this URL doesn’t serve. Use the provider’s base URL, such as https://api.example.com/v1."
        case .opencode: return "This URL doesn’t answer as an OpenAI-compatible API does. Check the base URL."
        default: return "This URL doesn’t answer as the Anthropic API does. Check the base URL."
        }
    }

    // MARK: - Remove

    private var removal: some View {
        Section {
            Button("Remove Custom Endpoint", role: .destructive) { confirmingRemoval = true }
                .frame(maxWidth: .infinity)
        }
        .alert("Remove this endpoint?", isPresented: $confirmingRemoval) {
            Button("Remove", role: .destructive) { remove() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("\(computer) deletes the address and its key. \(name) then needs a sign-in.")
        }
    }

    // MARK: - Actions

    private func load() async {
        guard !loaded, let token = auth.token else { return }
        error = nil
        do {
            let envelope: CustomEndpoint.SavedEnvelope = try await WorkspaceAPI.request(
                path, query: [URLQueryItem(name: "teamId", value: team.id)], token: token)
            draft = .init(provider: runtime.provider, saved: envelope.provider)
            loaded = true
        } catch is CancellationError {
        } catch { self.error = error.localizedDescription }
    }

    private func perform(_ work: @escaping (String) async throws -> Void) {
        guard let token = auth.token, !busy else { return }
        busy = true; error = nil
        Task {
            defer { busy = false; testing = false }
            do { try await work(token) } catch { self.error = error.localizedDescription }
        }
    }

    private func runTest() {
        testing = true; check = nil
        perform { token in
            check = try await WorkspaceAPI.request(path + "/check", token: token, method: "POST", body: draft.body(teamId: team.id))
        }
    }

    private func save() {
        perform { token in
            _ = try await AgentChatAPI.send("PUT", path, token: token, body: draft.body(teamId: team.id), timeout: 60)
            dismiss()
            onSaved()
        }
    }

    private func remove() {
        perform { token in
            _ = try await AgentChatAPI.send(
                "DELETE", path, query: [URLQueryItem(name: "teamId", value: team.id)],
                token: token, body: JSONValue?.none, timeout: 60)
            dismiss()
            onRemoved()
        }
    }
}

extension View {
    /// Something typed exactly as a program reads it. An ASCII keyboard also keeps `--` from becoming a dash.
    /// A field whose prompt is an example says nothing of its title, so VoiceOver is told `label`.
    func code(_ label: LocalizedStringKey) -> some View {
        accessibilityLabel(label)
            .font(.system(.callout, design: .monospaced))
            .keyboardType(.asciiCapable)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
    }

    /// iOS offers to save what a hidden field held as a password, but not a one-time code.
    func notAPassword() -> some View { textContentType(.oneTimeCode) }
}
