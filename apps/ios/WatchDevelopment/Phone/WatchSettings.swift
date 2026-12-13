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
                Label(bridge.installed ? "已安裝手錶版" : "尚未連上手錶版", systemImage: "applewatch")
                    .foregroundStyle(Theme.muted)
                if !bridge.installed {
                    Text("請先配對 Apple Watch。若未自動安裝，請在 iPhone 的 Watch App 打開「我的手錶」，在「可用的 App」找到 Nuphos，點「安裝」。")
                        .font(.footnote).foregroundStyle(Theme.muted)
                }
                if bridge.menu == nil {
                    if NuphosWatchBridge.supportedOrigin(for: auth.token) == nil {
                        Text("請確認使用 HTTPS，並在目前的伺服器重新登入後開啟同步。")
                            .font(.footnote).foregroundStyle(Theme.muted)
                            .accessibilityIdentifier("watch.unsupportedOrigin")
                    }
                    Button("開啟同步") { bridge.enable() }
                        .disabled(!bridge.available).accessibilityIdentifier("watch.enable")
                } else {
                    if let target = bridge.selected {
                        LabeledContent(target.isGroup ? "目前群組" : "目前對話") { Text(verbatim: target.name) }
                    } else {
                        Text(bridge.installed ? "請在手錶上選擇對話" : "手錶版安裝後即可選擇對話")
                            .foregroundStyle(Theme.muted).accessibilityIdentifier("watch.chooseOnWatch")
                    }
                    Button("停止同步", role: .destructive) { bridge.unlink() }
                        .accessibilityIdentifier("watch.stop")
                }
            } header: {
                Text(verbatim: store.selectedTeam?.name ?? "")
            } footer: {
                if GroupPolicy.access == .off {
                    Text("手錶只列出已有私聊的 Bot 名稱和頭像。點頭像才會讀取該對話。傳送訊息或作答可能讓 Bot 開始工作。")
                } else {
                    Text("在手錶選單末頁切換 Bot 和群組聊天。點進對話才會讀取文字，離開時會清除草稿。")
                    Text(GroupPolicy.access == .read ? "群組聊天僅供閱讀。" : "傳到群組的訊息會讓群組成員看見，也可能讓 Bot 開始工作。")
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
