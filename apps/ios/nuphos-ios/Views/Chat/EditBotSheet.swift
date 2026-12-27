import PhotosUI
import SwiftUI

/// A Bot's owner edits what Desktop's Edit Bot does: name, character, the tint
/// it sits on, and its instructions. Save sends only what changed. A photo is the
/// exception: like Desktop, it is uploaded and takes effect at once.
struct EditBotSheet: View {
    /// The Bot as the sheet opened. `@State` keeps these, so a Bot changed elsewhere meanwhile is
    /// not mistaken for an edit and written back over (#8438).
    @State private var title: String
    @State private var avatar: String
    @State private var background: String
    @State private var instructions: String
    let save: (_ title: String?, _ face: (avatar: String, background: String)?, _ instructions: String?) async throws -> Void
    let pickableFaces: () async -> Set<String>?
    let uploadPhoto: (_ image: Data) async throws -> String
    @Environment(\.dismiss) private var dismiss
    @State private var pickable: Set<String>?
    @State private var name: String
    @State private var face: String
    @State private var tint: String
    @State private var text: String
    @State private var saving = false
    @State private var failure: String?
    /// The face the Bot wears now: what it came in with, or the photo uploaded since.
    @State private var current: String
    @State private var photoItem: PhotosPickerItem?
    @State private var uploading = false
    @State private var photoFailure: String?

    /// A Bot keeps the face it already wears, even when the team can no longer pick it.
    private var faces: [String] {
        BotAvatars.files.map { $0.replacingOccurrences(of: ".svg", with: "") }
            .filter { (pickable?.contains($0) ?? true) || $0 == avatar }
    }
    private var photoURL: URL? { BotAvatars.uploadedURL(face, apiBase: NuphosAPI.baseURL) }
    private let tints = ["none"] + BotAvatars.backgrounds.keys.sorted { BotAvatars.backgroundHex($0) < BotAvatars.backgroundHex($1) } + BotAvatars.scenes

