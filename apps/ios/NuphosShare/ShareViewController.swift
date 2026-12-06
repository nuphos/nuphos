import UIKit
import SwiftUI
import Observation
import Darwin
import UniformTypeIdentifiers
import Intents

/// Sends what was shared to one of the viewer's Bots, in its 1:1 chat (#5732).
/// It posts as the app does, through the chat's ChannelSession.
final class ShareViewController: UIViewController {
    private let model = ShareModel()
    private let operationDirectory = FileManager.default.temporaryDirectory.appendingPathComponent("NuphosShareOperation-" + UUID().uuidString, isDirectory: true)
    private var files: [(String, String, URL)] = []
    private var temporary: [URL] = []
    private var task: Task<Void, Never>?
    private var finished = false
    private var operationLock: Int32 = -1

    override func viewDidLoad() {
        super.viewDidLoad()
        do {
            try FileManager.default.createDirectory(at: operationDirectory, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
            operationLock = open(operationDirectory.appendingPathComponent("operation.lock").path, O_CREAT | O_RDWR, 0o600)
            guard operationLock >= 0, flock(operationLock, LOCK_EX | LOCK_NB) == 0 else { throw SharePayloadLimits.Failure.invalidFile }
            for item in (try? FileManager.default.contentsOfDirectory(at: FileManager.default.temporaryDirectory, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [] {
                guard item != operationDirectory, item.lastPathComponent.hasPrefix("NuphosShareOperation-"),
                      let modified = try? item.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
                      Date().timeIntervalSince(modified) > 600 else { continue }
                let staleLock = open(item.appendingPathComponent("operation.lock").path, O_RDWR)
                guard staleLock >= 0 else { continue }
                defer { close(staleLock) }
                guard flock(staleLock, LOCK_EX | LOCK_NB) == 0 else { continue }
                try? FileManager.default.removeItem(at: item)
            }
        } catch { model.error = error.localizedDescription }

        model.discardFiles = { [weak self] in self?.cleanup() }
        model.suggested = (extensionContext?.intent as? INSendMessageIntent)?.conversationIdentifier
        model.done = { [weak self] in self?.complete() }
        let host = UIHostingController(rootView: ShareSheet(model: model, cancel: { [weak self] in self?.cancelShare() }))
        addChild(host); view.addSubview(host.view); host.view.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor), host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor), host.view.topAnchor.constraint(equalTo: view.topAnchor), host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor)])
        host.didMove(toParent: self)
        if model.error == nil { task = Task { await loadItems(); if model.loaded { await model.restore() } } }
    }
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if presentingViewController == nil && view.window == nil && !finished { cancelShare() }
    }
    private func loadItems() async {
        let loadingEpoch = model.epoch
        do {
            let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
            var text: [String] = []; var links: [URL] = []; var count = 0
            for item in items {
                if let value = item.attributedContentText?.string, !value.isEmpty { text.append(value) }
                for provider in item.attachments ?? [] {
                    try Task.checkCancellation(); count += 1
                    guard count <= SharePayloadLimits.maxFiles else { throw SharePayloadLimits.Failure.capacity }
                    if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                        guard let url = try await value(provider, type: UTType.fileURL.identifier) as? URL, url.isFileURL else { throw SharePayloadLimits.Failure.invalidFile }
                        try retain(url, name: provider.suggestedName ?? url.lastPathComponent, type: UTType(filenameExtension: url.pathExtension)?.identifier ?? UTType.data.identifier)
                    } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                        guard let url = try await value(provider, type: UTType.url.identifier) as? URL, ["http", "https"].contains(url.scheme?.lowercased() ?? "") else { throw SharePayloadLimits.Failure.invalidFile }
                        text.append(url.absoluteString); links.append(url)
                    } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                        guard let string = try await value(provider, type: UTType.plainText.identifier) as? String else { throw SharePayloadLimits.Failure.invalidFile }; text.append(string)
                    } else if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                        let url = try await imageRepresentation(provider); files.append((provider.suggestedName ?? "Shared image.png", UTType.png.identifier, url))
                    } else if let type = provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .data) == true }) {
                        let url = try await representation(provider, type: type); files.append((provider.suggestedName ?? "Shared file", type, url))
                    } else { throw SharePayloadLimits.Failure.invalidFile }
                }
            }
            try Task.checkCancellation()
            guard model.epoch == loadingEpoch else { cleanup(); return }
            guard !finished, !text.isEmpty || !files.isEmpty else { throw SharePayloadLimits.Failure.invalidFile }
            let message = text.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }.joined(separator: "\n\n")
            guard message.utf8.count <= SharePayloadLimits.maxTextBytes else { throw SharePayloadLimits.Failure.capacity }
            let attachments = try files.map { name, type, url -> ComposerAttachment in
                if UTType(type)?.conforms(to: .image) == true {
                    guard let jpeg = ImageAttachment.jpeg(from: try Data(contentsOf: url)) else { throw SharePayloadLimits.Failure.invalidFile }
                    return ComposerAttachment(name: name, kind: .image(jpeg))
                }
                return ComposerAttachment(name: name, kind: .file(url))
            }
            model.text = message
            model.link = links.first
            model.attachments = attachments
            model.loaded = true
        } catch { model.error = error.localizedDescription; cleanup() }
    }
    private func value(_ provider: NSItemProvider, type: String) async throws -> NSSecureCoding {
        try await withCheckedThrowingContinuation { continuation in
            provider.loadItem(forTypeIdentifier: type, options: nil) { value, error in
                if let error { continuation.resume(throwing: error) }
                else if let value { continuation.resume(returning: value) }
                else { continuation.resume(throwing: SharePayloadLimits.Failure.invalidFile) }
            }
        }
    }
    private func imageRepresentation(_ provider: NSItemProvider) async throws -> URL {
        let object = try await value(provider, type: UTType.image.identifier)
        let image: UIImage?
        if let value = object as? UIImage { image = value }
        else if let data = object as? Data { image = UIImage(data: data) }
        else if let url = object as? URL { image = UIImage(contentsOfFile: url.path) }
        else { image = nil }
        guard let image, let cgImage = image.cgImage,
              cgImage.width <= 16_000_000 / max(1, cgImage.height),
              let data = image.pngData() else { throw SharePayloadLimits.Failure.invalidFile }
        guard data.count <= SharePayloadLimits.maxFileBytes else { throw SharePayloadLimits.Failure.capacity }
        let target = self.operationDirectory.appendingPathComponent(UUID().uuidString)
        try data.write(to: target, options: [.atomic, .completeFileProtection])
        if finished { try? FileManager.default.removeItem(at: target); throw CancellationError() }
        temporary.append(target)
        return target
    }
    private func representation(_ provider: NSItemProvider, type: String) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            provider.loadFileRepresentation(forTypeIdentifier: type) { url, error in
                do {
                    if let error { throw error }; guard let url else { throw SharePayloadLimits.Failure.invalidFile }
                    let bytes = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? Int.max
                    guard bytes <= SharePayloadLimits.maxFileBytes else { throw SharePayloadLimits.Failure.capacity }
                    let target = self.operationDirectory.appendingPathComponent(UUID().uuidString)
                    try FileManager.default.copyItem(at: url, to: target)
                    try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: target.path)
                    DispatchQueue.main.async {
                        guard !self.finished else {
                            try? FileManager.default.removeItem(at: target)
                            continuation.resume(throwing: CancellationError())
                            return
                        }
                        self.temporary.append(target)
                        continuation.resume(returning: target)
                    }
                } catch { continuation.resume(throwing: error) }
            }
        }
    }
    private func retain(_ source: URL, name: String, type: String) throws {
        let scoped = source.startAccessingSecurityScopedResource(); defer { if scoped { source.stopAccessingSecurityScopedResource() } }
        let bytes = try source.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? Int.max
        guard bytes <= SharePayloadLimits.maxFileBytes else { throw SharePayloadLimits.Failure.capacity }
        let target = self.operationDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension(source.pathExtension)
        try FileManager.default.copyItem(at: source, to: target); try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: target.path); temporary.append(target); files.append((name, type, target))
    }
    private func cancelShare() {
        guard !finished else { return }
        finished = true; model.epoch = UUID(); model.cancelled = true; model.sending?.cancel(); task?.cancel(); cleanup()
        extensionContext?.cancelRequest(withError: NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError))
    }
    private func complete() {
        guard !finished else { return }
        finished = true; task?.cancel(); cleanup()
        extensionContext?.completeRequest(returningItems: nil)
    }
    private func cleanup() {
        try? FileManager.default.removeItem(at: operationDirectory)
        if operationLock >= 0 { close(operationLock); operationLock = -1 }
        for url in temporary + files.map({ $0.2 }) { try? FileManager.default.removeItem(at: url) }
        temporary = []; files = []
    }
    deinit { task?.cancel(); if operationLock >= 0 { close(operationLock) }; try? FileManager.default.removeItem(at: operationDirectory); for url in temporary + files.map({ $0.2 }) { try? FileManager.default.removeItem(at: url) } }
}

