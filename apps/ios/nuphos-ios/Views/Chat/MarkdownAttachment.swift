import QuickLook
import SwiftUI

enum MarkdownAttachment {
    nonisolated static let limit = 32 * 1024

    static func accepts(_ file: TransferDownloadGroup.File) -> Bool {
        !file.isImage && !file.isVideo && file.fileName.lowercased().hasSuffix(".md")
    }

    static func webLink(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let host = url.host, !host.isEmpty else { return false }
        return true
    }

    static func downloadAllowed(_ url: URL) -> Bool {
        #if DEBUG
        if PreviewIsolation.isActive && url.isFileURL { return true }
        #endif
        return webLink(url)
    }

    nonisolated static func read(_ url: URL) throws -> String? {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let bytes = try handle.read(upToCount: limit + 1) ?? Data()
        guard bytes.count <= limit else { return nil }
        return String(data: bytes, encoding: .utf8)
    }
}

struct MarkdownAttachmentSheet: View {
    let file: TransferDownloadGroup.File
    let load: () async throws -> URL
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var attempt = 0
    @State private var local: URL?
    @State private var preview: URL?
    @State private var text: String?
    @State private var failed = false
    @State private var gone = false

    var body: some View {
        NavigationStack {
            Group {
                if let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    ScrollView {
                        AssistantMarkdown(text: text, onLink: open, attachmentDocument: true)
                            .environment(\.addReaction, nil)
                            .environment(\.readAloud, nil)
                            .frame(maxWidth: .infinity, alignment: .leading).padding()
                    }
                } else if let local {
                    VStack(spacing: 16) {
                        if text == nil {
                            Text("Preview unavailable")
                            Button("Open") { preview = local }
                        } else {
                            Text("This file is empty.")
                        }
                        ShareLink(item: local) { Label("Share", systemImage: "square.and.arrow.up") }
                    }
                } else if gone {
                    Text("File expired — no longer available.")
                } else if failed {
                    VStack(spacing: 16) {
                        Text("Couldn't open the file. Try again.")
                        Button("Retry") { failed = false; attempt += 1 }
                    }
                } else {
                    ProgressView()
                }
            }
            .navigationTitle(file.fileName)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
                if let local, let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    ToolbarItem(placement: .primaryAction) {
                        ShareLink(item: local) { Label("Share", systemImage: "square.and.arrow.up") }
                    }
                }
            }
        }
        .quickLookPreview($preview)
        .task(id: attempt) {
            do {
                let url = try await load()
                try Task.checkCancellation()
                let content = try await Task.detached { try MarkdownAttachment.read(url) }.value
                try Task.checkCancellation()
                text = content
                local = url
            } catch {
                guard !Task.isCancelled else { return }
                if TransferDownloadGroup.isGone(error) { gone = true } else { failed = true }
            }
        }
    }

    private func open(_ url: URL) {
        guard MarkdownAttachment.webLink(url) else { return }
        if PushNotifications.shared.open(url) { dismiss() } else { openURL(url) }
    }
}
