import SwiftUI
import WatchConnectivity

enum WatchAppName {
    static let display = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "Nuphos"
}

struct PhoneGuide: View, Identifiable {
    let title, place, detail: String
    var id: String { title + place + detail }
    var back: () -> Void

    var body: some View {
        VStack(spacing: 4) {
            HStack(spacing: 5) {
                Image(systemName: "iphone")
                Text(title).font(.system(size: 14, weight: .semibold))
            }.padding(.leading, 8).padding(.trailing, 47)
                .frame(maxWidth: .infinity, minHeight: 34, alignment: .leading)
            .background(Ink.canvas).zIndex(2)
            ScrollView {
                VStack(alignment: .leading, spacing: 5) {
                    Text(verbatim: place).font(.system(size: 14, weight: .semibold)).minimumScaleFactor(0.86)
                    Text(verbatim: detail).foregroundStyle(Ink.secondary).font(.system(size: 13))
                }.fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 5)
            }.clipped().contentShape(Rectangle())
            Button(action: back) {
                Text("Back to chat").font(.system(size: 14, weight: .medium))
                    .frame(maxWidth: .infinity, minHeight: 35)
                    .foregroundStyle(Ink.canvas).background(Ink.text, in: Capsule())
            }
        }.padding(.horizontal, 6).padding(.bottom, 4).foregroundStyle(Ink.text)
            .buttonStyle(Press()).background(Ink.canvas.ignoresSafeArea())
            .ignoresSafeArea(.container, edges: .top).privacySensitive()
    }
}


@main
struct NuphosCompanionApp: App {
    var body: some Scene { WindowGroup { LiveDirectory() } }
}

@MainActor
final class PhoneLink: NSObject, ObservableObject, WCSessionDelegate {
    @Published private(set) var live: LiveTarget?
    @Published private(set) var checking = true
    @Published private(set) var problem: LiveProblem?
    @Published private(set) var rosters: [PickerSection: Roster] = [:]
    @Published var page: PickerSection = LastPage.restore(in: [.inbox, .bots])
    // The phone honours handles from the section it served last, so only that
    // one is fresh. A stale page keeps its portraits and positions on screen.
    private(set) var fresh: PickerSection?
    // The pages the iPhone offers. It decides, and the watch keeps the last answer.
    @Published private(set) var enabled = WatchSections.stored()
    var sections: [PickerSection] { enabled.list }

    /// Takes a new choice from the phone. Whatever a page that went off held is dropped.
    @discardableResult
    private func adopt(_ wire: String?) -> Bool {
        guard let wire else { return false }
        let next = WatchSections(wire: wire)
        guard next != enabled else { return false }
        enabled = next
        next.save()
        if !next.allows(.groups) { photos = [:]; PhotoCache.clear() }
        return true
    }

    // Prototype Inbox (nuphos/nuphos#7000). The phone sends a compact projection.
    @Published private(set) var inbox: InboxSnapshot?
    @Published private(set) var inboxProblem: LiveProblem?
    @Published private(set) var inboxBusy = false
    @Published var inboxDetail: InboxItem?
    private var inboxTicket = UUID()
    // Group thumbnails by tag. The phone makes them, the watch only keeps them.
    private var photos: [String: Data] = [:]
    @Published private(set) var photoRevision = 0

    func photo(_ target: LiveTarget) -> Data? {
        target.photoTag.flatMap(photo(tag:))
    }

    func photo(tag: String) -> Data? {
        if let hit = photos[tag] { return hit }
        if let data = PhotoCache.read(tag) { photos[tag] = data; return data }
        return nil
    }

    private func fetchPhotos(_ targets: [LiveTarget]) {
        // The group photo, and each member's uploaded picture, by tag.
        var missing: [(tag: String, target: LiveTarget, face: Int?)] = []
        for target in targets where target.isGroup {
            if let tag = target.photoTag, photo(tag: tag) == nil { missing.append((tag, target, nil)) }
            for (index, face) in (target.members ?? []).enumerated() {
                if let tag = face.photoTag, photo(tag: tag) == nil { missing.append((tag, target, index)) }
            }
        }
        guard !missing.isEmpty else { return }
        Task {
            for item in missing.prefix(24) {
                if case .photo(let data) = await WristTransport.call(.photo(item.target.id, face: item.face)), data.count <= 12000 {
                    photos[item.tag] = data
                    PhotoCache.write(item.tag, data)
                    photoRevision += 1
                }
            }
        }
    }

    func refreshInbox() {
        guard !selecting, WCSession.isSupported(), WCSession.default.activationState == .activated else { return }
        let token = UUID()
        inboxTicket = token
        inboxBusy = true
        Task {
            let reply = await WristTransport.call(.inbox)
            guard inboxTicket == token else { return }
            inboxBusy = false
            switch reply {
            case .inbox(let snapshot):
                inbox = snapshot
                inboxProblem = nil
                if let open = inboxDetail { inboxDetail = snapshot.items.first { $0.id == open.id } }
            case .failure(let error):
                inbox = nil
                inboxDetail = nil
                inboxProblem = error
            default:
                inbox = nil
                inboxProblem = .service
            }
        }
    }

