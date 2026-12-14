import Foundation

enum PickerSection: String, Equatable {
    case inbox, bots, groups
    var title: String {
        switch self { case .inbox: "收件匣"; case .bots: "Bot"; case .groups: "群組聊天" }
    }
    var icon: String {
        switch self { case .inbox: "tray.fill"; case .bots: "person.crop.circle"; case .groups: "person.3.fill" }
    }
}

/// The page the person last used. The watch opens on it again after a relaunch.
/// Nothing stored (first launch) lands on the Inbox. A stored page that is not
/// on offer now, such as Groups after group chat was turned off, falls back too.
enum LastPage {
    static let key = "watch.lastPage"
    static func restore(in sections: [PickerSection], from defaults: UserDefaults = .standard) -> PickerSection {
        if let raw = defaults.string(forKey: key), let page = PickerSection(rawValue: raw),
           sections.contains(page) { return page }
        return sections.contains(.inbox) ? .inbox : (sections.first ?? .bots)
    }
    /// The page to show after the offered pages changed while the app was open.
    static func settle(_ page: PickerSection, in sections: [PickerSection], from defaults: UserDefaults = .standard) -> PickerSection {
        sections.contains(page) ? page : restore(in: sections, from: defaults)
    }
    static func save(_ page: PickerSection, to defaults: UserDefaults = .standard) {
        defaults.set(page.rawValue, forKey: key)
    }
    static func forget(from defaults: UserDefaults = .standard) {
        defaults.removeObject(forKey: key)
    }
}

/// Where the iPhone stands with its Apple Watch, worst case first.
enum WatchLink: Equatable {
    case unsupported, checking, notPaired, notInstalled, unreachable, ready

    init(supported: Bool, activated: Bool, paired: Bool, appInstalled: Bool, reachable: Bool) {
        if !supported { self = .unsupported }
        else if !activated { self = .checking }
        else if !paired { self = .notPaired }
        else if !appInstalled { self = .notInstalled }
        else if !reachable { self = .unreachable }
        else { self = .ready }
    }
}

/// Which pages the watch offers, in the fixed order Inbox, Bots, Groups. The
/// iPhone owns the choice and sends it with the sync revision. A section that is
/// off is never served to the watch. Groups also stay behind `GroupPolicy`.
struct WatchSections: Equatable {
    var inbox = true
    var bots = true
    var groups = true
    static let key = "watch.sections"

    init(inbox: Bool = true, bots: Bool = true, groups: Bool = true) {
        self.inbox = inbox; self.bots = bots; self.groups = groups
    }
    init(wire: String) {
        let names = Set(wire.split(separator: ",").map(String.init))
        self.init(inbox: names.contains("inbox"), bots: names.contains("bots"), groups: names.contains("groups"))
    }
    var list: [PickerSection] {
        (inbox ? [.inbox] : []) + (bots ? [.bots] : []) + (groups && GroupPolicy.access != .off ? [.groups] : [])
    }
    var wire: String { list.map(\.rawValue).joined(separator: ",") }
    func allows(_ section: PickerSection) -> Bool { list.contains(section) }
    func setting(_ section: PickerSection, _ on: Bool) -> WatchSections {
        var next = self
        switch section { case .inbox: next.inbox = on; case .bots: next.bots = on; case .groups: next.groups = on }
        return next
    }
    static func stored(from defaults: UserDefaults = .standard) -> WatchSections {
        defaults.string(forKey: key).map(WatchSections.init(wire:)) ?? WatchSections()
    }
    func save(to defaults: UserDefaults = .standard) { defaults.set(wire, forKey: Self.key) }
}

// A build-time ceiling. Never infer permission from an incoming watch request.
enum GroupPolicy {
    enum Access { case off, read, send }
    static let access: Access = .send
}

/// One member face of a group, as the phone shares it. A Bot is an asset name
/// (never a URL) and a tint; a person with an uploaded picture has a tag for the
/// small JPEG the phone sends on request (like the group photo).
struct LiveFace: Codable, Equatable {
    let name: String
    var avatar: String? = nil
    var tint: String? = nil
    var photoTag: String? = nil

    /// The tints a Bot's character may sit on, as on the phone and Desktop.
    static let tints: [String: UInt32] = [
        "sand": 0xF2E7D3, "peach": 0xF8DCCB, "rose": 0xF6D5DE, "lilac": 0xE5DCF5,
        "sky": 0xD6E6F7, "mint": 0xD3EEDF, "sage": 0xE1E9D1, "slate": 0xE1E4EA,
    ]
    var tintHex: UInt32 { tint.flatMap { Self.tints[$0] } ?? 0xFFFFFF }

    /// A person's initials: first letters of the first and last words, or the
    /// first two letters of a single word (as the phone's AvatarView).
    var initials: String {
        let words = name.split(whereSeparator: { $0.isWhitespace })
        if words.count >= 2, let a = words.first?.first, let b = words.last?.first { return String(a) + String(b) }
        return String(name.prefix(2)).uppercased()
    }
}

