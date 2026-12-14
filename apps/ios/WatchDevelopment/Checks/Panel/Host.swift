#if targetEnvironment(simulator)
import SwiftUI
@main struct Host: App {
    @State var result: String?
    @State var positions: [PickerSection: Int] = [.bots: ProcessInfo.processInfo.arguments.contains("many") ? 7 : 0]
    @State var count = 0
    @State var page = PickerSection.bots
    @State var left = Set<Int>()
    @State var right = Set<Int>()
    @State var answeredSecond = false
    let args = ProcessInfo.processInfo.arguments
    var body: some Scene {
        WindowGroup {
            if let result {
                VStack {
                    Text(verbatim: result + "-calls-" + String(count))
                    // Leaving a chat returns to the page that opened it.
                    Button("返回") { self.result = nil }.accessibilityIdentifier("return")
                }
            }
            else if args.contains("picker") {
                let switching = args.contains("switch") || args.contains("empty")
                let bots = Array(faces.prefix(switching ? 2 : args.contains("one") ? 1 : args.contains("many") ? 9 : 6))
                let rosters: [PickerSection: [LiveTarget]] = [.bots: bots, .groups: args.contains("empty") ? [] : groups]
                PickerPages(sections: switching ? [.bots, .groups] : [.bots], selection: $page) { section in
                    let roster = rosters[section] ?? []
                    let position = Binding(get: { positions[section] ?? 0 }, set: { positions[section] = $0 })
                    BotPicker(items: roster, more: nil, position: position, reduceMotion: args.contains("reduced"),
                              checking: args.contains("loading"), choose: { item in
                        count += 1
                        result = item.id == roster[position.wrappedValue].id ? item.name : "incorrect"
                    }, loadMore: { _ in result = "unexpected" }, section: section)
                }
                // The watch pager keeps a strip for its page dots. `dots` makes the panel do the same.
                .padding(.bottom, args.contains("dots") && switching ? 7 : 0)
                .frame(width: 162, height: 197)
                .foregroundStyle(Ink.text).background(Ink.canvas).buttonStyle(Press()).clipped()
                .accessibilityElement(children: .contain).accessibilityIdentifier("picker")
            }
            else if args.contains("groupDraft") {
                VStack(spacing: 3) {
                    ConversationTitle(name: "設計交流", isGroup: true)
                    ScrollView {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("小林").font(.system(size: 12, weight: .medium)).foregroundStyle(Ink.secondary)
                            Text("看這版嗎？").font(.system(size: 15))
                            DraftPreview(recipient: "群組 · 設計交流", text: "一起看")
                        }
                    }
                    HStack(spacing: 4) {
                        Image(systemName: "chevron.left").frame(width: 33, height: 36)
                        Image(systemName: "xmark").frame(maxWidth: .infinity, minHeight: 36)
                        Image(systemName: "pencil").frame(maxWidth: .infinity, minHeight: 36)
                        WristSendButton(enabled: true, recipient: "設計交流", group: true) {
                            count += 1
                            result = "sent"
                        }.frame(minWidth: 61)
                    }
                }.padding(.horizontal, 4).frame(width: 162, height: 197)
                .foregroundStyle(Ink.text).background(Ink.canvas).buttonStyle(Press()).clipped()
                .accessibilityElement(children: .contain).accessibilityIdentifier("draftPanel")
            }
            else if args.contains("draft") {
                VStack(spacing: 3) {
                    ScrollView { DraftPreview(recipient: "測試", text: "一則草稿") }
                    HStack(spacing:4) {
                        Color.clear.frame(width:33, height:36)
                        Color.clear.frame(maxWidth:.infinity, minHeight:36, maxHeight:36)
                        Color.clear.frame(maxWidth:.infinity, minHeight:36, maxHeight:36)
                        WristSendButton(enabled: true, recipient:"測試") {
                            count += 1
                            result = "sent"
                        }.frame(minWidth:43)
                    }
                }.padding(.horizontal,4).frame(width:162, height:197).background(Ink.canvas)
                    .foregroundStyle(Ink.text).buttonStyle(Press()).clipped()
            } else {
                VStack(spacing:3) {
                    ConversationTitle(name: args.contains("inactive") ? nil : "設計助手")
                    ScrollView {
                        VStack(spacing:8) {
                            ChoicePanel(card: .init(id:"first", title:"配色", body:"選擇主色", options:["綠","藍","紅"],
                                                    multiple: !args.contains("single")),
                                        bot:"測試", position:"1/2", active:true, sending:false, picks:$left) { indices in
                                count += 1
                                result = "checked-" + indices.map(String.init).joined()
                            }
                            if args.contains("pair") && !answeredSecond {
                                ChoicePanel(card: .init(id:"second", title:"形狀", body:"選一個", options:["圓","方","扁"], multiple:false),
                                            bot:"測試", position:"2/2", active:true, sending:false, picks:$right) { indices in
                                    count += 1
                                    if indices == [2] && left == [0] { answeredSecond = true }
                                    else { result = "incorrect" }
                                }
                            }
                        }.padding(.horizontal, 6)
                    }.clipped().contentShape(Rectangle())
                    Button { result = "back" } label: { Text(associated).frame(maxWidth:.infinity,minHeight:36) }
                        .accessibilityIdentifier("back")
                }.frame(width:162, height:197).foregroundStyle(Ink.text).background(Ink.canvas)
                    .buttonStyle(Press()).clipped()
            }
        }
    }
    private let groups: [LiveTarget] = [
        .init(id: UUID(), name: "設計交流", avatar: nil, writable: false, group: true),
        .init(id: UUID(), name: "產品討論", avatar: nil, writable: true, group: true)
    ]
    private let faces: [LiveTarget] = [
        .init(id: UUID(), name: "畫家", avatar: "01-vermeer-girl", writable: true),
        .init(id: UUID(), name: "音樂家", avatar: "06-beethoven", writable: true),
        .init(id: UUID(), name: "工程師", avatar: "07-ada", writable: true),
        .init(id: UUID(), name: "一個名字比較長的設計研究夥伴", avatar: "10-van-gogh", writable: true),
        .init(id: UUID(), name: "測試", avatar: nil, writable: true),
        .init(id: UUID(), name: "飛行員", avatar: "29-amelia-earhart", writable: true),
        .init(id: UUID(), name: "測試七", avatar: nil, writable: true),
        .init(id: UUID(), name: "測試八", avatar: nil, writable: true),
        .init(id: UUID(), name: "測試九", avatar: nil, writable: true)
    ]
    var associated: String { answeredSecond ? "測試通過" : "返回" }
}
#endif