    /// Returns nil when the phone accepted the action.
    func actOnInbox(_ item: InboxItem, _ action: InboxAct) async -> LiveProblem? {
        let reply = await WristTransport.call(.inboxAct(handle: item.id, check: item.check, act: action))
        switch reply {
        case .inboxDone(let handle) where handle == item.id:
            if let snapshot = inbox {
                inbox = InboxSnapshot(items: snapshot.items.filter { $0.id != item.id },
                                      waiting: max(snapshot.waiting - 1, 0), snoozed: snapshot.snoozed)
            }
            return nil
        case .failure(let error):
            refreshInbox()
            return error
        default:
            refreshInbox()
            return .service
        }
    }

    struct Roster {
        var items: [LiveTarget] = []
        var more: UUID?
        var position = 0
    }

    func position(_ section: PickerSection) -> Binding<Int> {
        Binding(get: { self.rosters[section]?.position ?? 0 },
                set: { self.rosters[section, default: Roster()].position = $0 })
    }

    /// Called when the page settles on a section that is not fresh yet.
    func showPage() {
        // Groups may have gone away while the page was open.
        if !sections.contains(page) { page = LastPage.restore(in: sections); return }
        LastPage.save(page)
        if page == .inbox { refreshInbox(); return }
        guard live == nil, !selecting, !checking, fresh != page else { return }
        load()
    }
    private var ticket = UUID()
    private var selecting = false

    override init() {
        super.init()
        page = LastPage.restore(in: sections)
        guard WCSession.isSupported() else { checking = false; problem = .offline; return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState,
                             error: Error?) {
        let wire = session.receivedApplicationContext["companionSections"] as? String
        Task { @MainActor in
            if self.adopt(wire) { self.reset() }
            self.syncSelection()
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        let wire = applicationContext["companionSections"] as? String
        Task { @MainActor in
            self.adopt(wire)
            self.reset()
            self.syncSelection()
        }
    }

    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        if session.isReachable { Task { @MainActor in self.syncSelection() } }
    }

    private func reset() {
        ticket = UUID()
        live = nil
        rosters = [:]
        page = LastPage.restore(in: sections)
        inbox = nil
        inboxDetail = nil
        inboxProblem = nil
        fresh = nil
        selecting = false
        checking = false
    }

    func invalidate(_ binding: UUID) {
        guard live?.id == binding else { return }
        reset()
        syncSelection()
    }

    func syncSelection() {
        guard !selecting else { return }
        guard WCSession.isSupported(), WCSession.default.activationState == .activated else {
            checking = false; problem = .offline
            return
        }
        if live == nil { load(); return }
        let token = UUID()
        ticket = token
        Task {
            let result = await WristTransport.call(.status)
            guard ticket == token else { return }
            if case .target(let target) = result, target?.id == live?.id { return }
            reset()
            load()
        }
    }

    func load(more next: UUID? = nil) {
        guard !selecting else { return }
        // The Inbox page has its own refresh. The roster follows the bots page.
        // Without the Bots page there is no roster to load for the Inbox page.
        guard let section: PickerSection = page == .inbox ? (enabled.bots ? .bots : nil) : page else {
            refreshInbox()
            return
        }
        guard next == nil || fresh == section else { return }
        checking = true
        problem = nil
        let token = UUID()
        ticket = token
        Task {
            guard ticket == token else { return }
            let action: LiveQuery.Action = section == .groups ? .groups(more: next) : .directory(more: next)
            let reply = await WristTransport.call(action)
            guard ticket == token else { return }
            checking = false
            switch reply {
            case .menu(let choices, let continuation):
                guard choices.allSatisfy({ $0.isGroup == (section == .groups) }) else {
                    reset()
                    problem = .changed
                    return
                }
                var roster = rosters[section] ?? Roster()
                if next == nil { roster.items = [] }
                roster.items += choices
                roster.position = min(roster.position, max(roster.items.count - 1, 0))
                roster.more = continuation
                rosters[section] = roster
                fresh = section
                if section == .groups { fetchPhotos(roster.items) }
                if page == .inbox { refreshInbox() }
                // The page changed while this one was loading.
                else if page != section { load() }
            case .failure(let error):
                reset()
                problem = error
            default:
                reset()
                problem = .service
            }
        }
    }

    func choose(_ item: LiveTarget) {
        let roster = rosters[page] ?? Roster()
        guard !checking, live == nil, fresh == page, page != .inbox, roster.items.indices.contains(roster.position),
              roster.items[roster.position] == item else { return }
        let token = UUID()
        ticket = token
        checking = true
        selecting = true
        Task {
            let reply = await WristTransport.call(.choose(item.id))
            guard ticket == token else { return }
            checking = false
            selecting = false
            switch reply {
            case .target(let chosen?) where chosen.name == item.name && chosen.avatar == item.avatar
                    && chosen.isGroup == item.isGroup && (!chosen.writable || item.writable):
                live = chosen
            case .failure(let error):
                reset()
                problem = error
            default:
                reset()
                problem = .changed
            }
        }
    }

    func back() {
        live = nil
        // Revoke the old write handle and recheck the current roster on phone.
        load()
    }
}

private struct LiveDirectory: View {
    @StateObject private var link = PhoneLink()
    @Environment(\.scenePhase) private var scene
    @Environment(\.isLuminanceReduced) private var dimmed
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var active: Bool { scene == .active && !dimmed }

