import AVFoundation
import QuickLook
import SwiftUI

/// The files in one transfer group: what the agent sent, or what the user
/// uploaded. Images and videos are one grid of fixed squares, so nothing
/// grows once it loads; a video shows its first frame under a play glyph.
/// A lone image shows whole, fitted within a 260pt square, so a portrait
/// screenshot is not cropped and a wide one is not boxed in empty space.
/// An image draws from the local copy its tap opens, so the tap reads nothing
/// again. Images and videos open in the pager, which swipes through all of
/// them in grid order. Other files (chips) open in Quick Look from a freshly signed
/// link, with Save and Share.
struct TransferCard: View {
    /// One message's groups, drawn as one grid so its images sit in one row.
    let groupIds: [String]
    let fromUser: Bool
    /// A group's files with fresh links: a conversation's or a chat's.
    let resolve: (String) async throws -> TransferDownloadGroup
    /// Kept as tiles that say why once the files cannot be read: the
    /// transfer expired, or the read failed and can be tried again.
    var names: [String] = []
    /// The message's `[Image #N]` references to these files.
    var references: AttachmentReferences?
    /// Uploaded files' sizes by name; a file with one is drawn as a wide tile.
    var sizes: [String: Int] = [:]
    /// Names of the files the message already shows itself.
    private var shownInline: [String] = []

    init(groupId: String, fromUser: Bool, session: ChatSession, names: [String] = [], shownInline: [String] = []) {
        self.init(groupIds: [groupId], fromUser: fromUser, names: names) { try await session.transferGroup($0) }
        self.shownInline = shownInline
    }

    /// The files of `groups` a card draws: the ready ones, but for those the message shows itself.
    static func files(of groups: [TransferDownloadGroup], besides shownInline: [String]) -> [TransferDownloadGroup.File] {
        var shown = PhotoNames(shownInline)
        return groups.flatMap(\.readyFiles).filter { shown.take($0.fileName) == nil }
    }

    /// `files`, when already read, are drawn from the first frame, so the card
    /// never grows under the reader; nil reads them when it appears. Files
    /// the caller reads later, after a failed first read, still show.
    init(groupIds: [String], fromUser: Bool, names: [String] = [], files: [TransferDownloadGroup.File]? = nil,
         resolve: @escaping (String) async throws -> TransferDownloadGroup) {
        self.groupIds = groupIds
        self.fromUser = fromUser
        self.names = names
        self.resolve = resolve
        given = files
    }

    private let given: [TransferDownloadGroup.File]?
    @State private var fetched: [TransferDownloadGroup.File] = []
    @State private var fetchFailure: Failure?
    /// Counts the reads the reader asked for.
    @State private var attempt = 0
    @State private var reading = false
    private var files: [TransferDownloadGroup.File] { given ?? fetched }
    /// Why files are missing: gone for good, or a failure a retry may fix.
    private enum Failure { case gone, unavailable }
    private var failure: Failure? {
        guard let given else { return fetchFailure }
        return given.isEmpty ? .gone : nil
    }
    /// The names of the files that could not be read.
    private var missing: [String] {
        var shown = PhotoNames(files.map(\.fileName))
        return names.filter { shown.take($0) == nil }
    }

    @State private var opening: String?
    @State private var document: TransferDownloadGroup.File?
    @State private var preview: URL?
    /// What the preview can swipe through: the message's media, or the one file.
    @State private var previewItems: [URL] = []
    /// The image or video the full-screen pager opens on.
    @State private var pagerStart: URL?
    @State private var failed = false
    /// Videos whose copy is on its way, so swiping back fetches none twice.
    @State private var copying: Set<String> = []