/// What a group's icon shows, by the Desktop rule: its own photo; else the
/// member faces (one alone, or up to three in a cluster); else the title's initial.
enum GroupIcon: Equatable {
    case photo
    case single(LiveFace)
    case cluster([LiveFace])
    case initial

    /// Where the cluster's faces sit in a 36-unit box, the last speaker largest.
    static let slots: [(x: Double, y: Double, size: Double)] = [(0, 0, 24), (18, 12, 18), (5, 22, 14)]

    static func choose(hasPhoto: Bool, members: [LiveFace]?) -> GroupIcon {
        if hasPhoto { return .photo }
        let faces = Array((members ?? []).prefix(slots.count))
        switch faces.count {
        case 0: return .initial
        case 1: return .single(faces[0])
        default: return .cluster(faces)
        }
    }
}

// Shares only display data and a revocable, random selection handle with the
// watch. Decision identifiers and conversation identifiers stay on the phone.
struct LiveTarget: Codable, Equatable, Identifiable {
    let id: UUID
    let name: String
    let avatar: String?
    let writable: Bool
    var group: Bool? = nil
    var isGroup: Bool { group == true }
    // A short fingerprint of the group photo thumbnail the phone can send on request.
    var photoTag: String? = nil
    // A group's member faces (at most three), as the Desktop chat icon draws them.
    var members: [LiveFace]? = nil

    // Asset names only. Never relay an uploaded photo URL to the watch.
    static let bundled: Set<String> = [
        "01-vermeer-girl",
        "02-leonardo",
        "03-mona-lisa",
        "04-venus",
        "05-rembrandt",
        "06-beethoven",
        "07-ada",
        "08-socrates",
        "09-frida",
        "10-van-gogh",
        "11-mozart",
        "12-newton",
        "13-shakespeare",
        "14-napoleon",
        "15-cleopatra",
        "16-athena",
        "17-the-scream",
        "18-american-gothic",
        "19-the-fifer",
        "20-son-of-man",
        "21-the-milkmaid",
        "22-lady-with-an-ermine",
        "23-girl-with-peaches",
        "24-the-blue-boy",
        "25-infanta",
        "26-the-swing",
        "27-the-astronomer",
        "28-the-sleeping-gypsy",
        "29-amelia-earhart",
    ]
}

struct WristPost: Codable, Equatable, Identifiable {
    let id: String
    let mine: Bool
    let text: String
    enum Hint: String, Codable {
        case attachment = "附件"
        case inbox = "待處理問題"
        case unsupported = "其他內容"
    }
    var hint: Hint?
    var time: Date?
    var requestsChoices: Bool?
    var senderName: String?

    // A bot can send a long answer in one post. Break it into stable, ordered
    // fragments, including when the text has unusual Unicode or JSON escaping.
    func fragments() -> [WristPost] {
        guard text.utf8.count > 4400 else { return [self] }
        var result: [WristPost] = []
        var part = ""
        for scalar in text.unicodeScalars {
            if part.utf8.count + scalar.utf8.count > 4400 {
                result.append(WristPost(id: "\(id)#\(result.count)", mine: mine, text: part, senderName: senderName))
                part = ""
            }
            part.unicodeScalars.append(scalar)
        }
        result.append(WristPost(id: "\(id)#\(result.count)", mine: mine, text: part, senderName: senderName))
        if !result.isEmpty {
            result[result.count - 1].hint = hint
            result[result.count - 1].time = time
            result[result.count - 1].requestsChoices = requestsChoices
        }
        return result
    }
}

struct LivePage: Codable, Equatable {
    var items: [WristPost]
    var more: Bool

    static func pack(_ posts: [WristPost], before: String?, truncated: Bool) throws -> Self {
        let end: Int
        if let before {
            guard let position = posts.firstIndex(where: { $0.id == before }) else { throw LiveProblem.changed }
            end = position
        } else { end = posts.count }
        var size = 0, start = end
        while start > 0 && end - start < 24 {
            let bytes = try JSONEncoder().encode(posts[start - 1]).count + 1
            if size + bytes > 39000 { break }
            size += bytes
            start -= 1
        }
        guard end == 0 || start < end else { throw LiveProblem.large }
        let page = Array(posts[start..<end])
        guard Set(page.map(\.id)).count == page.count else { throw LiveProblem.changed }
        return Self(items: page, more: start > 0 || truncated)
    }

    mutating func apply(_ new: Self, before: String?) {
        if let before {
            guard before == items.first?.id else { return }
            let known = Set(items.map(\.id))
            items.insert(contentsOf: new.items.filter { !known.contains($0.id) }, at: 0)
            more = new.more && !new.items.isEmpty
        } else if new.more, let first = new.items.first, let pos = items.firstIndex(where: { $0.id == first.id }) {
            items.replaceSubrange(pos..., with: new.items)
        } else {
            self = new
        }
    }
}