    var body: some View {
        Group {
            if let target = link.live {
                LiveChat(link: link, target: target, active: active,
                         open: Binding(get: { link.live != nil }, set: { if !$0 { link.back() } }))
                    .id(target.id)
            } else if let item = link.inboxDetail, link.page == .inbox {
                InboxDetail(item: item, act: { await link.actOnInbox(item, $0) },
                            close: { link.inboxDetail = nil; link.refreshInbox() })
                    .id(item.id)
            } else if link.sections.isEmpty {
                noPages
            } else if showingSetup {
                setup
            } else {
                picker
            }
        }
        .opacity(active ? 1 : 0).allowsHitTesting(active).privacySensitive()
        .foregroundStyle(Ink.text).buttonStyle(Press())
        .background(Ink.canvas.ignoresSafeArea())
        .onChange(of: scene) { _, value in
            if value == .active { link.syncSelection() }
        }
    }

    private var showingSetup: Bool {
        let bots = link.rosters[.bots] ?? .init()
        let empty = !link.enabled.bots || (bots.items.isEmpty && bots.more == nil)
        return empty && ((link.fresh == nil && link.checking) || link.sections == [.bots] || link.problem != nil)
    }

    private var picker: some View {
        PickerPages(sections: link.sections, selection: $link.page) { section in
            if section == .inbox {
                InboxList(snapshot: link.inbox, problem: link.inboxProblem, busy: link.inboxBusy,
                          open: { link.inboxDetail = $0 }, refresh: { link.refreshInbox() })
                    .allowsHitTesting(link.page == section)
            } else {
            let roster = link.rosters[section] ?? .init()
            BotPicker(items: roster.items, more: roster.more, position: link.position(section),
                      reduceMotion: reduceMotion, checking: link.checking && link.page == section,
                      choose: { link.choose($0) }, loadMore: { link.load(more: $0) },
                      photo: { link.photo($0) }, facePhoto: { link.photo(tag: $0) }, section: section)
                // Neighbouring pages are for looking at. Only the settled page takes taps.
                .allowsHitTesting(link.page == section)
            }
        }
        .onChange(of: link.page) { _, _ in link.showPage() }
        .ignoresSafeArea(.container)
    }

    private var instructions: String {
        switch link.problem {
        case .login: String(localized: "Sign in on your iPhone's \(WatchAppName.display) first.")
        case .stopped: String(localized: "On your iPhone's \(WatchAppName.display), tap your avatar → Apple Watch → turn on sync.")
        case nil: String(localized: "No Bot chats available.")
        default: link.problem?.text ?? String(localized: "Please refresh.")
        }
    }

    // The phone keeps at least one page on, so this only shows if an update is half way.
    private var noPages: some View {
        VStack(spacing: 5) {
            Image(systemName: "iphone").font(.system(size: 22))
            Text("Nothing to show. On your iPhone's \(WatchAppName.display), tap your avatar → Apple Watch → pick what to show.")
                .multilineTextAlignment(.center)
                .font(.system(size: 14)).minimumScaleFactor(0.82).foregroundStyle(Ink.secondary)
        }.frame(maxWidth: .infinity, maxHeight: .infinity).padding(.horizontal, 7)
        .accessibilityIdentifier("no-pages")
    }

    private var setup: some View {
        VStack(spacing: 4) {
            Text(verbatim: WatchAppName.display).font(.system(size: 13, weight: .medium))
                .padding(.leading, 8).frame(maxWidth: .infinity, minHeight: 35, alignment: .leading)
            if link.checking {
                WristProgress().frame(maxWidth: .infinity, maxHeight: .infinity).accessibilityLabel(Text(verbatim: String(localized: "Loading \(link.page.title)")))
            } else {
                VStack(spacing: 5) {
                    Image(systemName: "iphone").font(.system(size: 22))
                    Text(instructions).multilineTextAlignment(.center)
                        .font(.system(size: 14)).minimumScaleFactor(0.82).foregroundStyle(Ink.secondary)
                }.frame(maxWidth: .infinity, maxHeight: .infinity)
                Button { link.syncSelection() } label: {
                    Label("Refresh", systemImage: "arrow.clockwise").labelStyle(.titleAndIcon)
                        .font(.system(size: 14, weight: .medium))
                        .frame(maxWidth: .infinity, minHeight: 35)
                        .background(Ink.sunken, in: Capsule()).contentShape(Rectangle())
                }
            }
        }.padding(.horizontal, 7).ignoresSafeArea(.container, edges: .top)
    }
}
