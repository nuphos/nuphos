import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// The composer. Collapsed it is a single capsule; once focused (or holding
/// text/attachments) it opens into rows: optional controls,
/// the input on its own line, attachment tiles, then `+` and send/stop.
struct ChatComposerBar<Controls: View>: View {
    @Binding var text: String
    var isStreaming = false
    var canSend = true
    var canStop = false
    var sendsDuringTurn = false
    /// The turn accepts steering, so what is typed mid-reply goes into it.
    var canSteer = false
    var allowsAttachments = true
    /// An unsent message to take back into the draft, for editing.
    var editRequest: Binding<ComposerSubmission?> = .constant(nil)
    /// What an `@` offers: the viewer's devices and other sessions; nil offers none.
    var mentions: MentionSource? = nil
    /// The team voice input transcribes for; nil hides the microphone.
    var voiceTeamId: String? = nil
    /// Who a message goes to, such as a chat's `#name`; nil asks Nuphos.
    var recipient: String? = nil
    /// Each change raises the keyboard, as choosing to reply does.
    var focusRequest = 0
    var onSend: (ComposerSubmission) -> Void
    var onStop: (() -> Void)? = nil
    /// Starts a live voice call from the empty composer slot when non-nil (1:1 Bot chats).
    var onStartCall: (() -> Void)? = nil
    /// Why a live voice call cannot start right now (e.g. an offline Bot).
    var callDisabledReason: String? = nil
    /// Shown above the input while expanded (Credentials picker, permission mode).
    @ViewBuilder var controls: () -> Controls

    @Environment(AuthSession.self) private var auth
    @FocusState private var focused: Bool
    /// From focus until the keyboard it raised has finished hiding, so the
    /// page lowers this composer along with its own keyboard.
    @State private var ownsKeyboard = false
    @State private var attachments: [ComposerAttachment] = []
    @State private var showPhotos = false
    @State private var showFiles = false
    @State private var attachmentError: String?
    @State private var preparingSubmission = false
    /// Counts sends; each one taps the phone once.
    @State private var sends = 0
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var dictation: VoiceDictation?
    @State private var transcription: Task<Void, Never>?
    @State private var dictationError: String?
    /// The team has no subscription for voice input.
    @State private var needsSubscription = false
    /// The `@Title`s picked into the draft, and the links they are sent as.
    @State private var mentionLinks: [String: URL] = [:]
    /// The field's height, animated toward the hidden text's.
    @State private var fieldHeight: CGFloat?
    #if canImport(UIKit)
    @State private var pasteHandler = ComposerPaste()
    #endif

    private var prompt: LocalizedStringKey {
        if isStreaming { return sendsDuringTurn ? "Send a message…" : "Queue a message…" }
        if let recipient { return "Message \(recipient)" }
        return "Ask Nuphos anything…"
    }

    private var hasText: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var hasPayload: Bool { hasText || !attachments.isEmpty }
    /// An input method has text it has not committed yet.
    private var composing: Bool {
        #if canImport(UIKit)
        pasteHandler.textView?.markedTextRange != nil
        #else
        false
        #endif
    }
    private var expanded: Bool { focused || hasPayload }
    private var hasControls: Bool { Controls.self != EmptyView.self }
    private var mentionQuery: String? { mentions == nil ? nil : SessionMention.query(in: text) }
    /// Nothing until the sessions are listed, so the list never opens part-filled.
    private var mentionResults: [any MentionTarget] {
        guard let query = mentionQuery, let sessions = mentions?.sessions else { return [] }
        return SessionMention.sessions(sessions, matching: query)
    }
    private var mentionDevices: [CredentialCatalog.Item] {
        guard let query = mentionQuery, let mentions else { return [] }
        return Array(mentions.devices.filter { SessionMention.matches($0.label, query) }.prefix(3))
    }