    var body: some View {
        VStack(alignment: fromUser ? .trailing : .leading, spacing: 8) {
            if !fromUser, thumbnails.count == 1, let lone = thumbnails.first, lone.isImage {
                openButton(lone, lone: true)
            } else if !thumbnails.isEmpty {
                let columns = Array(repeating: GridItem(.fixed(84), spacing: 6), count: min(thumbnails.count, 3))
                LazyVGrid(columns: columns, spacing: 6) {
                    ForEach(thumbnails) { file in openButton(file) }
                }
                .fixedSize()
            }
            ForEach(others) { file in openButton(file) }
            if let failure {
                ForEach(missing, id: \.self) { name in missingTile(name, failure) }
                if names.isEmpty, files.isEmpty {
                    HintRow(text: Self.reason(failure), onRetry: failure == .gone || reading ? nil : { attempt += 1 })
                }
            }
            if failed {
                HintRow(text: "Couldn't open the file. Try again.", isError: true)
            }
        }
        .task(id: attempt) {
            guard given == nil else { return }
            reading = true
            defer { reading = false }
            let (groups, errors) = await read()
            // Scrolled away mid-read: the card reads again when it is back.
            guard !Task.isCancelled else { return }
            // A read that fails later keeps the files it already shows.
            if errors.isEmpty || !groups.isEmpty { fetched = Self.files(of: groups, besides: shownInline) }
            fetchFailure = errors.isEmpty ? nil : errors.allSatisfy(TransferDownloadGroup.isGone) ? .gone : .unavailable
        }
        .task(id: files.map(\.id)) { await loadThumbnails() }
        // Also on the files arriving: a chip can be tapped before they load.
        .onChange(of: references?.opening.wrappedValue) { openReferenced() }
        .onChange(of: files.map(\.id), initial: true) { openReferenced() }
        .sheet(item: $document) { file in
            MarkdownAttachmentSheet(file: file) {
                let (groups, errors) = await read()
                let fresh = groups.flatMap(\.readyFiles)
                guard let current = fresh.first(where: { $0.id == file.id }),
                      current.fileName == file.fileName, MarkdownAttachment.accepts(current),
                      let link = current.downloadUrl.flatMap(URL.init(string:)),
                      MarkdownAttachment.downloadAllowed(link) else {
                    // The file is gone only when every group that failed is.
                    throw errors.first { !TransferDownloadGroup.isGone($0) } ?? errors.first ?? URLError(.noPermissionsToReadFile)
                }
                let copies = try await TransferFiles.localCopies(of: [file], tapped: file) { fresh }
                guard let url = copies[file.id] else { throw URLError(.fileDoesNotExist) }
                return url
            }
        }
        .quickLookPreview($preview, in: previewItems)
        #if os(iOS)
        .fullScreenCover(isPresented: Binding(get: { pagerStart != nil }, set: { if !$0 { pagerStart = nil } })) {
            if let pagerStart {
                MediaPager(urls: previewItems, current: pagerStart) { url in
                    // A video plays from a freshly signed link while its copy
                    // comes behind it, for Share and the next open.
                    guard !FileManager.default.fileExists(atPath: url.path),
                          let video = media.first(where: { TransferFiles.path($0) == url }) else { return url }
                    let fresh = try await fetch().flatMap(\.files)
                    guard let link = fresh.first(where: { $0.id == video.id })?.downloadUrl.flatMap(URL.init(string:)) else {
                        throw URLError(.fileDoesNotExist)
                    }
                    if copying.insert(video.id).inserted {
                        Task {
                            _ = try? await TransferFiles.localCopies(of: [video], tapped: video) { fresh }
                            copying.remove(video.id)
                        }
                    }
                    return link
                }
            }
        }
        #endif
    }

    private var numbered: [String: AttachmentRefs.Ref] {
        guard let references else { return [:] }
        return references.refs.refs(for: files.map { ($0.id, $0.fileName) }, groups: references.groups)
    }

    /// The number a tile shows: only one the text refers to.
    private func badge(_ file: TransferDownloadGroup.File) -> Int? {
        guard let ref = numbered[file.id], references?.referenced.contains(ref) == true else { return nil }
        return ref.number
    }

    /// The chips' icons, from the files their tiles show.
    private func loadThumbnails() async {
        #if canImport(UIKit)
        guard let references else { return }
        let numbered = numbered
        for file in files {
            guard let ref = numbered[file.id], references.referenced.contains(ref) else { continue }
            var image: UIImage?
            if file.isVideo, let url = file.downloadUrl.flatMap(URL.init(string:)) {
                let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
                generator.appliesPreferredTrackTransform = true
                generator.maximumSize = CGSize(width: 84, height: 84)
                image = (try? await generator.image(at: .zero).image).map { UIImage(cgImage: $0) }
            } else if let copy = try? await TransferFiles.localCopies(of: [file], tapped: file, links: { [file] })[file.id] {
                image = await UIImage(contentsOfFile: copy.path)?.byPreparingThumbnail(ofSize: CGSize(width: 84, height: 84))
            }
            if let image { references.onThumbnail(ref, image) }
        }
        #endif
    }