@MainActor
@Observable
private final class ShareModel {
    /// What was shared, as the post carries it: text and links.
    var text = ""
    var link: URL?
    var attachments: [ComposerAttachment] = []
    var note = ""
    var loaded = false
    var epoch = UUID()
    var error: String?
    let auth = AuthSession()
    var store: AgentStore?
    var lease: SharedShareSession.Record?
    var cancelled = false
    var discardFiles: (() -> Void)?
    var done: (() -> Void)?
    var identityInvalidated = false
    /// The conversation a share sheet suggestion was for.
    var suggested: String?
    /// Where this share goes: the suggestion's Bot, or the one last posted to.
    var bot: AgentConversation?
    var picking = false
    var sending: Task<Void, Never>?
    var sent = false
    var failed = false
    var ready: Bool { loaded && store != nil && error == nil }
    /// Not while the Bot list is open: the chosen Bot's name is off screen.
    var canSend: Bool { bot != nil && !picking && sending == nil && !sent }

    /// The viewer's Bots, the ones whose chats were active last first.
    var bots: [AgentConversation] {
        guard let store else { return [] }
        let all = store.bots.filter(\.isBot)
        var order: [String] = []
        for id in store.channels.compactMap(\.botId) where !order.contains(id) { order.append(id) }
        return all.sorted { (order.firstIndex(of: $0.sessionId) ?? .max) < (order.firstIndex(of: $1.sessionId) ?? .max) }
    }

