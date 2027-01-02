import PhotosUI
import SwiftUI

/// Account and app preferences behind the home avatar. Account options own
/// profile editing and sign-out; the Team section at the top switches teams.
struct ProfileSheet: View {
    @Environment(AuthSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    /// Absent when shown before sign-in finishes (the AI consent screen).
    @Environment(AgentStore.self) private var store: AgentStore?
    let user: NuphosUser
    /// Back to two-factor setup after the sign-in it asked for.
    var openTwoFactor = false
    private var currentUser: NuphosUser { session.user ?? user }

    @State private var editing = false
    @State private var showAppIcons = false
    @State private var showTwoFactor = false
    @State private var showTeamSetup = false
    @State private var showTeamSwitcher = false
    @State private var showTeamDetail = false

    private var twoFactor: some View {
        TwoFactorView {
            TwoFactorView.resumeAfterSignIn()
            dismiss()
            session.signOut()
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    NavigationLink {
                        AccountManagementView(user: currentUser, editProfile: { editing = true })
                    } label: {
                        HStack(spacing: 14) {
                            AvatarView(user: currentUser, size: 56)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(currentUser.displayName).font(.headline).foregroundStyle(Theme.heading)
                                Text(currentUser.email).font(.subheadline).foregroundStyle(Theme.body)
                            }
                            .lineLimit(1)
                        }
                        .padding(.vertical, 6)
                    }
                    .accessibilityIdentifier("account.current")
                }
                .listRowBackground(Theme.surface)

                if WhatsNew.isOffered(token: session.token) { whatsNewSection }

                if let store { teamSection(store) }

                Section("Preferences") {
                    NavigationLink { ComputerNotificationsView() } label: { Label("Notifications", systemImage: "bell") }
                    NavigationLink { AppearanceSettingsView() } label: { Label("Appearance", systemImage: "circle.lefthalf.filled") }
                    #if os(iOS)
                    NavigationLink { VoiceInputSettingsView() } label: { Label("Voice input", systemImage: "mic") }
                    #endif
                }
                .listRowBackground(Theme.surface)

                if store != nil {
                    Section("Integrations") {
                        #if os(iOS) && !targetEnvironment(macCatalyst) && !NUPHOS_SHARE_EXTENSION
                        if let store, UIDevice.current.userInterfaceIdiom == .phone {
                            NavigationLink {
                                WatchSettings(store: store)
                            } label: {
                                Label("Apple Watch", systemImage: "applewatch")
                            }
                            .accessibilityIdentifier("watch.settings")
                        }
                        #endif
                        NavigationLink {
                            ConnectorsPage().navigationTitle("Connectors")
                        } label: {
                            Label("Connectors", systemImage: "puzzlepiece.extension")
                        }
                    }
                    .listRowBackground(Theme.surface)
                }

                Section("Security & privacy") {
                    NavigationLink {
                        SignedInDevicesView {
                            dismiss()
                            session.signOut()
                        }
                    } label: { Label("Signed-in devices", systemImage: "laptopcomputer.and.iphone") }
                    NavigationLink { twoFactor } label: { Label("Two-factor authentication", systemImage: "lock.shield") }
                    if let token = session.token, let user = session.user {
                        NavigationLink { VaultView(token: token, userId: user.id) } label: { Label("Vault", systemImage: "key") }
                    }
                    NavigationLink { DataSharingSettingsView(onWithdraw: { dismiss() }) } label: { Label("Data sharing", systemImage: "hand.raised") }
                }
                .listRowBackground(Theme.surface)

                Section {
                    VStack(spacing: 6) {
                        Image("NuphosMark").resizable().scaledToFit()
                            .frame(width: 36, height: 36)
                            .accessibilityLabel("Nuphos logo")
                        Text("Nuphos").font(.headline)
                        Text(verbatim: versionLabel)
                            .font(.caption)
                            .accessibilityIdentifier("account.version")
                    }
                    .foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 20)
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                }
            }
            .listRowSeparator(.hidden)
            .scrollContentBackground(.hidden)
            .contentMargins(.top, 0, for: .scrollContent)
            .background(Theme.canvas)
            #if os(iOS)
            .navigationDestination(isPresented: $showAppIcons) { AppIconPicker() }
            #endif
            #if DEBUG
            .onAppear { if ProcessInfo.processInfo.arguments.contains("-show-app-icons") { showAppIcons = true } }
            #endif
            .navigationDestination(isPresented: $showTwoFactor) { twoFactor }
            .onAppear { if openTwoFactor { showTwoFactor = true } }
            .sheet(isPresented: $editing) { EditProfileSheet(user: currentUser) }
            .sheet(isPresented: $showTeamSetup) {
                if let store { WorkspaceSetupSheet().environment(store) }
            }
            .sheet(isPresented: $showTeamSwitcher) {
                if let store {
                    TeamSwitchSheet(store: store, onSwitched: { dismiss() })
                        .presentationDetents([.height(TeamSwitchSheet.fittedHeight(teamCount: store.teams.count)), .large])
                        .presentationDragIndicator(.visible)
                }
            }
            // Creating or joining a team from Account or from the switcher lands on Home too.
            .onChange(of: store?.selectedTeam?.id) { _, _ in
                if showTeamSwitcher || showTeamSetup { dismiss() }
            }
            .navigationDestination(isPresented: $showTeamDetail) {
                if let store, let team = store.selectedTeam { TeamDetailView(store: store, team: team) }
            }
            // Once as the page appears: the plan and account details are read here, nowhere else.
            .task { await session.refreshUser() }
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .navigationTitle("")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { LucideIcon("x") }
                        .accessibilityLabel("Close account")
                }
            }

        }
        .imageScale(.small)
        .tint(Theme.heading)
    }

    private var whatsNewSection: some View {
        Section {
            NavigationLink { WhatsNewView() } label: {
                HStack {
                    Label { Text("What's New") } icon: { LucideIcon("sparkles") }
                    Spacer(minLength: 0)
                    if WhatsNew.shared.unread { ListRowMetrics.dot() }
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(WhatsNew.shared.unread ? "What's New, new posts" : "What's New")
            }
            .accessibilityIdentifier("account.whats-new")
        }
        .listRowBackground(Theme.surface)
        .task { await WhatsNew.shared.refresh() }
    }

    /// The team the Home screen shows, as one row that opens its detail page, and beneath it either
    /// Switch team, whose sheet lists the teams and Create or join team. A team-less account sees
    /// only Create or join.
    @ViewBuilder
    private func teamSection(_ store: AgentStore) -> some View {
        Section("Team") {
            if let team = store.selectedTeam {
                Button { showTeamDetail = true } label: { teamRow(team) }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("team-current")
                Button { showTeamSwitcher = true } label: {
                    Label("Switch team", systemImage: "arrow.left.arrow.right")
                }
                .accessibilityIdentifier("team-switch")
            } else {
                Button { showTeamSetup = true } label: {
                    Label("Create or join team", systemImage: "plus")
                }
                .accessibilityIdentifier("team-setup")
            }
        }
        .listRowBackground(Theme.surface)
    }

    /// Laid out like the Integrations rows (default list height and insets) so the sections match.
    private func teamRow(_ team: Team) -> some View {
        HStack {
            Label {
                Text(team.name).foregroundStyle(Theme.heading)
            } icon: {
                TeamAvatar(team: team, size: 24)
            }
            Spacer(minLength: 0)
            LucideIcon("chevron-right", size: 16).foregroundStyle(Theme.muted)
        }
        .contentShape(Rectangle())
    }

    private var versionLabel: String {
        let info = Bundle.main.infoDictionary ?? [:]
        let version = info["CFBundleShortVersionString"] as? String ?? "—"
        let build = info["CFBundleVersion"] as? String ?? "—"
        #if DEBUG
        return "\(version) (\(build)) · Local"
        #else
        return "\(version) (\(build))"
        #endif
    }

}