    private var media: [TransferDownloadGroup.File] { files.filter { $0.isImage || $0.isVideo } }
    /// Images and videos with a link show as thumbnails; without one, as a chip
    /// with their name, which a thumbnail's square has no room for.
    private var thumbnails: [TransferDownloadGroup.File] { media.filter { $0.downloadUrl.flatMap(URL.init(string:)) != nil } }
    private var others: [TransferDownloadGroup.File] { files.filter { !thumbnails.contains($0) } }

    /// The lone image's widest and tallest.
    private static let loneSide: CGFloat = 260

    private func openButton(_ file: TransferDownloadGroup.File, lone: Bool = false) -> some View {
        Button { Task { await open(file) } } label: { label(file, lone: lone) }
            .buttonStyle(.plain)
            .disabled(opening != nil)
            .accessibilityLabel("Open \(file.fileName)")
    }

    @ViewBuilder
    private func label(_ file: TransferDownloadGroup.File, lone: Bool = false) -> some View {
        if lone {
            let shape = AttachmentTileShape.shape
            FitWithin(side: Self.loneSide) {
                CopiedImage(file: file) { image in
                    image.resizable().scaledToFit()
                        .modifier(AttachmentTileShape(badge: badge(file)))
                        .overlay { if opening == file.id { ProgressView() } }
                } placeholder: {
                    shape.fill(Theme.bubble).frame(width: Self.loneSide * 0.75)
                }
            }
        } else if file.isImage || file.isVideo, let url = file.downloadUrl.flatMap(URL.init(string:)) {
            Group {
                if file.isVideo {
                    // A video this device just sent draws from its copy at once; others decode from the link.
                    let copy = TransferFiles.path(file)
                    VideoFrame(url: FileManager.default.fileExists(atPath: copy.path) ? copy : url, showsDuration: true)
                } else {
                    CopiedImage(file: file) { image in
                        image.resizable().scaledToFill()
                    } placeholder: {
                        Theme.bubble
                    }
                }
            }
            .frame(width: 84, height: 84)
            .modifier(AttachmentTileShape(badge: badge(file)))
            .overlay {
                if opening == file.id {
                    ProgressView()
                } else if file.isVideo {
                    PlayGlyph()
                }
            }
        } else if let size = sizes[file.fileName], !file.isImage, !file.isVideo {
            let type = (file.fileName as NSString).pathExtension.uppercased()
            let bytes = Int64(size).formatted(.byteCount(style: .file))
            fileTile(file.fileName, detail: type.isEmpty ? bytes : "\(type) · \(bytes)", busy: opening == file.id)
        } else {
            chip(file.fileName, icon: file.isVideo ? "play.rectangle.fill" : file.isImage ? "photo" : "doc", busy: opening == file.id)
        }
    }

