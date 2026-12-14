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
                Label(bridge.installed ? "Watch app installed" : "Watch app not connected",
                      systemImage: "applewatch")
                    .foregroundStyle(Theme.muted)
                if !bridge.installed {
                    Text("Pair your Apple Watch. If Nuphos doesn’t install automatically, open the Watch app on your iPhone. Under My Watch, find Nuphos in Available Apps and tap Install.")
                        .font(.footnote).foregroundStyle(Theme.muted)
                }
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
        }
        .navigationTitle("Apple Watch")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: NuphosWatchBridge.scope(auth: auth, store: store)) {
            bridge.bind(auth: auth, store: store)
        }
    }
}