    func restore() async {
        do {
            guard let lease = try SharedShareSession.read() else { throw SharedShareSession.Failure.signedOut }
            if let captured = self.lease, !SharedShareSession.matches(lease, lease: captured) {
                forget()
                throw SharedShareSession.Failure.changed
            }
            self.lease = lease
            try await auth.restoreForSharing(lease)
            let store = AgentStore(token: lease.token, loadsHistory: false)
            if let user = auth.user { store.me = ChatMessage.Sender(name: user.name, avatarURL: user.avatarURL); store.userId = user.id }
            try await store.prepareForSharing(lease)
            await store.loadChannels()
            self.store = store
            error = nil
            let destination = BotShareSuggestions.destination(
                for: suggested, current: bot?.sessionId, bots: bots, chats: store.channels)
            bot = bots.first { $0.sessionId == destination }
            picking = bot == nil
        } catch { self.error = error.localizedDescription }
    }

    func send() {
        guard let store, let bot, canSend else { return }
        failed = false
        let body = [note.trimmingCharacters(in: .whitespacesAndNewlines), text].filter { !$0.isEmpty }.joined(separator: "\n\n")
        let submission = ComposerSubmission(text: body, attachments: attachments)
        sending = Task {
            defer { sending = nil }
            do {
                // Making the chat is a post too: only in this share's sign-in.
                try validateIdentity()
                guard let channel = try await store.botChannel(botId: bot.sessionId) else { throw URLError(.resourceUnavailable) }
                try await channel.post(submission) { try self.validateIdentity() }
                sent = true
                try await Task.sleep(for: .milliseconds(600))
                done?()
            } catch is CancellationError {
            } catch { failed = true }
        }
    }

    /// Another sign-in: drop everything this share held, so none of it can reach that account.
    private func forget() {
        identityInvalidated = true
        text = ""; note = ""; link = nil; attachments = []; discardFiles?()
    }

    func validateIdentity() throws {
        guard !cancelled else { throw CancellationError() }
        guard let lease, let store, store.selectedTeam?.id == lease.context?.teamID else { throw SharedShareSession.Failure.changed }
        try SharedShareSession.validate(lease)
    }

    func monitorIdentity() async {
        while !Task.isCancelled {
            if let lease {
                do { try SharedShareSession.validate(lease) }
                catch {
                    sending?.cancel()
                    if (error as? SharedShareSession.Failure).map({ if case .changed = $0 { return true }; return false }) == true {
                        forget()
                    }
                    self.error = error.localizedDescription
                    return
                }
            }
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
        }
    }
}