    private func chip(_ name: String, icon: String, busy: Bool = false) -> some View {
        HStack(spacing: 8) {
            if busy {
                ProgressView().controlSize(.small)
            } else {
                LucideIcon(systemName: icon)
            }
            Text(name).lineLimit(1).truncationMode(.middle)
        }
        .font(Theme.Text.label)
        .foregroundStyle(Theme.heading)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Theme.bubble, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private static func reason(_ failure: Failure) -> String {
        failure == .gone ? String(localized: "File expired — no longer available.") : String(localized: "Unavailable")
    }

    /// A file that could not be read keeps its name, and says why under it.
    private func missingTile(_ name: String, _ failure: Failure) -> some View {
        HStack(spacing: 8) {
            fileTile(name, detail: Self.reason(failure), busy: failure == .unavailable && reading)
                .accessibilityElement(children: .combine)
            if failure == .unavailable {
                DesignButton("Retry", image: "lucide-rotate-cw") { attempt += 1 }
                    .font(Theme.Text.label.weight(.medium))
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .disabled(reading)
            }
        }
    }

    private func fileTile(_ name: String, detail: String, busy: Bool) -> some View {
        HStack(spacing: 10) {
            if busy {
                ProgressView().controlSize(.small)
            } else {
                LucideIcon(systemName: "doc").foregroundStyle(Theme.muted)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(Theme.Text.label.weight(.medium)).foregroundStyle(Theme.heading)
                    .lineLimit(1).truncationMode(.middle)
                Text(verbatim: detail)
                    .font(Theme.Text.caption).foregroundStyle(Theme.muted)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(Theme.sunken, in: AttachmentTileShape.shape)
    }

    private func openReferenced() {
        guard let ref = references?.opening.wrappedValue,
              let file = files.first(where: { numbered[$0.id] == ref }) else { return }
        references?.opening.wrappedValue = nil
        Task { await open(file) }
    }

    private func open(_ file: TransferDownloadGroup.File) async {
        if MarkdownAttachment.accepts(file) {
            document = file
            return
        }
        opening = file.id
        failed = false
        defer { opening = nil }
        do {
            // A file already on disk opens at once; only missing ones are
            // re-signed (presigned links expire) and fetched. The message's
            // other images come along so the pager can swipe between them;
            // its videos stream once their page shows, the tapped one too.
            let shown = media.contains(file) ? media : [file]
            #if os(iOS)
            let streamed = file.isVideo
            #else
            let streamed = false
            #endif
            let locals = try await TransferFiles.localCopies(
                of: shown.filter { !$0.isVideo || ($0 == file && !streamed) }, tapped: streamed ? nil : file
            ) {
                try await fetch().flatMap(\.files)
            }
            previewItems = shown.compactMap { $0.isVideo ? TransferFiles.path($0) : locals[$0.id] }
            #if os(iOS)
            // Anything the pager can't show (an SVG, say) stays with Quick Look.
            let pageable = previewItems.filter(MediaPager.shows)
            if let start = streamed ? TransferFiles.path(file) : locals[file.id], pageable.contains(start) {
                previewItems = pageable
                pagerStart = start
                return
            }
            #endif
            previewItems = previewItems.filter { FileManager.default.fileExists(atPath: $0.path) }
            preview = locals[file.id]
        } catch {
            failed = true
        }
    }

    /// Every group; one that is gone drops out, and only all of them gone fails.
    private func fetch() async throws -> [TransferDownloadGroup] {
        let (groups, errors) = await read()
        if groups.isEmpty, let failure = errors.last { throw failure }
        return groups
    }

    /// The groups that could be read, and why the others could not.
    private func read() async -> (groups: [TransferDownloadGroup], errors: [Error]) {
        var groups: [TransferDownloadGroup] = []
        var errors: [Error] = []
        for id in groupIds {
            do { groups.append(try await resolve(id)) } catch { errors.append(error) }
        }
        return (groups, errors)
    }
}

extension TransferCard {
    /// The same card, numbering and opening the files its message refers to.
    func referencing(_ references: AttachmentReferences, sizes: [String: Int]) -> TransferCard {
        var card = self
        card.references = references
        card.sizes = sizes
        return card
    }
}

extension TransferUpload {
    var sizes: [String: Int] {
        Dictionary(files.compactMap { file in file.size.map { (file.fileName, $0) } }) { first, _ in first }
    }
}

/// Offers its content a square of `side` and takes the size the content
/// picks, so a lone image is as wide and as tall as it fits: no empty band
/// above and below a wide one, as a fixed-height frame would leave.
private struct FitWithin: Layout {
    let side: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews.first?.sizeThatFits(ProposedViewSize(width: min(proposal.width ?? side, side), height: side)) ?? .zero
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}

/// An image's thumbnail, drawn from its local copy: the copy its tap opens.
private struct CopiedImage<Content: View, Placeholder: View>: View {
    let file: TransferDownloadGroup.File
    @ViewBuilder let content: (Image) -> Content
    @ViewBuilder let placeholder: () -> Placeholder
    @State private var copy: URL?

    var body: some View {
        AsyncImage(url: copy) { phase in
            if let image = phase.image { content(image) } else { placeholder() }
        }
        .task(id: file.id) { copy = try? await TransferFiles.localCopies(of: [file], tapped: file) { [file] }[file.id] }
    }
}
