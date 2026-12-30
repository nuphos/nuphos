import Foundation

/// The `[Image #N]` and `[Video #N]` references a message makes to its own
/// attachments, by the desktop's rules (`attachmentRefs.ts`): images and videos
/// are numbered apart, in the order they were sent; a token with nothing to
/// point at, or one inside code, stays as typed.
struct AttachmentRefs: Equatable, Sendable {
    struct Ref: Hashable, Sendable {
        enum Kind: String, Sendable { case image, video }
        let kind: Kind
        let number: Int

        init(_ kind: Kind, _ number: Int) {
            self.kind = kind
            self.number = number
        }

        /// What a chip links to inside the text; never leaves the app.
        var link: String { "nuphos-attachment://\(kind.rawValue)/\(number)" }

        init?(url: URL) {
            guard url.scheme == "nuphos-attachment", let kind = url.host.flatMap(Kind.init(rawValue:)),
                  let number = Int(url.lastPathComponent) else { return nil }
            self.init(kind, number)
        }

        var token: String { "[\(kind == .image ? "Image" : "Video") #\(number)]" }
    }

    enum Piece: Equatable, Sendable {
        case text(String)
        case ref(Ref)
    }

    /// An uploaded file that can be referenced: which transfer group it is in, and its name.
    struct Upload: Equatable, Sendable {
        let group: Int
        let name: String
        let ref: Ref
    }

    /// The number of each image sent in the message itself, in the order the message holds them.
    private(set) var inlineRefs: [Ref] = []
    private(set) var uploads: [Upload] = []
    private var counts: [Ref.Kind: Int] = [:]

    /// `inlineImages` were sent in the message itself and are numbered first;
    /// `groups` are the file names of each uploaded group, in order.
    init(inlineImages: Int = 0, groups: [[String]] = []) {
        self.init(inlineImages: inlineImages, uploads: groups.map { $0.map { ($0, nil) } })
    }

    /// `photo` is the inline image an uploaded file is a copy of. That image takes the
    /// file's place in the order, and the file has no number of its own.
    init(inlineImages: Int, uploads groups: [[(name: String, photo: Int?)]]) {
        let copied = Set(groups.joined().compactMap { $0.photo })
        var numbers: [Int: Ref] = [:]
        func next(_ kind: Ref.Kind) -> Ref {
            counts[kind, default: 0] += 1
            return Ref(kind, counts[kind]!)
        }
        for photo in 0..<inlineImages where !copied.contains(photo) { numbers[photo] = next(.image) }
        for (group, files) in groups.enumerated() {
            for file in files {
                if let photo = file.photo {
                    numbers[photo] = next(.image)
                } else if let kind = Self.kind(of: file.name) {
                    let ref = next(kind)
                    uploads.append(Upload(group: group, name: file.name, ref: ref))
                }
            }
        }
        inlineRefs = (0..<inlineImages).compactMap { numbers[$0] }
    }

    static func kind(of fileName: String) -> Ref.Kind? {
        switch (fileName as NSString).pathExtension.lowercased() {
        case "png", "jpg", "jpeg", "gif", "webp", "bmp": .image
        case "mp4", "mov", "m4v", "webm": .video
        default: nil
        }
    }

    /// Which of `files` (the given groups' downloads, in order) each reference is.
    func refs(for files: [(id: String, name: String)], groups: Range<Int>) -> [String: Ref] {
        var open = uploads.filter { groups.contains($0.group) }
        var result: [String: Ref] = [:]
        for file in files {
            guard let index = open.firstIndex(where: { $0.name == file.name }) else { continue }
            result[file.id] = open.remove(at: index).ref
        }
        return result
    }

    /// `text` cut at the references that point at something.
    func pieces(of text: String) -> [Piece] {
        var pieces: [Piece] = []
        var plain = ""
        for (chunk, isCode) in Self.chunks(of: text) {
            guard !isCode else { plain += chunk; continue }
            var rest = Substring(chunk)
            while let match = rest.firstMatch(of: #/\[(Image|Video) #([0-9]+)\]/#) {
                let kind: Ref.Kind = match.1 == "Image" ? .image : .video
                if let number = Int(match.2), number >= 1, number <= counts[kind, default: 0] {
                    plain += rest[..<match.range.lowerBound]
                    if !plain.isEmpty { pieces.append(.text(plain)) }
                    plain = ""
                    pieces.append(.ref(Ref(kind, number)))
                } else {
                    plain += rest[..<match.range.upperBound]
                }
                rest = rest[match.range.upperBound...]
            }
            plain += rest
        }
        if !plain.isEmpty { pieces.append(.text(plain)) }
        return pieces
    }

    func referenced(in text: String) -> Set<Ref> {
        Set(pieces(of: text).compactMap { if case .ref(let ref) = $0 { ref } else { nil } })
    }

    /// Markdown with each reference written as a link, for the renderer to draw as a chip.
    func linked(_ markdown: String) -> String {
        pieces(of: markdown).map {
            switch $0 {
            case .text(let text): text
            case .ref(let ref): "[\(ref.kind == .image ? "Image" : "Video") \(ref.number)](\(ref.link))"
            }
        }.joined()
    }

    /// `text` split into code (fences and inline spans, markers included) and the rest.
    private static func chunks(of text: String) -> [(Substring, Bool)] {
        var chunks: [(Substring, Bool)] = []
        var fence: MarkdownFence?
        var proseStart = text.startIndex
        var lineStart = text.startIndex
        while lineStart < text.endIndex {
            let newline = text[lineStart...].firstIndex(where: \.isNewline)
            let next = newline.map { text.index(after: $0) } ?? text.endIndex
            let line = text[lineStart..<next]
            if let open = fence {
                chunks.append((line, true))
                if open.isClosed(by: line) { fence = nil }
                proseStart = next
            } else if let opened = MarkdownFence(opening: line) {
                chunks += inline(text[proseStart..<lineStart])
                chunks.append((line, true))
                fence = opened
                proseStart = next
            }
            lineStart = next
        }
        chunks += inline(text[proseStart...])
        return chunks
    }

    private static func inline(_ prose: Substring) -> [(Substring, Bool)] {
        var chunks: [(Substring, Bool)] = []
        var start = prose.startIndex
        var search = prose.startIndex
        while let open = prose[search...].firstIndex(of: "`") {
            let length = prose[open...].prefix(while: { $0 == "`" }).count
            let after = prose.index(open, offsetBy: length)
            var at = after
            var close: String.Index?
            while let tick = prose[at...].firstIndex(of: "`") {
                let run = prose[tick...].prefix(while: { $0 == "`" }).count
                at = prose.index(tick, offsetBy: run)
                if run == length { close = at; break }
            }
            if let close {
                chunks.append((prose[start..<open], false))
                chunks.append((prose[open..<close], true))
                start = close
                search = close
            } else {
                search = after
            }
        }
        chunks.append((prose[start...], false))
        return chunks
    }
}
