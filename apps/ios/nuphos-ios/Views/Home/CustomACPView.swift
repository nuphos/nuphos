import SwiftUI

/// Sets the program a computer runs as its Custom ACP runtime, as Desktop's dialog on that computer
/// does. What is typed lives only in this form, and the values stay hidden: it is not saved, logged
/// or filled in from anywhere else.
struct CustomACPView: View {
    @Environment(AuthSession.self) private var auth
    @Environment(AgentStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let team: Team
    let device: AgentDevice
    /// Called once the runtime is there; it needs no sign-in.
    let onAdded: () -> Void

    @State private var draft = CustomACP()
    @State private var busy = false
    @State private var error: String?
    @FocusState private var typingValue: CustomACP.Variable.ID?

    var body: some View {
        ScrollViewReader { proxy in
        Form {
            Section {
                VStack(spacing: 12) {
                    ProviderIcon(provider: .custom, size: 64)
                    Text(verbatim: RuntimeInstance.Provider.name(RuntimeInstance.Provider.custom.rawValue)).font(.title3.weight(.semibold))
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
                .listRowBackground(Color.clear)
            }
            Group {
                Section("Name") {
                    TextField("Runtime name", text: $draft.name).autocorrectionDisabled()
                }
                Section("Command (absolute path)") {
                    TextField("", text: $draft.command, prompt: Text(verbatim: "/usr/local/bin/my-agent")).code("Command")
                }
                Section("Arguments (one per line)") {
                    TextField("", text: $draft.arguments, prompt: Text(verbatim: "--acp"), axis: .vertical)
                        .lineLimit(2...8)
                        .code("Arguments")
                }
                Section {
                    ForEach($draft.env) { $variable in
                        // Side by side, large text leaves a name only a few letters to a line.
                        let layout = typeSize.isAccessibilitySize
                            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
                            : AnyLayout(HStackLayout(spacing: 4))
                        layout {
                            // Vertical so that several pasted lines arrive as lines, and settle into a row each.
                            TextField("", text: $variable.name, prompt: Text(verbatim: "NAME"), axis: .vertical).code("Name")
                            if !typeSize.isAccessibilitySize {
                                Text(verbatim: "=").font(.system(.callout, design: .monospaced)).foregroundStyle(Theme.muted)
                            }
                            SecureField("", text: $variable.value, prompt: Text("value"))
                                .code("Value")
                                .notAPassword()
                                .focused($typingValue, equals: variable.id)
                        }
                        .onChange(of: variable.name) { settle() }
                        .onChange(of: variable.value) { settle() }
                    }
                } header: {
                    Text("Environment (NAME=value)")
                } footer: {
                    if !draft.envProblem {
                        Text("People who can use this computer can read these values.")
                    } else {
                        Text("A name uses only letters, digits and _, and does not start with a digit.").foregroundStyle(.red)
                    }
                }
                Section {
                    Text("\(device.label) runs this program as its owner whenever a task uses it. Set only a program you trust. It must speak ACP over stdio. It starts with an empty home folder, so pass any key it needs as an environment variable.")
                        .font(.footnote)
                        .foregroundStyle(Theme.heading)
                        .listRowBackground(Color.orange.opacity(0.12))
                }
                Section {
                    Link(destination: URL(string: "https://docs.nuphos.ai/agent/custom-acp")!) {
                        Label("What to enter in each field", image: "lucide-external-link")
                    }
                }
            }
            .disabled(busy)
            if let error {
                Section { Label(error, image: "lucide-triangle-alert").foregroundStyle(.red).font(.footnote) }.id("error")
            }
        }
        .onChange(of: error) { if error != nil { withAnimation { proxy.scrollTo("error", anchor: .bottom) } } }
        }
        .navigationTitle("New runtime")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(busy)
        .interactiveDismissDisabled(busy)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if busy {
                    ProgressView()
                } else {
                    Button("Continue") { add() }.glassProminentButton().disabled(!draft.complete)
                }
            }
        }
    }

    private func settle() {
        if let next = draft.settle() { typingValue = next }
    }

    private func add() {
        guard let token = auth.token, !busy else { return }
        busy = true; error = nil
        Task {
            defer { busy = false }
            var failure: String?
            do {
                _ = try await AgentChatAPI.send(
                    "PUT", "agent/devices/\(device.deviceId)/agents/custom", token: token,
                    body: draft.body(teamId: team.id), timeout: 90)
            } catch { failure = error.localizedDescription }
            // The list has it a moment after the answer. Only the list tells whether the computer
            // set it after an answer that never came.
            for _ in 0..<(failure == nil ? 15 : 1) {
                await store.loadRuntimes()
                if store.runtimes.contains(where: { $0.provider == .custom && $0.local?.deviceId == device.deviceId }) {
                    return onAdded()
                }
                try? await Task.sleep(for: .seconds(1))
            }
            if failure == nil { onAdded() } else { error = failure }
        }
    }
}