#Preview {
    ProfileSheet(user: .preview).environment(AuthSession())
}



/// Who is signed in: switch or add accounts, edit the profile, and, at the
/// bottom, delete the account.
private struct AccountManagementView: View {
    let user: NuphosUser
    let editProfile: () -> Void
    @Environment(AuthSession.self) private var session
    private var currentUser: NuphosUser { session.user ?? user }

    var body: some View {
        List {
            Section("Signed-in accounts") {
                SavedAccountsView(allowAdding: true, editProfile: editProfile)
            }
            .listRowBackground(Theme.surface)

            Section {
                NavigationLink {
                    AccountDeletionView(user: currentUser)
                } label: {
                    Label { Text("Delete account") } icon: { LucideIcon("trash-2") }
                        .foregroundStyle(.red)
                }
            }
            .listRowBackground(Theme.surface)
        }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .navigationTitle("Account")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct AppearanceSettingsView: View {
    @AppStorage(BotAvatars.enabledKey, store: BotAvatars.defaults) private var botAvatars = true
    @AppStorage(AppTheme.storageKey) private var theme = AppTheme.system.rawValue

    var body: some View {
        List {
            Section {
                Picker(selection: $theme) {
                    ForEach(AppTheme.allCases) { Text($0.title).tag($0.rawValue) }
                } label: { Label("Theme", systemImage: "circle.lefthalf.filled") }
                .pickerStyle(.menu)
                .accessibilityIdentifier("account.theme")
            }
            .listRowBackground(Theme.surface)
            Section {
                Toggle(isOn: $botAvatars) { Label("Bot avatars", systemImage: "face.smiling") }
                    .tint(Theme.toggleOn)
                #if os(iOS)
                NavigationLink { AppIconPicker() } label: { Label("App icon", systemImage: "app.badge") }
                #endif
            } footer: {
                Text("Give Bots a character avatar. Turn off to show Runtime icons.")
            }
            .listRowBackground(Theme.surface)
        }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .imageScale(.small)
        .navigationTitle("Appearance")
        .navigationBarTitleDisplayMode(.inline)
    }
}

#if os(iOS)
private struct VoiceInputSettingsView: View {
    @AppStorage(Whisper.promptKey) private var whisperPrompt = Whisper.defaultPrompt
    @AppStorage(Whisper.chineseScriptKey) private var chineseScript = Whisper.ChineseScript.auto

    var body: some View {
        List {
            Section {
                TextField("Transcription prompt", text: $whisperPrompt, axis: .vertical)
                    .lineLimit(2...6)
                    .accessibilityIdentifier("voice.prompt")
                if whisperPrompt != Whisper.defaultPrompt {
                    Button("Reset prompt") { whisperPrompt = Whisper.defaultPrompt }
                }
            } footer: {
                Text("The prompt sets the writing style and spells names Whisper doesn't know, such as products and services. Voice input is included with a Nuphos subscription; recordings are transcribed by OpenAI Whisper.", comment: "Legal text")
            }
            .listRowBackground(Theme.surface)
            Section {
                Picker("Chinese characters", selection: $chineseScript) {
                    Text("Auto").tag(Whisper.ChineseScript.auto)
                    Text("Simplified").tag(Whisper.ChineseScript.simplified)
                    Text("Traditional").tag(Whisper.ChineseScript.traditional)
                }
                .accessibilityIdentifier("voice.chineseScript")
            }
            .listRowBackground(Theme.surface)
        }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .navigationTitle("Voice input")
        .navigationBarTitleDisplayMode(.inline)
    }
}
#endif

private struct DataSharingSettingsView: View {
    let onWithdraw: () -> Void
    @Environment(AuthSession.self) private var session
    @AppStorage(Analytics.sendUsageDataKey, store: Analytics.defaults) private var sendUsageData = true
    @State private var privacyError: String?

    var body: some View {
        List {
            Section {
                Toggle("Send usage data", isOn: $sendUsageData)
                    .tint(Theme.toggleOn)
                    .accessibilityIdentifier("privacy.usageData")
                    .onChange(of: sendUsageData) { _, on in
                        Analytics.shared.setSendUsageData(on, user: session.user)
                        session.reportUsageData()
                    }
                Link("Privacy policy", destination: URL(string: "https://nuphos.ai/privacy")!)
                if session.aiConsentAccepted {
                    Button("Withdraw AI data sharing permission") {
                        Task {
                            do { try await session.setAIConsent(accepted: false); onWithdraw() }
                            catch { privacyError = error.localizedDescription }
                        }
                    }
                } else {
                    Text("AI data sharing is off. Close Account to read the notice.")
                }
                if let privacyError { Text(privacyError).foregroundStyle(.red) }
            } footer: {
                Text("Usage data shows Nuphos which features are used, never what you write. It is sent only while you use Nuphos Cloud. This setting is saved on this device. Turning it off also stops usage analytics on Nuphos servers for your account.")
            }
            .listRowBackground(Theme.surface)
        }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .navigationTitle("Data sharing")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct EditProfileSheet: View {
    @Environment(AuthSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var username: String
    @State private var photo: PhotosPickerItem?
    @State private var saving = false
    @State private var error: String?
    private let user: NuphosUser
    private var currentUser: NuphosUser { session.user ?? user }

    init(user: NuphosUser) {
        self.user = user
        _name = State(initialValue: user.name)
        _username = State(initialValue: user.username)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Profile") {
                    TextField("Name", text: $name).textContentType(.name)
                    TextField("Username", text: $username).textInputAutocapitalization(.never).autocorrectionDisabled()
                }
                Section {
                    HStack(spacing: 14) {
                        AvatarView(user: currentUser, size: 56)
                        PhotosPicker(currentUser.avatarURL.isEmpty ? "Choose photo" : "Change photo", selection: $photo, matching: .images)
                    }
                    if !currentUser.avatarURL.isEmpty {
                        Button("Remove photo", role: .destructive) { setAvatar(nil) }
                    }
                } footer: {
                    Text("Without a photo, your initials are shown.")
                }
                .onChange(of: photo) { _, item in
                    guard let item else { return }
                    photo = nil
                    Task {
                        guard let data = try? await item.loadTransferable(type: Data.self),
                              let image = ImageAttachment.avatar(from: data) else {
                            error = String(localized: "This image could not be read.")
                            return
                        }
                        setAvatar(image)
                    }
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .disabled(saving)
            .navigationTitle("Edit profile")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CancelToolbarButton { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Saving…" : "Save") {
                        saving = true
                        Task {
                            defer { saving = false }
                            do {
                                try await session.updateProfile(name: name.trimmingCharacters(in: .whitespacesAndNewlines), username: username.trimmingCharacters(in: .whitespacesAndNewlines), avatarURL: currentUser.avatarURL)
                                dismiss()
                            } catch { self.error = error.localizedDescription }
                        }
                    }.disabled(saving || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || username.isEmpty || name.count > 100 || username.count > 40)
                }
            }
        }
    }

    private func setAvatar(_ image: Data?) {
        saving = true
        error = nil
        Task {
            defer { saving = false }
            do { try await session.setAvatar(image) } catch { self.error = error.localizedDescription }
        }
    }
}

/// The bottom sheet behind the Team row: every team to switch to, and Create or join.
private struct TeamSwitchSheet: View {
    let store: AgentStore
    /// Picking a team also closes Account behind this sheet.
    var onSwitched: () -> Void = {}
    @Environment(\.dismiss) private var dismiss
    @State private var showSetup = false

    /// A medium detent that hugs the rows: title bar, one 44pt row per team, the Create or join
    /// row, and the section gaps. It stays draggable to large.
    static func fittedHeight(teamCount: Int) -> CGFloat {
        min(CGFloat(teamCount) * 44 + 44 + 140, 560)
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(store.teams) { team in
                        let current = store.selectedTeam?.id == team.id
                        Button {
                            store.select(team: team)
                            dismiss()
                            onSwitched()
                        } label: {
                            HStack(spacing: 12) {
                                TeamSelectionLabel(team: team)
                                if current {
                                    LucideIcon("check").accessibilityHidden(true)
                                }
                            }
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                        .accessibilityIdentifier("team-option-\(team.id)")
                        .accessibilityAddTraits(current ? .isSelected : [])
                    }
                }
                .listRowBackground(Theme.surface)

                Section {
                    Button { showSetup = true } label: {
                        Label { Text("Create or join team") } icon: { LucideIcon("plus") }
                            .frame(minHeight: 44)
                    }
                    .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                    .accessibilityIdentifier("team-setup")
                }
                .listRowBackground(Theme.surface)
            }
            .listSectionSpacing(.compact)
            .contentMargins(.top, 4, for: .scrollContent)
            .environment(\.defaultMinListRowHeight, 44)
            .scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .navigationTitle("Switch team")
            .navigationBarTitleDisplayMode(.inline)
            // Creating or joining a team switches to it: the switcher has nothing left to offer.
            .onChange(of: store.selectedTeam?.id) { _, _ in dismiss() }
            .sheet(isPresented: $showSetup) { WorkspaceSetupSheet().environment(store) }
        }
        .tint(Theme.heading)
        .accessibilityIdentifier("team-switcher")
    }
}

/// The current team's own page: its members and anything else that belongs to the team.
private struct TeamDetailView: View {
    let store: AgentStore
    let team: Team
    @Environment(AuthSession.self) private var session
    @State private var showMembers = false

    var body: some View {
        List {
            Section {
                TeamSelectionLabel(team: team)
                    .frame(minHeight: 52)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("team-detail-header")
            }
            .listRowBackground(Theme.surface)
            Section {
                Button { showMembers = true } label: {
                    Label { Text("Team members") } icon: { LucideIcon("users") }
                        .frame(minHeight: 36)
                }
                .accessibilityIdentifier("team-members")
                if let token = session.token, let user = session.user {
                    NavigationLink { TeamKeyView(team: team, token: token, userId: user.id) } label: {
                        Label("Team key", systemImage: "key").frame(minHeight: 36)
                    }
                    .accessibilityIdentifier("team-key-link")
                }
            }
            .listRowBackground(Theme.surface)
        }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .navigationTitle(Text(verbatim: team.name))
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showMembers, onDismiss: { Task { await store.loadTeams() } }) {
            TeamMembersSheet(store: store, team: team)
        }
        .accessibilityIdentifier("team-detail")
    }
}
