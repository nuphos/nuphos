#if targetEnvironment(simulator)
import SwiftUI
@main struct Host: App {
    @State var result: String?
    // `at:3` starts the Bots page on its fourth portrait, as coming back from a chat does.
    @State var positions: [PickerSection: Int] = [.bots: {
        let args = ProcessInfo.processInfo.arguments
        if let at = args.first(where: { $0.hasPrefix("at:") }), let index = Int(at.dropFirst(3)) { return index }
        return args.contains("many") ? 7 : 0
    }()]
    @State var count = 0
    @State var page: PickerSection = {
        // `persist` runs the real last-page store. `firstLaunch` clears it first.
        let args = ProcessInfo.processInfo.arguments
        let list = Host.offered(args)
        guard args.contains("persist") else {
            return args.contains(where: { $0.hasPrefix("show:") }) ? (list.first ?? .bots) : .bots
        }
        if args.contains("firstLaunch") { LastPage.forget() }
        return LastPage.restore(in: list)
    }()
    @State var shown = Host.offered(ProcessInfo.processInfo.arguments)

    /// `show:ibg` lists the pages the phone offers (i Inbox, b Bots, g Groups).
    static func offered(_ args: [String]) -> [PickerSection] {
        if let code = args.first(where: { $0.hasPrefix("show:") }) { return sections(code) }
        let inbox = args.contains("inbox") || args.contains("inboxEmpty") || args.contains("inboxError")
        let switching = args.contains("switch") || args.contains("empty") || inbox
        return (inbox ? [.inbox] : []) + (switching ? [.bots, .groups] : [.bots])
    }
    static func sections(_ code: String) -> [PickerSection] {
        let letters = code.drop(while: { $0 != ":" }).dropFirst()
        return WatchSections(inbox: letters.contains("i"), bots: letters.contains("b"), groups: letters.contains("g")).list
    }
    /// `waiting:150` sets the Inbox count, `size:184x224` the panel size (the 44 mm watch) and
    /// `type:xxxLarge` the text size.
    static func waiting(_ args: [String]) -> Int {
        args.first(where: { $0.hasPrefix("waiting:") }).flatMap { Int($0.dropFirst(8)) } ?? 3
    }
    static func size(_ args: [String]) -> (width: CGFloat, height: CGFloat) {
        guard let code = args.first(where: { $0.hasPrefix("size:") }) else { return (162, 197) }
        let parts = code.dropFirst(5).split(separator: "x").compactMap { Double($0) }
        return parts.count == 2 ? (CGFloat(parts[0]), CGFloat(parts[1])) : (162, 197)
    }
    static func typeSize(_ args: [String]) -> DynamicTypeSize {
        let sizes: [String: DynamicTypeSize] = ["large": .large, "xLarge": .xLarge, "xxLarge": .xxLarge, "xxxLarge": .xxxLarge,
                                                "accessibility1": .accessibility1, "accessibility3": .accessibility3]
        return args.first(where: { $0.hasPrefix("type:") }).flatMap { sizes[String($0.dropFirst(5))] } ?? .large
    }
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
            else if let detailIndex = ["detailChoice", "detailText", "detailUnsupported", "detailForm", "detailMulti", "detailApproval"].firstIndex(where: args.contains) {
                let item = sample[detailIndex]
                InboxDetail(item: item, act: { @MainActor action in
                    count += 1
                    result = "inbox-" + describe(action)
                    return nil
                }, close: { if result == nil { result = "closed" } })
                .frame(width: 162, height: 197)
                .foregroundStyle(Ink.text).background(Ink.canvas).buttonStyle(Press()).clipped()
                .accessibilityElement(children: .contain).accessibilityIdentifier("detail")
            }
            else if let name = args.first(where: { $0.hasPrefix("link:") }) {
                let states: [String: WatchLink] = ["unsupported": .unsupported, "checking": .checking, "notPaired": .notPaired,
                                                   "notInstalled": .notInstalled, "unreachable": .unreachable, "ready": .ready]
                Form {
                    Section {
                        WatchLinkStatus(link: states[String(name.dropFirst(5))] ?? .ready,
                                        recheck: { count += 1 })
                    }
                    Text(verbatim: "rechecks-\(count)").accessibilityIdentifier("link.calls")
                }
            }
            else if args.contains("iconLogic") {
                Text(verbatim: Host.iconLogicFailures().isEmpty ? "icons-ok" : "icons-bad " + Host.iconLogicFailures().joined(separator: ","))
                    .accessibilityIdentifier("icon.logic")
            }
            else if args.contains("toggles") {
                // The app accent is near-black in light and near-white in dark, so a
                // switch left to it barely differs from its off state in the dark.
                let accent = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.95, green: 0.94, blue: 0.93, alpha: 1) : UIColor(red: 0.11, green: 0.10, blue: 0.09, alpha: 1) })
                let green = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.37, green: 0.71, blue: 0.49, alpha: 1) : UIColor(red: 0.17, green: 0.45, blue: 0.27, alpha: 1) })
                List {
                    Section("Show on watch") {
                        Toggle("Inbox", isOn: .constant(true))
                        Toggle("Bots", isOn: .constant(true))
                        Toggle("Group chats", isOn: .constant(false))
                    }
                }
                .tint(args.contains("tinted") ? green : accent)
                .accessibilityIdentifier("toggles")
            }
            else if args.contains("linkLogic") {
                Text(verbatim: Host.linkLogicFailures().isEmpty ? "logic-ok" : "logic-bad " + Host.linkLogicFailures().joined(separator: ","))
                    .accessibilityIdentifier("link.logic")
            }
            else if args.contains("picker") {
                let inbox = shown.contains(.inbox)
                let switching = shown.count > 1 || args.contains("empty")
                // `name:<text>` renames the first Bot, to compare names of different lengths.
                let bots: [LiveTarget] = {
                    var list = Array(faces.prefix(switching ? 2 : args.contains("one") ? 1 : args.contains("many") ? 9 : 6))
                    if let name = args.first(where: { $0.hasPrefix("name:") }), let first = list.first {
                        list[0] = LiveTarget(id: first.id, name: String(name.dropFirst(5)), avatar: first.avatar, writable: true)
                    }
                    return list
                }()
                let rosters: [PickerSection: [LiveTarget]] = [.bots: bots, .groups: args.contains("empty") ? [] : groups]
                VStack(spacing: 4) {
                PickerPages(sections: shown, selection: $page) { section in
                    if section == .inbox {
                        InboxList(snapshot: args.contains("inboxError") ? nil
                                    : InboxSnapshot(items: args.contains("inboxEmpty") ? [] : sample,
                                                    waiting: args.contains("inboxEmpty") ? 0 : Host.waiting(args), snoozed: 0),
                                  problem: args.contains("inboxError") ? .service : nil, busy: false,
                                  open: { item in result = "open-" + item.title }, refresh: { count += 1 })
                            .allowsHitTesting(page == section)
                    } else {
                    let roster = rosters[section] ?? []
                    let position = Binding(get: { positions[section] ?? 0 }, set: { positions[section] = $0 })
                    BotPicker(items: roster, more: nil, position: position, reduceMotion: args.contains("reduced"),
                              checking: args.contains("loading"), choose: { item in
                        count += 1
                        result = item.id == roster[position.wrappedValue].id ? item.name : "incorrect"
                    }, loadMore: { _ in result = "unexpected" },
                              photo: { $0.photoTag.flatMap(Host.photo(for:)) }, facePhoto: { Host.photo(for: $0) }, section: section)
                    }
                }
                // The watch pager keeps a strip for its page dots. `dots` makes the panel do the same.
                .padding(.bottom, args.contains("dots") && switching ? 7 : 0)
                .onChange(of: page) { _, value in if args.contains("persist") { LastPage.save(value) } }
                .frame(width: Host.size(args).width, height: Host.size(args).height)
                .dynamicTypeSize(Host.typeSize(args))
                .foregroundStyle(Ink.text).background(Ink.canvas).buttonStyle(Press()).clipped()
                .accessibilityElement(children: .contain).accessibilityIdentifier("picker")
                // Stands in for the phone changing its choice while the watch is open.
                if args.contains(where: { $0.hasPrefix("show:") }) {
                    HStack(spacing: 3) {
                        ForEach(["i", "b", "g", "ib", "ig", "bg", "ibg"], id: \.self) { code in
                            Button(code) {
                                shown = Host.sections("show:" + code)
                                page = LastPage.settle(page, in: shown)
                                if args.contains("persist") { LastPage.save(page) }
                            }.accessibilityIdentifier("sections-" + code).font(.caption2)
                        }
                    }
                }
                }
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
    private var groups: [LiveTarget] { args.contains("groupFaces") ? faceGroups : plainGroups }

    private static func jpeg(_ color: UIColor) -> Data {
        UIGraphicsImageRenderer(size: CGSize(width: 64, height: 64)).jpegData(withCompressionQuality: 0.7) { ctx in
            color.setFill(); ctx.fill(CGRect(x: 0, y: 0, width: 64, height: 64))
            UIColor.white.setFill(); ctx.fill(CGRect(x: 16, y: 16, width: 32, height: 32))
        }
    }

    /// One group per icon rule: own photo, a lone Bot, two faces, three faces, nobody.
    private var faceGroups: [LiveTarget] {
        let bot = { (name: String, asset: String, tint: String?) in LiveFace(name: name, avatar: asset, tint: tint) }
        return [
            .init(id: UUID(), name: "照片群", avatar: nil, writable: true, group: true, photoTag: "tag-photo"),
            .init(id: UUID(), name: "單一成員", avatar: nil, writable: true, group: true,
                  members: [bot("畫家", "01-vermeer-girl", "sky")]),
            .init(id: UUID(), name: "兩人群", avatar: nil, writable: true, group: true,
                  members: [bot("畫家", "01-vermeer-girl", "peach"), LiveFace(name: "Ada Lovelace")]),
            .init(id: UUID(), name: "三人群", avatar: nil, writable: true, group: true,
                  members: [bot("音樂家", "06-beethoven", "mint"), LiveFace(name: "王小明", photoTag: "tag-face"),
                            bot("科學家", "12-newton", nil)]),
            .init(id: UUID(), name: "沒有成員", avatar: nil, writable: true, group: true),
        ]
    }

    static func photo(for tag: String) -> Data? {
        tag == "tag-photo" ? jpeg(.systemTeal) : tag == "tag-face" ? jpeg(.systemOrange) : nil
    }

    private let plainGroups: [LiveTarget] = [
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
    private var sample: [InboxItem] {
        func item(_ title: String, _ kind: InboxItem.Kind, body: String = "", task: Bool = false, cut: Bool = false,
                  options: [String] = [], steps: [InboxStep] = [], free: Bool = false, why: InboxItem.Why? = nil,
                  source: String = "設計助手", avatar: String? = "07-ada") -> InboxItem {
            .init(id: UUID(), check: title, source: source, avatar: avatar, task: task, title: title, body: body, cut: cut,
                  options: options, kind: kind, asked: nil, steps: steps, free: free, why: why)
        }
        return [
            item("主色要用哪個？", .choice, body: "首頁改版需要先決定主色，之後才能調整字級與按鈕。", options: ["綠", "藍", "紅"], free: true),
            item("新頁面要叫什麼名稱？", .text, task: true, cut: true, free: true),
            item("請提供 API 金鑰", .unsupported, why: .secret, source: "畫家", avatar: "01-vermeer-girl"),
            item("設計偏好", .form, body: "兩個小問題，答完一起送出。",
                 steps: [.init(text: "主色？", options: ["綠", "藍"], multi: false, free: true),
                         .init(text: "形狀（可複選）", options: ["圓", "方", "扁"], multi: true, free: true)], free: true),
            item("要啟用哪些功能？", .form, steps: [.init(text: "要啟用哪些功能？", options: ["深色模式", "通知", "同步"], multi: true, free: false)]),
            item("請核准部署計畫", .approval, body: "已附 1 份說明文件，手錶無法開啟。\n\n計畫：升級資料庫\n步驟 3：備份、升級、驗證\n費用：每月約 $12\n最壞情況：服務中斷十分鐘",
                 source: "畫家", avatar: "01-vermeer-girl")]
    }
    private func describe(_ action: InboxAct) -> String {
        switch action {
        case .choose(let index): "choose\(index)"
        case .text(let words): "text-" + words
        case .form(let replies):
            "form-" + replies.map { $0.words.map { "w" + $0 } ?? "p" + $0.picks.map(String.init).joined(separator: ",") }
                .joined(separator: "|")
        case .approve: "approve"
        case .reject: "reject"
        case .snooze(let when): "snooze-\(when)"
        case .dismiss: "dismiss"
        }
    }
    static func iconLogicFailures() -> [String] {
        let a = LiveFace(name: "A"), b = LiveFace(name: "B"), c = LiveFace(name: "C"), d = LiveFace(name: "D")
        var bad: [String] = []
        func expect(_ name: String, _ got: GroupIcon, _ want: GroupIcon) { if got != want { bad.append(name) } }
        expect("photo-wins", GroupIcon.choose(hasPhoto: true, members: [a, b]), .photo)
        expect("none", GroupIcon.choose(hasPhoto: false, members: nil), .initial)
        expect("empty", GroupIcon.choose(hasPhoto: false, members: []), .initial)
        expect("one", GroupIcon.choose(hasPhoto: false, members: [a]), .single(a))
        expect("two", GroupIcon.choose(hasPhoto: false, members: [a, b]), .cluster([a, b]))
        expect("max3", GroupIcon.choose(hasPhoto: false, members: [a, b, c, d]), .cluster([a, b, c]))
        if LiveFace(name: "Ada Lovelace").initials != "AL" || LiveFace(name: "ada").initials != "AD" { bad.append("initials") }
        if LiveFace(name: "x", tint: "sky").tintHex != 0xD6E6F7 || LiveFace(name: "x", tint: "nope").tintHex != 0xFFFFFF { bad.append("tint") }
        return bad
    }
    /// Walks all 32 input combinations against an independent reading of the rules.
    static func linkLogicFailures() -> [String] {
        var bad: [String] = []
        for bits in 0..<32 {
            let (sup, act, pair, inst, reach) = (bits & 1 != 0, bits & 2 != 0, bits & 4 != 0, bits & 8 != 0, bits & 16 != 0)
            let expected: WatchLink = !sup ? .unsupported : !act ? .checking : !pair ? .notPaired : !inst ? .notInstalled : !reach ? .unreachable : .ready
            let got = WatchLink(supported: sup, activated: act, paired: pair, appInstalled: inst, reachable: reach)
            if got != expected { bad.append(String(bits)) }
            // Only a fully working link counts as ready.
            if (got == .ready) != (sup && act && pair && inst && reach) { bad.append("r" + String(bits)) }
        }
        return bad
    }
    var associated: String { answeredSecond ? "測試通過" : "返回" }
}
#endif