    init(title: String, avatar: String, background: String?, instructions: String?,
         pickableFaces: @escaping () async -> Set<String>?,
         uploadPhoto: @escaping (Data) async throws -> String,
         save: @escaping (String?, (avatar: String, background: String)?, String?) async throws -> Void) {
        _title = State(initialValue: title)
        _avatar = State(initialValue: avatar)
        _background = State(initialValue: background ?? "none")
        _instructions = State(initialValue: instructions ?? "")
        self.pickableFaces = pickableFaces
        self.uploadPhoto = uploadPhoto
        self.save = save
        _name = State(initialValue: title)
        _face = State(initialValue: avatar)
        _current = State(initialValue: avatar)
        _tint = State(initialValue: background ?? "none")
        _text = State(initialValue: instructions ?? "")
    }

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    field("Name") {
                        TextField("Name", text: $name)
                            .accessibilityIdentifier("edit-bot-name")
                            .padding(.horizontal, 14)
                            .frame(height: 44)
                            .background(Theme.muted.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
                    }
                    field("Photo") {
                        HStack(spacing: 14) {
                            photoPreview
                            photoButton
                            .buttonStyle(DesignSecondaryButtonStyle())
                            .disabled(uploading || saving)
                            .accessibilityIdentifier("edit-bot-photo")
                            if uploading { ProgressView() }
                        }
                    }
                    field("Character") {
                        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: 6), spacing: 10) {
                            ForEach(faces, id: \.self) { option in
                                Button { face = option } label: {
                                    Image(BotAvatars.asset(named: option) ?? "").resizable().scaledToFit()
                                        .padding(3)
                                        .background(AvatarBackground(name: tint))
                                        .overlay(Circle().stroke(option == face ? Theme.heading : .clear, lineWidth: 2))
                                }
                                .buttonStyle(.plain)
                                // The upload's photo would replace a character picked meanwhile.
                                .disabled(uploading)
                                .opacity(uploading ? 0.4 : 1)
                                .accessibilityLabel(option)
                                .accessibilityAddTraits(option == face ? .isSelected : [])
                            }
                        }
                    }
                    // A photo covers the whole disc, so there is no tint to pick behind it.
                    if photoURL == nil {
                        field("Background") {
                            LazyVGrid(columns: [GridItem(.adaptive(minimum: 30, maximum: 30), spacing: 10)], alignment: .leading, spacing: 10) {
                                ForEach(tints, id: \.self) { option in
                                    Button { tint = option } label: {
                                        AvatarBackground(name: option).frame(width: 30, height: 30)
                                            .overlay(Circle().stroke(Theme.hairline, lineWidth: 1))
                                            .overlay(Circle().stroke(option == tint ? Theme.heading : .clear, lineWidth: 2).padding(-3))
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel(option)
                                    .accessibilityAddTraits(option == tint ? .isSelected : [])
                                }
                            }
                        }
                    }
                    field("Instructions") {
                        TextEditor(text: $text)
                            .accessibilityIdentifier("edit-bot-instructions")
                            .scrollContentBackground(.hidden)
                            .frame(minHeight: 140)
                            .padding(8)
                            .background(Theme.muted.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
                            .overlay(alignment: .topLeading) {
                                if text.isEmpty {
                                    Text("Tell this Bot how to work…").foregroundStyle(Theme.muted)
                                        .padding(.horizontal, 13).padding(.vertical, 16).allowsHitTesting(false)
                                }
                            }
                    }
                }
                .padding(20)
            }
            .background(Theme.canvas)
            .task { pickable = await pickableFaces() }
            .onChange(of: photoItem) { _, item in
                guard let item else { return }
                photoItem = nil
                Task { await upload { try? await item.loadTransferable(type: Data.self) } }
            }
            .navigationTitle("Edit Bot")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CancelToolbarButton { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { commit() }.disabled(trimmed.isEmpty || trimmed.count > 120 || saving || uploading)
                }
            }
            .alert("Could not save Bot", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(failure ?? "")
            }
            .alert("Could not update photo", isPresented: Binding(get: { photoFailure != nil }, set: { if !$0 { photoFailure = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(photoFailure ?? "")
            }
        }
        .presentationDetents([.large])
    }

    private func field<Content: View>(_ label: LocalizedStringKey, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(label).font(.subheadline.weight(.medium)).foregroundStyle(Theme.muted)
            content()
        }
    }

    @ViewBuilder private var photoButton: some View {
        let title = Text(photoURL == nil ? LocalizedStringKey("Choose photo") : LocalizedStringKey("Change photo"))
        let picker = PhotosPicker(selection: $photoItem, matching: .images) { title }
        #if DEBUG
        if let photo = Self.previewPhoto {
            Button { Task { await upload { photo } } } label: { title }
        } else {
            picker
        }
        #else
        picker
        #endif
    }

    #if DEBUG
    /// UI tests can't drive the system photo library: in preview mode `NUPHOS_PREVIEW_PHOTO` makes this
    /// drawn picture the picked one, and it takes the same path as a real pick from there.
    private static var previewPhoto: Data? {
        guard PreviewIsolation.isActive, ProcessInfo.processInfo.environment["NUPHOS_PREVIEW_PHOTO"] != nil else { return nil }
        return UIGraphicsImageRenderer(size: CGSize(width: 512, height: 384)).pngData { context in
            UIColor.systemTeal.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 512, height: 384))
            UIColor.systemYellow.setFill()
            context.cgContext.fillEllipse(in: CGRect(x: 176, y: 70, width: 160, height: 160))
            UIColor.systemGreen.setFill()
            context.fill(CGRect(x: 0, y: 260, width: 512, height: 124))
        }
    }
    #endif

    /// The Bot's photo, or the face it wears while it has none.
    @ViewBuilder private var photoPreview: some View {
        if let url = photoURL {
            CachedAsyncImage(url: url) { image in
                image.resizable().scaledToFill().frame(width: 56, height: 56).clipShape(Circle())
                    .accessibilityElement()
                    .accessibilityIdentifier("edit-bot-photo-preview")
            } placeholder: {
                Circle().fill(Theme.muted.opacity(0.12)).frame(width: 56, height: 56)
            }
            .background(AvatarBackground(name: tint))
        } else {
            Image(BotAvatars.asset(named: face) ?? "").resizable().scaledToFit()
                .padding(5).frame(width: 56, height: 56)
                .background(AvatarBackground(name: tint))
        }
    }

    private func upload(_ picked: () async -> Data?) async {
        uploading = true
        defer { uploading = false }
        guard let data = await picked(),
              let image = ImageAttachment.avatar(from: data) else {
            photoFailure = String(localized: "This image could not be read.")
            return
        }
        do {
            let url = try await uploadPhoto(image)
            face = url
            current = url
        } catch {
            photoFailure = error.localizedDescription
        }
    }

    private func commit() {
        saving = true
        Task {
            do {
                try await save(
                    trimmed == title ? nil : trimmed,
                    // A photo was saved when it was uploaded; only a catalog face or its tint is left to send.
                    photoURL != nil || (face == current && tint == background) ? nil : (face, tint),
                    text == instructions ? nil : text
                )
                dismiss()
            } catch {
                failure = error.localizedDescription
            }
            saving = false
        }
    }
}