/// The share sheet: a Bot, what is shared, a note, and Send.
private struct ShareSheet: View {
    @Bindable var model: ShareModel
    var cancel: () -> Void
    @State private var search = ""
    @FocusState private var focus: Field?
    private enum Field { case note, search }

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                Text("Nuphos").font(.headline).foregroundStyle(Theme.heading)
                HStack {
                    Spacer()
                    Button(action: cancel) {
                        Image(systemName: "xmark").font(.system(size: 17, weight: .medium)).foregroundStyle(Theme.heading)
                            .frame(width: 44, height: 44)
                            .background(Theme.surface.opacity(0.94), in: Circle())
                            .overlay(Circle().strokeBorder(Theme.outline, lineWidth: 0.5))
                            .shadow(color: .black.opacity(0.08), radius: 3, y: 1)
                    }
                    .accessibilityLabel("Cancel")
                }
            }
            .frame(height: 56).padding(.horizontal, 16).padding(.top, 12)
            .opacity(model.sent ? 0 : 1).allowsHitTesting(!model.sent)
            if let store = model.store, model.ready {
                content.environment(store)
            } else if let error = model.error {
                ContentUnavailableView {
                    Label("Sharing unavailable", systemImage: "person.crop.circle.badge.exclamationmark")
                } description: { Text(error) } actions: {
                    if model.loaded && !model.identityInvalidated { Button("Try again") { Task { await model.restore() } } }
                }
                Spacer()
            } else {
                Spacer(); ProgressView(); Spacer()
            }
        }
        .tint(Theme.heading)
        .background(Theme.canvas)
        .animation(.easeOut(duration: 0.15), value: model.sent)
        .task { await model.monitorIdentity() }
        .onChange(of: model.picking) { focus = $1 ? .search : .note }
        .onChange(of: model.failed) { if $1 { focus = .note } }
    }

    @ViewBuilder private var content: some View {
        if model.sent, let bot = model.bot {
            Spacer()
            VStack(spacing: 10) {
                Image(systemName: "checkmark").font(.system(size: 26, weight: .bold)).foregroundStyle(Theme.success)
                Text("Sent to \(bot.displayTitle)").font(.headline).foregroundStyle(Theme.heading)
            }
            .padding(.top, 28)
            .frame(maxWidth: .infinity, minHeight: 156, alignment: .top)
            .background(Theme.raised, in: UnevenRoundedRectangle(topLeadingRadius: 32, topTrailingRadius: 32))
            .ignoresSafeArea(edges: .bottom)
        } else {
            toField.padding(.horizontal, 16)
            if model.picking { botList.padding(.horizontal, 16).padding(.top, 6) }
            Spacer(minLength: 0)
            Group {
                if model.sending != nil {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Sending…").font(.footnote.weight(.medium)).foregroundStyle(Theme.muted)
                        SendingTrack()
                    }
                } else if model.failed {
                    Label("Couldn't send. Try again.", systemImage: "exclamationmark.circle")
                        .font(.footnote.weight(.medium)).foregroundStyle(Theme.attention)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 20).padding(.bottom, 12)
            card.padding(.horizontal, 16).padding(.bottom, 12)
        }
    }

    private var toField: some View {
        let shape = RoundedRectangle(cornerRadius: 22)
        return HStack(spacing: 6) {
            Text("To:").foregroundStyle(Theme.muted)
            if let bot = model.bot, !model.picking {
                Button { model.picking = true } label: {
                    HStack(spacing: 6) {
                        AgentAvatar(agentId: bot.sessionId, runtime: bot.agentRuntime, size: 20, showBadge: false)
                        Text(bot.displayTitle).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.heading).lineLimit(1)
                        Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).foregroundStyle(Theme.muted)
                    }
                    .padding(.leading, 4).padding(.trailing, 9).frame(height: 28)
                    .background(Theme.sunken, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(model.sending != nil)
                .accessibilityLabel("To \(bot.displayTitle). Change Bot")
            } else {
                TextField("Search Bots", text: $search).focused($focus, equals: .search)
            }
            Spacer(minLength: 0)
        }
        .padding(.leading, 16).padding(.trailing, 14).padding(.vertical, 7)
        .frame(minHeight: 44)
        .background(Theme.raised, in: shape)
        .overlay(shape.strokeBorder(Theme.outline, lineWidth: 0.5))
    }

    private var botList: some View {
        let query = search.trimmingCharacters(in: .whitespaces)
        let bots = model.bots.filter { query.isEmpty || $0.displayTitle.localizedCaseInsensitiveContains(query) }
        let rows = VStack(spacing: 0) {
            ForEach(bots) { bot in
                Button {
                    model.bot = bot; model.picking = false; search = ""
                } label: {
                    HStack(spacing: 12) {
                        AgentAvatar(agentId: bot.sessionId, runtime: bot.agentRuntime, size: 32)
                        Text(bot.displayTitle).font(.callout.weight(.medium)).foregroundStyle(Theme.heading)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 12).frame(height: 40)
                    .background(bot.sessionId == model.bot?.sessionId ? Theme.sunken : .clear, in: RoundedRectangle(cornerRadius: 14))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        let shape = RoundedRectangle(cornerRadius: 22)
        return VStack(alignment: .leading, spacing: 0) {
            Text(bots.isEmpty ? "No Bots" : "Bots").textCase(bots.isEmpty ? nil : .uppercase).font(.caption.weight(.semibold)).tracking(0.24).foregroundStyle(Theme.muted)
                .padding(.horizontal, 12).padding(.top, 4).padding(.bottom, 2)
            ViewThatFits(in: .vertical) { rows; ScrollView { rows } }
        }
        .padding(4)
        .background(Theme.raised, in: shape)
        .overlay(shape.strokeBorder(Theme.outline, lineWidth: 0.5))
    }

    /// What is shared, the note and Send, in one card above the keyboard.
    private var card: some View {
        let shape = RoundedRectangle(cornerRadius: 24)
        let canSend = model.canSend
        return VStack(spacing: 6) {
            HStack(spacing: 12) {
                thumbnail
                    .frame(width: 44, height: 44)
                    .background(Theme.raised)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                VStack(alignment: .leading, spacing: 0) {
                    if let link = model.link {
                        Text(link.host() ?? link.absoluteString).font(.callout.weight(.semibold)).foregroundStyle(Theme.heading).lineLimit(1)
                        Text(link.absoluteString.replacingOccurrences(of: "^https?://", with: "", options: .regularExpression))
                            .font(.system(size: 14)).foregroundStyle(Theme.muted).lineLimit(1)
                    } else if let first = model.attachments.first {
                        Text(first.name).font(.callout.weight(.semibold)).foregroundStyle(Theme.heading).lineLimit(2)
                        if model.attachments.count > 1 {
                            Text("+\(model.attachments.count - 1) more").font(.system(size: 14)).foregroundStyle(Theme.muted)
                        }
                    } else {
                        Text(model.text).font(.callout).foregroundStyle(Theme.heading).lineLimit(4)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(8)
            .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 16))
            HStack(spacing: 8) {
                TextField("Add a note", text: $model.note, axis: .vertical)
                    .lineLimit(1...5)
                    .focused($focus, equals: .note)
                    .disabled(model.sending != nil)
                Button { focus = nil; model.send() } label: {
                    Image(systemName: "arrow.up").font(.system(size: 15, weight: .bold))
                        .foregroundStyle(canSend ? Theme.surface : Theme.muted)
                        .frame(width: 32, height: 32)
                        .background(canSend ? Theme.heading : Theme.sunken, in: Circle())
                }
                .disabled(!canSend)
                .accessibilityLabel("Send")
            }
            .padding(.leading, 10).padding([.top, .bottom, .trailing], 2)
        }
        .padding(8)
        .background(Theme.raised, in: shape)
        .overlay(shape.strokeBorder(Theme.outline, lineWidth: 0.5))
        .shadow(color: .black.opacity(0.06), radius: 5, y: 2)
        .opacity(model.sending != nil ? 0.55 : 1)
        .onAppear { if !model.picking { focus = .note } }
    }

    @ViewBuilder private var thumbnail: some View {
        if model.link == nil, case .image(let data)? = model.attachments.first?.kind, let image = UIImage(data: data) {
            Image(uiImage: image).resizable().scaledToFill()
        } else {
            Image(systemName: model.link != nil ? "link" : model.attachments.isEmpty ? "text.quote" : "doc")
                .font(.system(size: 18)).foregroundStyle(Theme.muted)
        }
    }
}

/// A thin track that fills while the post is on its way; the post reports no progress of its own.
private struct SendingTrack: View {
    @State private var filled = false
    var body: some View {
        Capsule().fill(Theme.heading.opacity(0.1)).frame(height: 3)
            .overlay(alignment: .leading) {
                GeometryReader { geometry in
                    Capsule().fill(Theme.heading).frame(width: geometry.size.width * (filled ? 0.9 : 0.1))
                }
            }
            .onAppear { withAnimation(.easeOut(duration: 3)) { filled = true } }
    }
}
