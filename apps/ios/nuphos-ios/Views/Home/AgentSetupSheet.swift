import SafariServices
import SwiftUI

/// "Set up agent" as its own sheet, for screens without a navigation stack.
struct AgentSetupSheet: View {
    @Environment(\.dismiss) private var dismiss
    let team: Team
    let runtime: RuntimeInstance
    var login: WorkspaceAPI.Login?

    var body: some View {
        NavigationStack {
            AgentSetupView(team: team, runtime: runtime, login: login)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }
}

/// Signs an existing runtime in to the user's own provider account.
struct AgentSetupView: View {
    @Environment(AuthSession.self) private var auth
    @Environment(AgentStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    let team: Team
    private let selectOnCompletion: Bool
    private let canRemove: Bool
    private let runtime: RuntimeInstance
    /// Called once the sign-in has finished and its Done was tapped, with the runtime as the store now lists it.
    private let onConnected: ((RuntimeInstance) -> Void)?
    @State private var login: WorkspaceAPI.Login?
    @State private var code = ""
    @State private var search = ""
    @State private var busy = false
    /// A just-created agent is still starting; sign-in needs it to answer first.
    @State private var agentStarting = false
    /// The wait and sign-in start, which must not outlive the view: Cancel removes a just-added runtime.
    @State private var starting: Task<Void, Never>?
    @State private var copied = false
    @State private var slowWait = false
    @State private var error: String?
    /// The sign-in page, shown inside the app when this iPhone runs the agent.
    @State private var signInPage: SignInPage?
    /// The one sign-in recheck running; a new one replaces it.
    @State private var recheck: Task<Void, Never>?
    @State private var confirmingSignInAgain = false
    @State private var confirmingRemoval = false

    init(
        team: Team, runtime: RuntimeInstance, login: WorkspaceAPI.Login? = nil,
        selectOnCompletion: Bool = true, canRemove: Bool = false,
        onConnected: ((RuntimeInstance) -> Void)? = nil
    ) {
        self.onConnected = onConnected
        self.team = team
        self.selectOnCompletion = selectOnCompletion
        self.canRemove = canRemove
        self.runtime = runtime
        _login = State(initialValue: login)
    }

    private static let providers: [(RuntimeInstance.Provider, vendor: String)] = [
        (.claudeCode, "Anthropic"), (.codex, "OpenAI"), (.grok, "xAI"), (.antigravity, "Google"), (.opencode, "OpenCode"),
        (.hermes, "Nous Research"),
        (.dsh, "DeepSeek"),
    ]

    private var currentRuntime: RuntimeInstance { store.runtimes.first { $0.id == runtime.id } ?? runtime }
    private var connected: Bool { login?.state == "connected" }
    /// A computer's runtime that is signed in already. Signing in again first signs it out,
    /// so this shows its status and asks before that (#7530). One its quota says needs a sign-in is not.
    private var signedIn: Bool {
        login == nil && !agentStarting && store.quotas[runtime.id]?.needsSignIn != true
            && currentRuntime.local?.signedIn == true
    }
    private var needsCode: Bool { login?.needsAnswer == true && login?.step?.kind != "choose" }
    private var trimmedCode: String { code.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// Whether this runtime runs on this iPhone. iOS suspends it once the app leaves the
    /// foreground, which would cut off its sign-in, so its sign-in page stays in the app.
    private var onThisIPhone: Bool {
        #if os(iOS) && !NUPHOS_SHARE_EXTENSION
        guard ThisIPhone.available, let deviceId = ThisIPhone.shared.state.deviceId else { return false }
        return runtime.local?.deviceId == deviceId
        #else
        false
        #endif
    }

    private func openSignInPage(_ url: URL) {
        if onThisIPhone { signInPage = SignInPage(url: url) } else { openURL(url) }
    }

    /// Asks this iPhone's runtime itself whether it is signed in once an attempt ended without it:
    /// iOS may have suspended the runtime mid sign-in, so Nuphos ended the attempt, and the runtime
    /// finished signing in after the app came back. It reconnects first, so ask a few times.
    private func recheckSignIn() {
        guard onThisIPhone, let ended = login, !ended.pending, !connected, let token = auth.token else { return }
        struct Status: Decodable { let authenticated: Bool? }
        recheck?.cancel()
        recheck = Task {
            for _ in 0..<5 {
                guard !Task.isCancelled else { return }
                if let status: Status = try? await WorkspaceAPI.request(path(runtime) + "/status", token: token),
                   !Task.isCancelled, status.authenticated == true {
                    if login?.attemptId == ended.attemptId { login = ended.settled(runtimeSignedIn: true) }
                    return
                }
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    var body: some View {
        Form {
            signIn(currentRuntime)
            if canRemove, !agentStarting, login?.pending != true, !connected {
                Section {
                    Button("Remove Runtime", role: .destructive) { confirmingRemoval = true }
                        .frame(maxWidth: .infinity)
                        .disabled(busy)
                        .accessibilityIdentifier("remove-runtime-button")
                }
                .alert("Remove \(currentRuntime.label)?", isPresented: $confirmingRemoval) {
                    Button("Remove Runtime", role: .destructive) { removeRuntime() }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text(RuntimeRemoval.description(for: currentRuntime))
                }
            }
            if let error {
                Section { Label(error, image: "lucide-triangle-alert").foregroundStyle(.red).font(.footnote) }
            }
        }
        .navigationTitle(runtime.label)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if busy {
                    ProgressView()
                } else if needsCode {
                    Button("Continue") { submitCode() }.glassProminentButton()
                } else if connected {
                    Button("Done") { finish(runtime) }.glassProminentButton()
                }
            }
        }
        .interactiveDismissDisabled(busy || login?.pending == true)
        .sheet(item: $signInPage, onDismiss: recheckSignIn) { SafariView(url: $0.url).ignoresSafeArea() }
        .onChange(of: scenePhase) { _, phase in if phase == .active { recheckSignIn() } }
        .onDisappear {
            starting?.cancel()
            recheck?.cancel()
        }
        .task(id: login.flatMap { value in value.wait.map { "\(value.attemptId)-\($0.rawValue)" } }) {
            slowWait = false
            guard let wait = login?.wait else { return }
            try? await Task.sleep(for: wait.slowAfter)
            if !Task.isCancelled { slowWait = true }
        }
        .task(id: login?.attemptId) {
            guard let token = auth.token, login?.pending == true else { return }
            while !Task.isCancelled, login?.pending == true {
                do {
                    try await Task.sleep(for: .seconds(3))
                    let value: WorkspaceAPI.Login = try await WorkspaceAPI.request(path(runtime) + "/login", token: token)
                    guard !Task.isCancelled else { return }
                    login = value
                    if !value.pending { recheckSignIn() }
                } catch is CancellationError { return }
                catch {}
            }
        }
    }

    // MARK: - Sign in

    @ViewBuilder
    private func signIn(_ runtime: RuntimeInstance) -> some View {
        Section {
            VStack(spacing: 12) {
                ZStack(alignment: .bottomTrailing) {
                    ProviderIcon(provider: runtime.provider, size: 64)
                    if connected || signedIn {
                        LucideIcon("circle-check")
                            .font(.system(size: 22))
                            .foregroundStyle(.white, .green)
                            .background(Circle().fill(Theme.canvas).padding(-2))
                            .offset(x: 6, y: 6)
                            .transition(.scale.combined(with: .opacity))
                    }
                }
                Text(connected ? "Connected" : signedIn ? "Signed In" : "Sign in to \(runtime.providerName)")
                    .font(.title3.weight(.semibold))
                Text(headline(runtime))
                    .font(.subheadline)
                    .foregroundStyle(Theme.body)
                    .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 8)
            .listRowBackground(Color.clear)
            .animation(.snappy, value: connected)
        }

        if agentStarting {
            Section { HStack { Spacer(); ProgressView("Starting your runtime…"); Spacer() } }
        } else if let login, login.pending {
            if login.state == "starting" {
                if login.wait == .installing {
                    Section { HStack { Spacer(); ProgressView("Installing \(runtime.providerName) on your computer…"); Spacer() } }
                } else {
                    Section { HStack { Spacer(); ProgressView("Preparing sign-in…"); Spacer() } }
                }
            } else if let step = login.step {
                stepSections(step, login: login)
            } else {
                // Device sign-in: the code comes first, since the page asks for it.
                if let userCode = login.userCode { verificationCode(userCode) }
                if let url = login.url {
                    Section {
                        Button { openSignInPage(url) } label: {
                            Text("Open Sign-In Page").frame(maxWidth: .infinity)
                        }
                        .prominentButton()
                        .controlSize(.large)
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                    }
                }
                if needsCode {
                    Section {
                        HStack {
                            TextField("Authorization code", text: $code)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .submitLabel(.continue)
                                .onSubmit(submitCode)
                            PasteButton(payloadType: String.self) { values in
                                guard let value = values.first else { return }
                                Task { @MainActor in code = value; submitCode() }
                            }
                            .labelStyle(.iconOnly)
                            .buttonBorderShape(.circle)
                        }
                    } header: {
                        Text("Authorization Code")
                    } footer: {
                        Text("After signing in, copy the code shown on the page and paste it here.")
                    }
                } else {
                    Section { HStack { Spacer(); ProgressView("Waiting for \(runtime.providerName)…"); Spacer() } }
                }
            }
            slowWaitSection(login)
        } else if signedIn {
            Section {
                Button("Sign In Again") { confirmingSignInAgain = true }
                    .frame(maxWidth: .infinity)
                    .disabled(busy)
            }
            .alert("Sign in again?", isPresented: $confirmingSignInAgain) {
                Button("Sign In Again", role: .destructive) { startLogin(runtime) }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("\(runtime.label) is signed out first, and its conversations wait until you finish signing in.")
            }
        } else if !connected {
            Section {
                Button { startLogin(runtime) } label: {
                    Text(login == nil ? "Sign In" : "Try Again").frame(maxWidth: .infinity)
                }
                .prominentButton()
                .controlSize(.large)
                .disabled(busy)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
            }
        }
    }

    /// A sign-in that has waited far longer than its stage should: the runtime may have stopped answering, and the
    /// user has nothing to tap, so offer a new attempt, which replaces this one.
    @ViewBuilder
    private func slowWaitSection(_ login: WorkspaceAPI.Login) -> some View {
        if slowWait, login.wait != nil {
            Section {
                Text("This is taking longer than expected. You can start over.").font(.footnote).foregroundStyle(Theme.body)
                Button("Start Over") { slowWait = false; startLogin(runtime) }
                    .frame(maxWidth: .infinity)
                    .disabled(busy)
            }
        }
    }

    /// The device code, large, with Copy: shown the same for every provider that signs in with one.
    @ViewBuilder
    private func verificationCode(_ userCode: String) -> some View {
        Section {
            HStack {
                Text(userCode).font(.title2.monospaced().weight(.semibold)).textSelection(.enabled)
                Spacer()
                DesignButton(copied ? "Copied" : "Copy", image: copied ? "lucide-check" : "lucide-copy") {
                    UIPasteboard.general.string = userCode
                    copied = true
                }
                .labelStyle(.iconOnly)
                .contentTransition(.symbolEffect(.replace))
            }
        } header: {
            Text("Verification Code")
        } footer: {
            Text("1. Copy this code.\n2. Open the sign-in page and sign in with your \(vendor(runtime.provider)) account.\n3. Enter the code when asked. This page updates once you're signed in.")
        }
    }

    /// A step of a sign-in that asks before it authorizes, as OpenCode's does.
    @ViewBuilder
    private func stepSections(_ step: WorkspaceAPI.Login.Step, login: WorkspaceAPI.Login) -> some View {
        if login.codeSubmitted == true {
            Section { HStack { Spacer(); ProgressView("Continuing sign-in…"); Spacer() } }
        } else if step.kind == "choose" {
            let options = (step.options ?? []).filter {
                search.isEmpty || $0.label.localizedCaseInsensitiveContains(search) || $0.value.localizedCaseInsensitiveContains(search)
            }
            Section {
                if (step.options?.count ?? 0) > 8 {
                    TextField("Search", text: $search)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
                ForEach(options) { option in
                    Button {
                        code = option.value
                        search = ""
                        submitCode()
                    } label: {
                        HStack {
                            Text(option.label).foregroundStyle(Theme.heading)
                            Spacer()
                            if let hint = option.hint { Text(hint).font(.footnote).foregroundStyle(Theme.body) }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(busy)
                }
            } header: {
                Text(step.message ?? String(localized: "Choose"))
            }
        } else if step.kind == "input" {
            Section {
                Group {
                    if step.secret == true {
                        SecureField(step.placeholder ?? "", text: $code)
                    } else {
                        TextField(step.placeholder ?? "", text: $code)
                    }
                }
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.continue)
                .onSubmit(submitCode)
            } header: {
                Text(step.message ?? "")
            } footer: {
                if step.secret == true { Text("Nuphos encrypts it on its way to the runtime, which keeps it; Nuphos does not keep a copy.") }
            }
        } else {
            if let code = step.deviceCode {
                // A device page whose code arrives inside the instructions, as Hermes Agent and Pi send it.
                verificationCode(code)
            } else if let instructions = step.instructions, !instructions.isEmpty {
                Section { Text(instructions).textSelection(.enabled) }
            }
            if let url = login.url {
                Section {
                    Button { openSignInPage(url) } label: {
                        Text("Open \(url.host() ?? "Sign-In Page")").frame(maxWidth: .infinity)
                    }
                    .prominentButton()
                    .controlSize(.large)
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                }
            }
            if let paste = step.paste {
                Section {
                    TextField(paste == "address" ? "http://localhost…" : "Authorization code", text: $code)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.continue)
                        .onSubmit(submitCode)
                } header: {
                    Text(paste == "address" ? "Redirect Address" : "Authorization Code")
                } footer: {
                    Text(paste == "address"
                        ? "After signing in, your browser opens a page that won't load. Copy its full address and paste it here."
                        : "After signing in, copy the code shown on the page and paste it here.")
                }
            } else {
                Section { HStack { Spacer(); ProgressView("Waiting for approval…"); Spacer() } }
            }
        }
    }

    /// Whose account the sign-in uses; OpenCode and Hermes Agent sign in to whichever model provider you pick.
    private func account(_ provider: RuntimeInstance.Provider) -> String {
        [.opencode, .hermes].contains(provider) ? "model provider" : vendor(provider)
    }

    private func vendor(_ provider: RuntimeInstance.Provider) -> String {
        Self.providers.first { $0.0 == provider }?.vendor ?? RuntimeInstance.Provider.name(provider.rawValue)
    }

    private func headline(_ runtime: RuntimeInstance) -> String {
        if agentStarting { return String(localized: "A new runtime takes a moment to start.") }
        if signedIn { return String(localized: "\(runtime.label) is ready to use.") }
        guard let login else { return String(localized: "Use your own \(account(runtime.provider)) account. Your plan's usage limits apply.") }
        switch login.state {
        case "connected": return String(localized: "\(runtime.label) is ready to use.")
        case "starting", "awaiting_authorization":
            if login.step != nil, login.url == nil { return String(localized: "Choose how to sign in, then follow the steps.") }
            return login.url == nil ? String(localized: "Getting your sign-in page ready.") : String(localized: "Sign in with your \(account(runtime.provider)) account, then come back here.")
        default: return login.error ?? String(localized: "Sign-in didn't finish.")
        }
    }

    // MARK: - Actions

    private func path(_ runtime: RuntimeInstance) -> String { "teams/\(team.id)/agent-runtimes/\(runtime.id)" }

    private func startLogin(_ runtime: RuntimeInstance) {
        guard let token = auth.token else { return }
        struct Status: Decodable { let online: Bool }
        busy = true; error = nil
        starting = Task {
            defer { busy = false; agentStarting = false }
            do {
                // Like Desktop: wait (up to ~3 minutes) until the agent answers, then sign in.
                // `wake` resumes a paused Box, which would otherwise never answer.
                for _ in 0..<90 {
                    do {
                        let status: Status = try await WorkspaceAPI.request(path(runtime) + "/status", query: [URLQueryItem(name: "wake", value: "1")], token: token)
                        if status.online { break }
                    } catch AgentChatAPI.Conflict.runtimeLoginRequired {
                        // A just-added runtime answers this way until its first sign-in: it is ready for it (#3959).
                        break
                    } catch AgentChatAPI.Conflict.runtimeNotFound {
                        throw AgentChatAPI.Conflict.runtimeNotFound
                    } catch {}
                    agentStarting = true
                    try await Task.sleep(for: .seconds(2))
                }
                login = try await WorkspaceAPI.request(path(runtime) + "/login", token: token, method: "POST")
            } catch is CancellationError {
            } catch { self.error = error.localizedDescription }
        }
    }

    private func submitCode() {
        guard !trimmedCode.isEmpty else { error = String(localized: "Fill in the field above, then tap Continue."); return }
        guard let token = auth.token, let login else { return }
        busy = true; error = nil
        Task {
            defer { busy = false }
            do {
                self.login = try await WorkspaceAPI.request(path(runtime) + "/login/code", token: token, method: "POST", body: .object(["attemptId": .string(login.attemptId), "code": .string(trimmedCode)]))
                code = ""
            } catch { self.error = error.localizedDescription }
        }
    }

    private func removeRuntime() {
        guard let token = auth.token, !busy else { return }
        guard let request = RuntimeRemoval.request(for: currentRuntime, teamId: team.id) else { return }
        busy = true; error = nil
        Task {
            defer { busy = false }
            do {
                _ = try await AgentChatAPI.send(
                    "DELETE", request.path, query: request.query,
                    token: token, body: JSONValue?.none, timeout: 60)
                await store.loadRuntimes()
                dismiss()
            } catch { self.error = error.localizedDescription }
        }
    }

    private func finish(_ runtime: RuntimeInstance) {
        Task {
            async let runtimes: Void = store.loadRuntimes()
            async let quotas: Void = store.loadQuotas()
            _ = await (runtimes, quotas)
            if selectOnCompletion { store.selectRuntime(runtime) }
            onConnected?(currentRuntime)
            dismiss()
        }
    }
}

/// A provider's mark on a rounded tile, like an app icon in Settings.
struct ProviderIcon: View {
    let provider: RuntimeInstance.Provider
    var size: CGFloat = 30

    var body: some View {
        BrandLogo(name: RuntimeInstance.Provider.logo(provider.rawValue), size: size * 0.58)
            .foregroundStyle(Theme.heading)
            .frame(width: size, height: size)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: size * 0.225, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: size * 0.225, style: .continuous).strokeBorder(Theme.hairline))
    }
}

extension WorkspaceAPI.Login {
    /// What a sign-in that shows no field is waiting on. Each can outlast a minute, and each ends only when the
    /// runtime sends its next frame, so the sheet says which one it is and offers a restart once one runs long.
    enum Wait: String {
        /// The computer is installing the agent's CLI first.
        case installing
        /// The runtime has not sent its first page or question yet.
        case preparing
        /// An answer was sent, and the next page or question has not come back.
        case continuing

        /// How long it may wait before the sheet offers to start over.
        var slowAfter: Duration { self == .installing ? .seconds(300) : .seconds(75) }
    }

    var wait: Wait? {
        guard pending else { return nil }
        if state == "starting" { return installing == true ? .installing : .preparing }
        return codeSubmitted == true ? .continuing : nil
    }

    /// An attempt that ended without signing in, settled by what the runtime itself reports.
    func settled(runtimeSignedIn: Bool?) -> Self {
        guard !pending, state != "connected", runtimeSignedIn == true else { return self }
        return Self(attemptId: attemptId, state: "connected", authorizationUrl: nil, verificationUri: nil,
                    userCode: nil, error: nil, codeSubmitted: codeSubmitted)
    }
}

private struct SignInPage: Identifiable {
    let url: URL
    var id: URL { url }
}

/// A sign-in page in Safari's in-app view, so the app stays in the foreground.
private struct SafariView: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> SFSafariViewController { SFSafariViewController(url: url) }
    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}

extension WorkspaceAPI.Login.Step {
    /// The code of a device page whose runtime puts it in the instructions ("Enter code: 9FFK-VUL5O" from Hermes
    /// Agent, "Enter the code ABCD-EFGH" from Pi). Only a page that asks for no pasted answer and whose instructions
    /// are exactly that sentence counts, so any other wording keeps showing as the text it is.
    var deviceCode: String? {
        guard kind == "browser", paste == nil, let instructions else { return nil }
        let pattern = #"^\s*Enter (?:the )?code:?\s+([A-Za-z0-9]{3,}(?:-[A-Za-z0-9]{2,})*)\s*$"#
        guard let match = try? NSRegularExpression(pattern: pattern).firstMatch(
            in: instructions, range: NSRange(instructions.startIndex..., in: instructions)),
              let range = Range(match.range(at: 1), in: instructions) else { return nil }
        return String(instructions[range])
    }
}
