import UIKit
import SwiftUI
import Observation
import Darwin
import UniformTypeIdentifiers
import Intents
import LinkPresentation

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
    var linkTitle: String?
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
    var sendError: String?
    var ready: Bool { loaded && store != nil && error == nil }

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
            let suggestedBot = BotShareSuggestions.botId(for: suggested, bots: store.bots, chats: store.channels)
            bot = bots.first { $0.sessionId == suggestedBot } ?? bot ?? bots.first
            picking = bot == nil
            if let link, linkTitle == nil { linkTitle = await Self.title(of: link) }
        } catch { self.error = error.localizedDescription }
    }

    /// The page's own title, when it answers quickly; the card shows the host until then.
    private static func title(of url: URL) async -> String? {
        let provider = LPMetadataProvider()
        provider.timeout = 5
        return try? await provider.startFetchingMetadata(for: url).title
    }

    func send() {
        guard let store, let bot, sending == nil, !sent else { return }
        sendError = nil
        let body = [note.trimmingCharacters(in: .whitespacesAndNewlines), text].filter { !$0.isEmpty }.joined(separator: "\n\n")
        let submission = ComposerSubmission(text: body, attachments: attachments)
        sending = Task {
            defer { sending = nil }
            do {
                // Making the chat is a post too: only in this share's sign-in.
                try validateIdentity()
                guard let channel = try await store.botChannel(botId: bot.sessionId) else { throw SharedShareSession.Failure.noChat }
                try await channel.post(submission) { try self.validateIdentity() }
                sent = true
                try await Task.sleep(for: .milliseconds(700))
                done?()
            } catch is CancellationError {
            } catch { sendError = error.localizedDescription }
        }
    }

    /// Another sign-in: drop everything this share held, so none of it can reach that account.
    private func forget() {
        identityInvalidated = true
        text = ""; note = ""; link = nil; linkTitle = nil; attachments = []; discardFiles?()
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

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                Text("Nuphos").font(.headline)
                HStack {
                    Button(action: cancel) {
                        Image(systemName: "xmark").font(.system(size: 14, weight: .semibold))
                            .frame(width: 32, height: 32).background(Color(.tertiarySystemFill), in: Circle())
                    }
                    .accessibilityLabel("Cancel")
                    Spacer()
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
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
        .background(Color(.systemBackground))
        .task { await model.monitorIdentity() }
    }

    @ViewBuilder private var content: some View {
        HStack(spacing: 8) {
            Text("To").foregroundStyle(.secondary)
            if let bot = model.bot, !model.picking {
                Button { model.picking = true } label: {
                    HStack(spacing: 6) {
                        AgentAvatar(agentId: bot.sessionId, runtime: bot.agentRuntime, size: 22, showBadge: false)
                        Text(bot.displayTitle).lineLimit(1)
                        Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).foregroundStyle(.secondary)
                    }
                    .padding(.leading, 4).padding(.trailing, 10).padding(.vertical, 4)
                    .background(Color(.secondarySystemFill), in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(model.sending != nil || model.sent)
                .accessibilityLabel("To \(bot.displayTitle). Change Bot")
            } else {
                TextField("Search Bots", text: $search).textFieldStyle(.plain)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 20).padding(.vertical, 10)
        Divider().padding(.leading, 20)
        if model.picking {
            botList
        } else {
            ScrollView { card.padding(20) }
            footer
        }
    }

    private var botList: some View {
        let query = search.trimmingCharacters(in: .whitespaces)
        let bots = model.bots.filter { query.isEmpty || $0.displayTitle.localizedCaseInsensitiveContains(query) }
        return List(bots) { bot in
            Button {
                model.bot = bot; model.picking = false; search = ""
            } label: {
                HStack(spacing: 12) {
                    AgentAvatar(agentId: bot.sessionId, runtime: bot.agentRuntime, size: 32)
                    Text(bot.displayTitle).foregroundStyle(.primary)
                }
            }
        }
        .listStyle(.plain)
        .overlay { if bots.isEmpty { ContentUnavailableView("No Bots", systemImage: "person.2") } }
    }

    /// The link, the image or file, or the text: one card, the post's preview.
    private var card: some View {
        HStack(spacing: 12) {
            thumbnail
                .frame(width: 56, height: 56)
                .background(Color(.tertiarySystemFill))
                .clipShape(RoundedRectangle(cornerRadius: 10))
            VStack(alignment: .leading, spacing: 3) {
                if let link = model.link {
                    Text(model.linkTitle ?? link.host() ?? link.absoluteString).font(.subheadline.weight(.semibold)).lineLimit(2)
                    Text(link.absoluteString).font(.footnote).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                } else if let first = model.attachments.first {
                    Text(first.name).font(.subheadline.weight(.semibold)).lineLimit(2)
                    if model.attachments.count > 1 {
                        Text("+\(model.attachments.count - 1) more").font(.footnote).foregroundStyle(.secondary)
                    }
                } else {
                    Text(model.text).font(.subheadline).lineLimit(4)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 14).strokeBorder(Color(.separator)))
        .opacity(model.sending != nil ? 0.5 : 1)
    }

    @ViewBuilder private var thumbnail: some View {
        if model.link == nil, case .image(let data)? = model.attachments.first?.kind, let image = UIImage(data: data) {
            Image(uiImage: image).resizable().scaledToFill()
        } else {
            Image(systemName: model.link != nil ? "link" : model.attachments.isEmpty ? "text.quote" : "doc")
                .font(.system(size: 20)).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder private var footer: some View {
        if model.sent, let bot = model.bot {
            Label("Sent to \(bot.displayTitle)", systemImage: "checkmark.circle.fill")
                .foregroundStyle(.green).font(.subheadline.weight(.semibold))
                .padding(.vertical, 20)
        } else {
            VStack(alignment: .leading, spacing: 8) {
                if model.sending != nil {
                    Label { Text("Sending…") } icon: { ProgressView().controlSize(.small) }
                        .font(.footnote).foregroundStyle(.secondary)
                } else if let error = model.sendError {
                    Text("Couldn't send. Try again.").font(.footnote.weight(.semibold)).foregroundStyle(.red)
                    Text(error).font(.caption).foregroundStyle(.secondary)
                }
                HStack(alignment: .bottom, spacing: 10) {
                    TextField("Add a note", text: $model.note, axis: .vertical)
                        .lineLimit(1...5)
                        .padding(.horizontal, 14).padding(.vertical, 10)
                        .background(Color(.secondarySystemFill), in: RoundedRectangle(cornerRadius: 20))
                        .disabled(model.sending != nil)
                    Button(action: model.send) {
                        Image(systemName: "arrow.up").font(.system(size: 16, weight: .bold))
                            .foregroundStyle(Color(.systemBackground))
                            .frame(width: 36, height: 36)
                            .background(Color.primary.opacity(model.bot == nil || model.sending != nil ? 0.3 : 1), in: Circle())
                    }
                    .disabled(model.bot == nil || model.sending != nil)
                    .accessibilityLabel("Send")
                }
            }
            .padding(.horizontal, 16).padding(.bottom, 12)
        }
    }
}
