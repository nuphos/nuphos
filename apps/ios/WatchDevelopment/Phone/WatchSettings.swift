import SwiftUI

struct WatchSessionBinding: ViewModifier {
    @Environment(AuthSession.self) private var auth
    let store: AgentStore?

    func body(content: Content) -> some View {
        content
            .onChange(of: NuphosWatchBridge.scope(auth: auth, store: store), initial: true) { _, _ in
                NuphosWatchBridge.shared.bind(auth: auth, store: store)
            }
            .onChange(of: auth.generation) { _, _ in
                NuphosWatchBridge.shared.bind(auth: auth, store: store)
            }
    }
}

struct WatchSettings: View {
    @ObservedObject private var bridge = NuphosWatchBridge.shared
    @Environment(AuthSession.self) private var auth
    let store: AgentStore
    var body: some View {
        List {
            Section {
                WatchLinkStatus(link: bridge.link, recheck: { bridge.recheck() }, openWatchApp: Self.openWatchApp)
                if bridge.link != .unsupported {
                    syncControls
                }
            } header: {
                Text(verbatim: store.selectedTeam?.name ?? "")
            } footer: {
                if GroupPolicy.access == .off {
                    Text("Your watch only lists names and portraits of Bots you already chat with. Tap a portrait to load the chat. Sending a message or answering a question can start work.")
                } else {
                    Text("Swipe left or right on the watch menu to switch between Bots and group chats. Messages load when you open a chat. Leaving clears your draft.")
                    Text(GroupPolicy.access == .read
                        ? "Group chats are read-only."
                        : "Everyone in the group can see messages you send there. A message may prompt a Bot to start work.")
                }
            }
            .listRowBackground(Theme.surface)
            if bridge.link != .unsupported {
            Section {
                sectionToggle(.inbox, "Inbox")
                sectionToggle(.bots, "Bots")
                if GroupPolicy.access != .off { sectionToggle(.groups, "Group chats") }
            } header: {
                Text("Show on watch")
            } footer: {
                Text("The watch shows only ticked pages, in this order. Pages that are off are not sent to the watch, and what it kept of them is cleared. At least one stays on.")
            }
            .listRowBackground(Theme.surface)
            }
        }
        // The app accent is near-black (light) and near-white (dark), so a switch left to
        // it reads almost the same on and off. Give these switches a clear on colour.
        .tint(Theme.success)
        .navigationTitle("Apple Watch")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: NuphosWatchBridge.scope(auth: auth, store: store)) {
            bridge.bind(auth: auth, store: store)
        }
    }

    /// Hidden unless the system says something handles the link, so the button never dead-ends.
    private static var openWatchApp: (() -> Void)? {
        guard let url = URL(string: "itms-watch://"), UIApplication.shared.canOpenURL(url) else { return nil }
        return { UIApplication.shared.open(url) }
    }

    @ViewBuilder private var syncControls: some View {
                if bridge.menu == nil {
                    if NuphosWatchBridge.supportedOrigin(for: auth.token) == nil {
                        Text("Use HTTPS and sign in to the current server again before enabling sync.")
                            .font(.footnote).foregroundStyle(Theme.muted)
                            .accessibilityIdentifier("watch.unsupportedOrigin")
                    }
                    Button("Enable sync") { bridge.enable() }
                        .disabled(!bridge.available).accessibilityIdentifier("watch.enable")
                } else {
                    if let target = bridge.selected {
                        LabeledContent(target.isGroup ? "Current group" : "Current chat") { Text(verbatim: target.name) }
                    } else {
                        Text(bridge.installed ? "Choose a chat on your watch" : "Install the watch app to choose a chat")
                            .foregroundStyle(Theme.muted).accessibilityIdentifier("watch.chooseOnWatch")
                    }
                    Button("Stop sync", role: .destructive) { bridge.unlink() }
                        .accessibilityIdentifier("watch.stop")
                }
    }

    private func sectionToggle(_ section: PickerSection, _ title: LocalizedStringKey) -> some View {
        let on = bridge.sections.allows(section)
        return Toggle(title, isOn: Binding(get: { on }, set: { bridge.set(section, on: $0) }))
            .disabled(on && bridge.sections.list.count == 1)
            .accessibilityIdentifier("watch.section." + section.rawValue)
    }
}