    var body: some View {
        // One TextField, always in the same place in the hierarchy: moving
        // it between branches re-creates it, which drops and re-acquires
        // focus in a loop.
        // Collapsed, the controls row is zero high; spacing around it would
        // stay, so a collapsed composer has none.
        VStack(alignment: .leading, spacing: expanded ? 8 : 0) {
            // The controls own the sheets they present (agent setup, pickers).
            // A text field in one of those sheets takes focus from the
            // composer, so the row stays mounted while collapsed; removing it
            // would close the sheet the user is typing in.
            if hasControls {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) { controls() }
                        .padding(.horizontal, 12)
                }
                // A soft edge on the right marks that the row scrolls instead
                // of cutting the last chip off hard.
                .mask(
                    HStack(spacing: 0) {
                        Rectangle()
                        LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing)
                            .frame(width: 12)
                    }
                )
                .frame(height: expanded ? nil : 0)
                .opacity(expanded ? 1 : 0)
                .allowsHitTesting(expanded)
                .accessibilityHidden(!expanded)
            }

            if expanded, !mentionResults.isEmpty || !mentionDevices.isEmpty {
                mentionList
                    .transition(.opacity)
            }

            HStack(spacing: 8) {
                // While dictating, the bar takes the input's place; the
                // field stays in the hierarchy so it keeps its identity.
                ZStack {
                    field
                        .padding(.vertical, expanded ? 4 : 8)
                        .opacity(dictation == nil ? 1 : 0)
                        .allowsHitTesting(dictation == nil)
                        .accessibilityHidden(dictation != nil)
                    if let dictation {
                        dictationBar(dictation)
                            .transition(.opacity)
                    }
                }
                if !expanded, dictation == nil {
                    micButton
                        .transition(.opacity)
                    trailingButton
                        .transition(.opacity)
                }
            }
            .padding(.leading, expanded ? 16 : 18)
            .padding(.trailing, expanded ? 16 : 6)
            .padding(.top, expanded ? 0 : 4)
            .padding(.bottom, expanded ? 0 : 4)

            if expanded, !attachments.isEmpty {
                attachmentStrip
                    .transition(.opacity)
            }

            if expanded, dictation == nil {
                HStack(spacing: 8) {
                    attachButtons
                    Spacer(minLength: 0)
                    micButton
                    trailingButton
                }
                .padding(.horizontal, 6)
                .padding(.bottom, 6)
                .transition(.opacity)
            }
        }
        .padding(.top, expanded ? 12 : 0)
        // The glass answers a touch anywhere on it, so anywhere on it opens
        // the input; the buttons inside still take their own.
        .contentShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        .onTapGesture { if dictation == nil { focused = true } }
        .gesture(pullDown)
        .accessibilityAction(.escape) { focused = false }
        // A canvas-colored frost over the glass keeps the draft readable while
        // rows still show through it, blurred, as it floats over the transcript.
        .background(Theme.chatCanvas.opacity(0.6), in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .glass(interactive: true, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .animation(.snappy(duration: 0.28), value: expanded)
        .animation(.snappy(duration: 0.25), value: attachments)
        .animation(.easeOut(duration: 0.15), value: isStreaming)
        .animation(.snappy(duration: 0.25), value: dictation == nil)
        .animation(.snappy(duration: 0.25), value: mentionResults.map(\.sessionId))
        // Listed as the composer appears and again on each focus, so a failed listing is retried
        // and new Bots and Tasks show up before the next `@`.
        .task(id: "\(mentions?.teamId ?? "")|\(focused)") {
            if focused || mentions?.sessions == nil { await mentions?.refresh() }
        }
        .onDisappear(perform: cancelDictation)
        .sensoryFeedback(.impact(weight: .light), trigger: sends)
        .onChange(of: focused) { _, focused in if focused { ownsKeyboard = true } }
        #if canImport(UIKit)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in ownsKeyboard = focused }
        #endif
        .preference(key: ComposerOwnsKeyboard.self, value: ownsKeyboard)
        // A drop is a paste: files and images attach, text joins the draft.
        .onDrop(of: [.item], isTargeted: nil) { providers in
            guard allowsAttachments else { return false }
            paste(providers)
            return true
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .onChange(of: photoItems) { _, items in
            guard !items.isEmpty else { return }
            photoItems = []
            Task {
                for item in items {
                    if let attachment = await ComposerAttachment.load(item) { attachments.append(attachment) }
                    else { attachmentError = String(localized: "Couldn’t prepare this photo or video. Try a different one or choose it from Files.") }
                }
            }
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            if case .success(let urls) = result {
                attachments.append(contentsOf: urls.compactMap { ComposerAttachment.load(fileURL: $0) })
            }
        }
        .alert("Couldn't send attachment", isPresented: Binding(get: { attachmentError != nil }, set: { if !$0 { attachmentError = nil } })) {
            Button("OK", role: .cancel) { attachmentError = nil }
        } message: {
            Text(attachmentError ?? "")
        }
        .photosPicker(isPresented: $showPhotos, selection: $photoItems, maxSelectionCount: 6, matching: .any(of: [.images, .videos]))
        #if DEBUG
        .onAppear {
            let args = ProcessInfo.processInfo.arguments
            if args.contains("-focus-composer") { focused = true }
            if args.contains("-preview-attachments"), attachments.isEmpty { attachments = Self.previewAttachments() }
            // A video as Photos hands one over: a movie file named Video.<ext>.
            if let video = ProcessInfo.processInfo.environment["NUPHOS_PREVIEW_VIDEO"], attachments.isEmpty {
                attachments = [ComposerAttachment(name: "Video.mp4", kind: .file(URL(fileURLWithPath: video)))]
            }
            if args.contains("-open-photos") { showPhotos = true }
            if args.contains("-open-files") { showFiles = true }
        }
        #endif
    }

    #if DEBUG
    private static func previewAttachments() -> [ComposerAttachment] {
        var result: [ComposerAttachment] = []
        #if canImport(UIKit)
        let image = UIGraphicsImageRenderer(size: CGSize(width: 200, height: 200)).image { ctx in
            UIColor.systemTeal.setFill(); ctx.fill(CGRect(x: 0, y: 0, width: 200, height: 200))
            UIColor.white.setFill(); ctx.fill(CGRect(x: 50, y: 50, width: 100, height: 100))
        }
        if let jpeg = image.jpegData(compressionQuality: 0.8) { result.append(ComposerAttachment(name: "Photo", kind: .image(jpeg))) }
        #endif
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("deploy-notes.pdf")
        try? Data("x".utf8).write(to: url)
        result.append(ComposerAttachment(name: "deploy-notes.pdf", kind: .file(url)))
        return result
    }
    #endif

    // MARK: Pieces

    /// A pull down puts the keyboard away. The keyboard does its own
    /// animation, so nothing follows the finger.
    private var pullDown: some Gesture {
        DragGesture(minimumDistance: 12)
            .onChanged { value in
                if value.translation.height > abs(value.translation.width) { focused = false }
            }
    }

    /// Where UITextView puts its text: an 8 pt container inset and 5 pt line padding.
    private static var textInset: EdgeInsets { EdgeInsets(top: 8, leading: 5, bottom: 8, trailing: 5) }

    /// A text view, not a vertical text field: a text field ends editing on
    /// a hardware keyboard's Return, which also threw away what an input
    /// method had not committed yet (#2154). A text view leaves Return to the
    /// input method. Only the hidden text sizes it, a full line wide and one to
    /// eight lines tall, since the text view would grow with its draft; the
    /// trailing space keeps an empty draft one line tall and counts a final
    /// line break as a line. The text view resizes in one frame whatever the
    /// transaction says, so the field takes the hidden text's height as state
    /// and animates it, and a paste or a cleared draft grows or shrinks the
    /// composer instead of jumping.
    private var field: some View {
        ZStack(alignment: .topLeading) {
            if text.isEmpty {
                Text(prompt)
                    .lineLimit(1)
                    .foregroundStyle(.tertiary)
                    .padding(Self.textInset)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
            TextEditor(text: $text)
                .scrollContentBackground(.hidden)
                .focused($focused)
                .accessibilityLabel(Text(prompt))
                // The numeric keypad's Enter may arrive as its own key.
                .onKeyPress(keys: [.return, KeyEquivalent("\u{3}")], phases: .down) { press in
                    guard ComposerReturn.on(press.modifiers, composing: composing) == .send
                    else { return .ignored }
                    send(keepingFocus: true)
                    return .handled
                }
        }
        .frame(maxWidth: .infinity)
        // One line until the hidden text has been measured.
        .frame(height: fieldHeight ?? Self.textInset.top + Self.textInset.bottom + 22)
        .background(alignment: .top) {
            Text(text + " ")
                .lineLimit(1...8)
                .padding(Self.textInset)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
                .hidden()
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                    if fieldHeight == nil { fieldHeight = height }
                    else { withAnimation(.snappy(duration: 0.25)) { fieldHeight = height } }
                }
        }
        // The text view's own inset, taken back so the text sits where the field's did.
        .padding(.horizontal, -Self.textInset.leading)
        .padding(.vertical, -Self.textInset.top)
        .font(.body)
        .foregroundStyle(Theme.heading)
        // The field keeps a drag for itself once there is a draft to
        // scroll or select in; empty, a pull down on it closes too.
        .simultaneousGesture(pullDown, isEnabled: !hasText)
        #if canImport(UIKit)
        .onReceive(NotificationCenter.default.publisher(for: UITextView.textDidBeginEditingNotification)) { note in
            guard let textView = note.object as? UITextView else { return }
            // Focus lands a moment later; it tells this field from others.
            // Checked once, a slow focus update left the field without the
            // handler, so an image paste did nothing.
            Task { @MainActor in
                for _ in 0..<10 {
                    if focused, textView.isFirstResponder { pasteHandler.attach(to: textView) { paste($0) }; return }
                    try? await Task.sleep(for: .milliseconds(50))
                }
            }
        }
        #endif
        .onChange(of: focusRequest) { focused = true }
        .onChange(of: editRequest.wrappedValue != nil, initial: true) { _, requested in
            guard requested, let submission = editRequest.wrappedValue else { return }
            text = [submission.text, text].filter { !$0.isEmpty }.joined(separator: "\n\n")
            attachments.insert(contentsOf: submission.attachments, at: 0)
            editRequest.wrappedValue = nil
            focused = true
        }
        .alert("Voice input failed", isPresented: Binding(get: { dictationError != nil }, set: { if !$0 { dictationError = nil } })) {
            Button("OK", role: .cancel) { dictationError = nil }
        } message: {
            Text(dictationError ?? "")
        }
        .subscriptionPaywall(isPresented: $needsSubscription, teamId: voiceTeamId ?? "")
    }

    // MARK: Mentions

    private var mentionList: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(mentionDevices) { device in
                mentionRow(title: device.label) {
                    text = SessionMention.insert("@" + device.label, into: text)
                    mentions?.pickDevice(device)
                } icon: {
                    LucideIcon(systemName: "laptopcomputer")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Theme.muted)
                }
            }
            ForEach(mentionResults, id: \.sessionId) { conversation in
                // A Bot wears its face, a Task its runtime mark, as everywhere else.
                mentionRow(title: conversation.displayTitle, runtime: conversation.agentRuntime.map { RuntimeInstance.Provider.name($0) }) { pickMention(conversation) } icon: {
                    AgentAvatar(agentId: conversation.sessionId, runtime: conversation.agentRuntime, size: 20)
                }
            }
        }
    }

    private func mentionRow<Icon: View>(title: String, runtime: String? = nil, action: @escaping () -> Void,
                                        @ViewBuilder icon: () -> Icon) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                icon()
                Text(title)
                    .font(.subheadline)
                    .foregroundStyle(Theme.heading)
                    .lineLimit(1)
                Spacer(minLength: 0)
                if let runtime {
                    Text(runtime)
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.muted)
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityValue(runtime ?? "")
    }

    private func pickMention(_ conversation: any MentionTarget) {
        guard let source = mentions else { return }
        let link = SessionMention.link(for: conversation, in: source)
        guard link != nil || source.chatAgentIds.contains(conversation.sessionId) else { return }
        let name = "@" + (conversation.title.isEmpty ? conversation.sessionId : conversation.title)
        // The chat's own agent goes as the name, dropping a link an earlier pick gave it.
        mentionLinks[name] = link
        text = SessionMention.insert(name, into: text)
    }

    // MARK: Voice input

    /// iOS only: the macOS build has no microphone entitlement.
    @ViewBuilder private var micButton: some View {
        #if os(iOS)
        if voiceTeamId != nil {
            Button(action: startDictation) {
                LucideIcon("mic")
                    .font(.system(size: 17, weight: .medium))
                    .frame(width: 34, height: 34)
                    .foregroundStyle(Theme.body)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .hoverEffect()
            .disabled(preparingSubmission)
            .accessibilityLabel("Voice input")
        }
        #endif
    }

    /// ✕ discards the take; ■ transcribes it into the input; ↑ transcribes
    /// it and sends.
    private func dictationBar(_ dictation: VoiceDictation) -> some View {
        HStack(spacing: 10) {
            Button(action: cancelDictation) {
                LucideIcon("x")
                    .font(Theme.Text.secondary.weight(.bold))
                    .frame(width: 34, height: 34)
                    .foregroundStyle(Theme.heading)
                    .background(Theme.muted.opacity(0.25), in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Cancel voice input")

            if dictation.phase == .recording {
                DictationWaveform(levels: dictation.levels)
                Text(dictation.startedAt, style: .timer)
                    .font(.subheadline.monospacedDigit())
                    .foregroundStyle(Theme.muted)
                    .fixedSize()
            } else {
                // Starting (the access check and the microphone prompt) or transcribing.
                ProgressView().controlSize(.small)
                if dictation.phase == .transcribing {
                    Text("Transcribing…")
                        .font(.subheadline)
                        .foregroundStyle(Theme.muted)
                }
                Spacer(minLength: 0)
            }

            Button { finishDictation(thenSend: false) } label: {
                LucideIcon("square")
                    .font(Theme.Text.secondary.weight(.bold))
                    .frame(width: 34, height: 34)
                    .foregroundStyle(Theme.heading)
                    .background(Theme.muted.opacity(0.25), in: Circle())
            }
            .buttonStyle(.plain)
            .disabled(dictation.phase != .recording)
            .accessibilityLabel("Finish voice input")

            Button { finishDictation(thenSend: true) } label: {
                LucideIcon("arrow-up")
                    .font(Theme.Text.secondary.weight(.bold))
                    .frame(width: 34, height: 34)
                    .foregroundStyle(Theme.chatCanvas)
                    .background(Theme.heading, in: Circle())
            }
            .buttonStyle(.plain)
            .disabled(dictation.phase != .recording || !canSend)
            .accessibilityLabel("Send voice input")
        }
        .padding(.vertical, expanded ? 0 : 4)
    }

    private func startDictation() {
        guard dictation == nil, let token = auth.token, let teamId = voiceTeamId else { return }
        focused = false
        // The microphone takes the audio session; a reply read aloud stops first.
        ReadAloud.shared.stop()
        let take = VoiceDictation()
        dictation = take
        Task {
            do {
                // Before the microphone: a team that can't send a take never records one.
                try await Whisper.checkAccess(token: token, teamId: teamId)
                guard dictation === take else { return }
                try await take.start()
                // Cancelled while the permission prompt was up.
                if dictation !== take { take.cancel() }
            } catch {
                take.cancel()
                if dictation === take { dictation = nil }
                show(error)
            }
        }
    }

    private func show(_ error: Error) {
        if (error as? Whisper.Failure)?.needsSubscription == true {
            needsSubscription = true
        } else {
            dictationError = error.localizedDescription
        }
    }

    private func finishDictation(thenSend: Bool) {
        guard let take = dictation, let token = auth.token, let teamId = voiceTeamId else { return }
        transcription = Task {
            do {
                let words = try await take.finish(token: token, teamId: teamId)
                if !Task.isCancelled, !words.isEmpty {
                    text = text.isEmpty || text.last?.isWhitespace == true ? text + words : text + " " + words
                    if thenSend { send() }
                }
            } catch {
                if !Task.isCancelled { show(error) }
            }
            if dictation === take { dictation = nil }
        }
    }

    private func cancelDictation() {
        transcription?.cancel()
        transcription = nil
        dictation?.cancel()
        dictation = nil
    }

    private var attachmentStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(attachments) { attachment in
                    AttachmentTile(attachment: attachment) {
                        attachments.removeAll { $0.id == attachment.id }
                    }
                }
            }
            .padding(.horizontal, 12)
        }
    }

    /// Buttons, not a menu: opening a menu takes focus from the input,
    /// which folds an empty composer and takes the menu away with it.
    private var attachButtons: some View {
        HStack(spacing: 0) {
            attachButton("photo", label: "Photos") { showPhotos = true }
            attachButton("paperclip", label: "Files") { showFiles = true }
            // Not the system PasteButton: it always draws a filled block,
            // whatever style it is given, and hides when tinted to match.
            #if canImport(UIKit)
            attachButton("doc.on.clipboard", label: "Paste") { paste(UIPasteboard.general.itemProviders) }
            #endif
        }
    }

    /// Copied files and images become attachments; copied text, which has
    /// no name, goes into the draft as if it were pasted there.
    private func paste(_ providers: [NSItemProvider]) {
        Task {
            for provider in providers {
                if PastedFile.isText(provider),
                   let string = await withCheckedContinuation({ continuation in
                       _ = provider.loadTransferable(type: String.self) { continuation.resume(returning: try? $0.get()) }
                   }) {
                    text += string
                } else if !allowsAttachments {
                    attachmentError = String(localized: "Send attachments after this turn; it takes text now.")
                } else if let attachment = await ComposerAttachment.load(pasted: provider) {
                    attachments.append(attachment)
                } else {
                    attachmentError = String(localized: "Couldn’t paste this item. Try choosing it from Files.")
                }
            }
        }
    }

    private func attachButton(_ symbol: String, label: LocalizedStringKey, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            LucideIcon(systemName: symbol)
                .font(.system(size: 17, weight: .medium))
                .frame(width: 34, height: 34)
                .foregroundStyle(Theme.body)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        #if os(iOS)
        .hoverEffect()
        #endif
        .accessibilityLabel(label)
    }

    /// A running turn with nothing typed: the button stops it. What is typed
    /// goes into that turn where the runtime takes it, otherwise into the
    /// queue, and a stop button stays beside it as on Desktop.
    private var action: ComposerAction {
        .current(
            isStreaming: isStreaming,
            hasPayload: hasPayload,
            canSteer: canSteer && canSend,
            sendsDuringTurn: sendsDuringTurn,
            canStop: canStop && onStop != nil
        )
    }

    private var trailingButton: some View {
        HStack(spacing: 6) {
            if action != .stop, isStreaming, canStop, let onStop {
                Button(action: onStop) {
                    LucideIcon(systemName: ComposerAction.stop.systemImage)
                        .font(Theme.Text.secondary.weight(.bold))
                        .frame(width: 34, height: 34)
                        .foregroundStyle(Theme.heading)
                        .background(Theme.muted.opacity(0.18), in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(ComposerAction.stop.accessibilityLabel)
            }
            primaryButton
        }
    }

    @ViewBuilder
    private var primaryButton: some View {
        #if os(iOS)
        if action != .stop, !hasPayload, let onStartCall {
            let disabled = callDisabledReason != nil || preparingSubmission
            Button(action: onStartCall) {
                Image(systemName: "waveform")
                    .font(Theme.Text.secondary.weight(.bold))
                    .frame(width: 34, height: 34)
                    .foregroundStyle(Theme.chatCanvas)
                    .background(disabled ? Theme.muted.opacity(0.45) : Theme.heading, in: Circle())
            }
            .buttonStyle(.plain)
            .hoverEffect()
            .disabled(disabled)
            .accessibilityLabel("Start a voice call")
            .accessibilityHint(callDisabledReason ?? "")
            .accessibilityIdentifier("live-voice.call")
        } else {
            sendOrStopButton
        }
        #else
        sendOrStopButton
        #endif
    }

    private var sendOrStopButton: some View {
        let action = action
        return Button {
            if action == .stop { onStop?() } else { send() }
        } label: {
            LucideIcon(systemName: action.systemImage)
                .font(Theme.Text.secondary.weight(.bold))
                .frame(width: 34, height: 34)
                .foregroundStyle(Theme.chatCanvas)
                .background(filled ? Theme.heading : Theme.muted.opacity(0.6), in: Circle())
        }
        .buttonStyle(.plain)
        #if os(iOS)
        .hoverEffect()
        #endif
        .contentTransition(.symbolEffect(.replace))
        .disabled(action != .stop && (!canSend || !hasPayload || (!allowsAttachments && !attachments.isEmpty)))
        .accessibilityLabel(action.accessibilityLabel)
    }

    /// The button reads as active when it will do something: stop a turn, or
    /// take what has been typed.
    private var filled: Bool { action == .stop || hasPayload }

    private func send(keepingFocus: Bool = false) {
        guard !preparingSubmission, canSend, hasPayload, allowsAttachments || attachments.isEmpty else { return }
        let draft = ComposerSubmission(text: SessionMention.expand(text, links: mentionLinks).trimmingCharacters(in: .whitespacesAndNewlines), attachments: attachments)
        preparingSubmission = true
        Task {
            defer { preparingSubmission = false }
            do {
                let submission = try await Task.detached(priority: .userInitiated) {
                    var submission = draft
                    let imageIndices = draft.attachments.indices.filter { draft.attachments[$0].isImage }
                    let images = imageIndices.compactMap { index -> Data? in
                        if case .image(let data) = draft.attachments[index].kind { return data }
                        return nil
                    }
                    let fitted = try ChatPayload.fitImages(images) { candidate in
                        var parts: [ChatPart] = [.text(.init(text: draft.text, state: .done))]
                        parts += zip(imageIndices, candidate).map { index, data in
                            .file(.init(mediaType: "image/jpeg", filename: draft.attachments[index].name,
                                        url: "data:image/jpeg;base64," + data.base64EncodedString()))
                        }
                        return try ChatMessage.wireEncoder.encode(ChatMessage(role: .user, parts: parts).forWire)
                    }
                    for (index, data) in zip(imageIndices, fitted) {
                        submission.attachments[index].kind = .image(data)
                    }
                    return submission
                }.value
                guard canSend, allowsAttachments || submission.attachments.isEmpty else { return }
                text = ""
                mentionLinks = [:]
                attachments.removeAll { attachment in draft.attachments.contains { $0.id == attachment.id } }
                focused = keepingFocus
                sends += 1
                onSend(submission)
            } catch {
                attachmentError = error.localizedDescription
            }
        }
    }
}

/// Whether a composer raised the keyboard that is on screen.
struct ComposerOwnsKeyboard: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

extension ChatComposerBar where Controls == EmptyView {
    /// A composer with no control row.
    init(text: Binding<String>, isStreaming: Bool = false, canSteer: Bool = false, onSend: @escaping (ComposerSubmission) -> Void, onStop: (() -> Void)? = nil) {
        self.init(text: text, isStreaming: isStreaming, canSteer: canSteer, onSend: onSend, onStop: onStop, controls: { EmptyView() })
    }
}

/// The live microphone level, newest at the trailing edge; the part not yet
/// recorded is a dotted baseline.
private struct DictationWaveform: View {
    let levels: [CGFloat]

    var body: some View {
        Canvas { context, size in
            let step: CGFloat = 4, bar: CGFloat = 2
            let count = Int(size.width / step)
            let recorded = levels.suffix(count)
            let blank = count - recorded.count
            for index in 0..<count {
                let level = index < blank ? 0 : recorded[recorded.startIndex + index - blank]
                let height = max(bar, level * size.height)
                let rect = CGRect(x: CGFloat(index) * step, y: (size.height - height) / 2, width: bar, height: height)
                context.fill(Path(roundedRect: rect, cornerRadius: bar / 2),
                             with: .color(index < blank ? Theme.muted.opacity(0.5) : Theme.heading))
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: 24)
        .accessibilityHidden(true)
    }
}

/// A small pill control for the composer's top row.
struct ComposerChip: View {
    var systemImage: String? = nil
    /// An asset-catalog mark (`Logos/`) instead of a symbol.
    var logo: String? = nil
    let title: String
    var isActive = false
    var showsChevron = true

    var body: some View {
        HStack(spacing: 5) {
            if let logo {
                BrandLogo(name: logo, size: 16)
            } else if let systemImage {
                LucideIcon(systemName: systemImage).font(.system(size: 11, weight: .semibold))
            }
            Text(title).font(.system(size: 12, weight: .medium)).lineLimit(1)
            if showsChevron {
                LucideIcon("chevron-down").font(.system(size: 9, weight: .bold)).foregroundStyle(Theme.muted)
            }
        }
        .foregroundStyle(Theme.heading)
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        // Tinted from the text colour, so it stands out from the glass in light and dark alike.
        .background(Theme.heading.opacity(isActive ? 0.14 : 0.10), in: Capsule())
        .overlay(Capsule().strokeBorder(Theme.heading.opacity(0.12), lineWidth: 0.5))
    }
}

/// A brand mark from the asset catalog, sized like an inline symbol.
/// Monochrome marks are template images and take the foreground colour.
/// An asset-catalog mark; without one it holds the same space empty, never a guess.
struct BrandLogo: View {
    let name: String?
    var size: CGFloat = 16

    var body: some View {
        Group {
            if let name {
                Image(name).resizable().scaledToFit()
            } else {
                Color.clear
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

#Preview {
    @Previewable @State var text = ""
    ZStack(alignment: .bottom) {
        Theme.canvas.ignoresSafeArea()
        ChatComposerBar(text: $text, onSend: { _ in }) {
            ComposerChip(systemImage: "person.badge.key", title: "Credentials")
            ComposerChip(title: "Auto Mode")
        }
    }
    .environment(AuthSession())
}

#if canImport(UIKit)
/// SwiftUI's text field takes only text, so a pasted screenshot was dropped.
/// Allowed to edit attributes, its text view accepts images and files too;
/// those become attachments, as with the Paste button, and text stays plain.
final class ComposerPaste: NSObject, UITextPasteDelegate {
    private var onAttach: ([NSItemProvider]) -> Void = { _ in }
    private(set) weak var textView: UITextView?

    func attach(to textView: UITextView, onAttach: @escaping ([NSItemProvider]) -> Void) {
        self.onAttach = onAttach
        self.textView = textView
        textView.allowsEditingTextAttributes = true
        textView.pasteDelegate = self
        #if DEBUG
        // UI tests: uncommitted input method text, as Zhuyin leaves ㄋㄧˇ
        // before a candidate is chosen.
        if CommandLine.arguments.contains("-preview-marked-text"), textView.text.isEmpty {
            textView.setMarkedText("ㄋㄧˇ", selectedRange: NSRange(location: 3, length: 0))
        }
        #endif
    }

    func textPasteConfigurationSupporting(_ textPasteConfigurationSupporting: any UITextPasteConfigurationSupporting,
                                          transform item: any UITextPasteItem) {
        let provider = item.itemProvider
        guard PastedFile.isText(provider) else {
            onAttach([provider])
            return item.setNoResult()
        }
        _ = provider.loadObject(ofClass: NSString.self) { string, _ in
            DispatchQueue.main.async {
                if let string = string as? String { item.setResult(string: string) } else { item.setNoResult() }
            }
        }
    }
}
#endif