enum LiveProblem: String, Error, Codable {
    case outdated = "題目已變更或已結束。請重新整理。"
    case uncertain = "未確認作答結果。請在手機收件匣核對。"
    case usePhone = "請在 iPhone 的 Nuphos 收件匣處理。"
    case offline = "請確認 iPhone 連線。"
    case changed = "對話已變更，請在手錶重選。"
    case stopped = "請在手機的帳號 → Apple Watch 開啟同步。"
    case login = "請在 iPhone 重新登入。"
    case consent = "請先在 Nuphos 確認 AI 使用條款。"
    case denied = "請在 Nuphos 確認權限。"
    case readOnly = "目前只能閱讀。"
    case large = "內容過長，請在手機查看。"
    case delivery = "未確認送達，請先核對對話。"
    case service = "暫時無法更新。"
    case storage = "請先解鎖 iPhone。"
    case identity = "請在 iPhone 確認目前帳號。"
    case configuration = "請在 iPhone 檢查 Nuphos 連線設定。"
    case invalid = "登入已中斷或逾時，請重新開始。"
}

struct LiveQuery: Codable {
    enum Action: Codable {
        case status
        case directory(more: UUID?)
        case groups(more: UUID?)
        case choose(UUID)
        case questions(selection: UUID)
        case answer(selection: UUID, card: String, indices: [Int], confirmed: Bool)
        case read(selection: UUID, before: String?, known: String?)
        case send(selection: UUID, draft: UUID, text: String, confirmed: Bool, group: Bool? = nil)
        case inbox
        case inboxAct(handle: UUID, check: String, act: InboxAct)
        case photo(UUID, face: Int? = nil)
    }
    let nonce: UUID
    let live: Action
    init(_ action: Action) { nonce = UUID(); live = action }
}

struct LiveReply: Codable {
    enum Value: Codable {
        case target(LiveTarget?)
        case menu([LiveTarget], more: UUID?)
        case history(LivePage, writable: Bool)
        case unchanged(writable: Bool)
        case accepted(UUID)
        case questions(ChoiceBatch)
        case answered(String)
        case inbox(InboxSnapshot)
        case inboxDone(UUID)
        case photo(Data)
        case failure(LiveProblem)
    }
    let nonce: UUID
    let result: Value
    func encoded() -> Data {
        if let data = try? JSONEncoder().encode(self), data.count < 48000 { return data }
        return (try? JSONEncoder().encode(Self(nonce: nonce, result: .failure(.large)))) ?? Data()
    }
}

// Bounded set of eligible questions. No Inbox or Bot IDs.
struct WristChoice: Codable, Equatable, Identifiable {
    let id, title, body: String
    let options: [String]
    let multiple: Bool

    func picks(_ indices: [Int]) -> [String]? {
        guard !indices.isEmpty, multiple || indices.count == 1,
              Set(indices).count == indices.count,
              indices.allSatisfy(options.indices.contains) else { return nil }
        return indices.sorted().map { options[$0] }
    }
    func toggling(_ index: Int, in picked: Set<Int>) -> Set<Int> {
        guard options.indices.contains(index) else { return picked }
        if picked.contains(index) { return picked.subtracting([index]) }
        return multiple ? picked.union([index]) : [index]
    }
}
struct ChoiceBatch: Codable, Equatable {
    var cards: [WristChoice]
    var first: WristChoice? { cards.first }
    let count: Int
    let onPhone: Bool
}

// Inbox projection (nuphos/nuphos#7000). Opaque handles only: no
// session or request identifiers, no files, and a truncated body.
enum InboxAct: Codable, Equatable {
    enum Snooze: String, Codable { case hour, tomorrow }
    case choose(Int)
    case text(String)
    /// One reply per question, in order.
    case form([InboxReply])
    case approve
    case reject
    case snooze(Snooze)
    case dismiss
}

/// One question's answer: the picked options by position, or words in place of them.
struct InboxReply: Codable, Equatable {
    var picks: [Int] = []
    var words: String?
}

struct InboxStep: Codable, Equatable {
    let text: String
    let options: [String]
    let multi: Bool
    /// Words may answer it in place of the options.
    let free: Bool
}

struct InboxItem: Codable, Equatable, Identifiable {
    enum Kind: String, Codable { case choice, text, form, approval, unsupported }
    /// Why a question cannot be answered on the wrist.
    enum Why: String, Codable { case secret, connect, plan, size, other }
    let id: UUID
    let check: String
    let source: String
    var avatar: String?
    var task: Bool
    let title: String
    let body: String
    var cut: Bool
    let options: [String]
    let kind: Kind
    var asked: Date?
    var steps: [InboxStep]
    var free: Bool
    var why: Why?
}

struct InboxSnapshot: Codable, Equatable {
    var items: [InboxItem]
    var waiting: Int
    var snoozed: Int
}
