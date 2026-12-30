import SwiftUI

/// The desktop a `computer` question hands over, live and view-only above its I'm done and Skip:
/// never a stored picture. Take over opens it full screen, already taken over; I'm done there
/// answers the question, and closing it hands the desktop back. A stopped Box or a dropped stream
/// shows the desktop's own connecting or failed state.
struct ComputerPreview: View {
    let teamId: String
    /// The conversation that asked: its display is reached through it.
    let sessionId: String
    let desktop: AgentConversation.ComputerDesktop
    /// Answers the question with I'm done.
    let done: () -> Void
    /// Set in the question's sheet, which this then lays out.
    var sheet: Sheet?

    /// What a question's sheet shows around its computer.
    struct Sheet {
        let header: AnyView
        /// Under the screen: words in place of an option, the background, the files.
        let footer: AnyView
        /// Takes the place of Take over and the options while an answer is typed.
        let answer: AnyView?
        let options: AnyView
    }

    @Environment(\.skipInboxCard) private var skipInboxCard
    @Environment(AgentStore.self) private var store
    @State private var live: DesktopSession?
    @State private var held: DesktopSession?
    @State private var heldSince: Date?
    /// How long the person held the desktop, once they hand it back.
    @State private var handedBack: String?

    var body: some View {
        Group {
            if let sheet { page(sheet) } else { card }
        }
        .onAppear {
            if live == nil { live = session(takingOver: false) }
            live?.start()
        }
        .onDisappear { live?.stop() }
        // One stream at a time: the card's view rests while the desktop is held.
        .onChange(of: held == nil) { _, closed in
            guard closed else { return }
            live?.start()
            if let heldSince {
                handedBack = Duration.seconds(Date.now.timeIntervalSince(heldSince).rounded())
                    .formatted(.units(allowed: [.hours, .minutes, .seconds], width: .narrow))
            }
        }
        // Full screen even where wide: beside this card, the desktop would be laid out inside it (#5557).
        .desktop($held)
        .environment(\.desktopBeside, nil)
    }

    private var takeOverButton: some View {
        Button("Take over") { takeOver() }
            .buttonStyle(QuestionButtonStyle())
            .disabled(live?.phase != .live)
            .accessibilityIdentifier("computer.takeOver")
    }

    /// In the Inbox keep Take over with the screen, leaving a single footer row.
    private func page(_ sheet: Sheet) -> some View {
        QuestionSheetPage {
            VStack(alignment: .leading, spacing: 0) {
                sheet.header
                VStack(spacing: 0) {
                    titleBar.foregroundStyle(.white.opacity(0.85))
                        .padding(.horizontal, 10)
                        .frame(minHeight: 28)
                        .background(Color(hex: 0x1F242D))
                    screen
                }
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .padding(.top, 14)
                VStack(alignment: .leading, spacing: 8) {
                    handedBackLine
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        LucideIcon("lock", size: 14).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 }
                        Text(signInNote).fixedSize(horizontal: false, vertical: true)
                    }
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.muted)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("computer.signInNote")
                }
                .padding(.vertical, 10)
                if skipInboxCard != nil, sheet.answer == nil {
                    takeOverButton.padding(.bottom, 10)
                }
                sheet.footer
            }
        } action: {
            if let answer = sheet.answer { answer } else {
                VStack(spacing: 8) {
                    if skipInboxCard == nil { takeOverButton }
                    sheet.options
                }
            }
        }
    }

    private var titleBar: some View {
        HStack(spacing: 6) {
            Text("Computer · \(desktop.title)").fontWeight(.medium)
                .lineLimit(1)
                .accessibilityIdentifier("computer.title")
            Spacer(minLength: 8)
            if live?.phase == .live {
                HStack(spacing: 5) {
                    Circle().fill(Theme.success).frame(width: 6, height: 6)
                    Text("Live")
                }
                .accessibilityIdentifier("computer.liveMark")
            }
        }
        .font(.system(size: 12))
    }

    private var signInNote: String {
        String(localized: "You sign in on \(desktop.title), and it stays signed in there. The site may email you about a sign-in from a new device.")
    }

    @ViewBuilder private var handedBackLine: some View {
        if let handedBack {
            Label { Text(handedBackText(handedBack)) } icon: {
                Image(systemName: "checkmark.circle").foregroundStyle(Theme.success)
            }
            .font(Theme.Text.caption)
            .foregroundStyle(Theme.muted)
            .accessibilityIdentifier("computer.handedBack")
        }
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Label(String(localized: "Computer · \(desktop.title)"), systemImage: "display")
                    .foregroundStyle(Theme.muted)
                    .lineLimit(1)
                    .accessibilityIdentifier("computer.title")
                Spacer(minLength: 8)
                if live?.phase == .live {
                    HStack(spacing: 5) {
                        Circle().fill(Theme.success).frame(width: 6, height: 6)
                        Text("Live").fontWeight(.medium)
                    }
                    .foregroundStyle(Theme.success)
                    .accessibilityIdentifier("computer.liveMark")
                }
            }
            .font(Theme.Text.caption)
            screen
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.hairline, lineWidth: 1))
            handedBackLine
            Button { takeOver() } label: {
                Label("Take over", systemImage: "cursorarrow")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Theme.surface)
                    .padding(.horizontal, 14)
                    .frame(minHeight: 44)
                    .background(Theme.heading, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(live?.phase != .live)
            .opacity(live?.phase == .live ? 1 : 0.45)
            .accessibilityIdentifier("computer.takeOver")
            Label(signInNote, systemImage: "checkmark.shield")
                .font(Theme.Text.caption)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("computer.signInNote")
        }
    }

    private func takeOver() {
        live?.stop()
        heldSince = .now
        held = session(takingOver: true)
    }

    private func session(takingOver: Bool) -> DesktopSession {
        let session = DesktopSession(teamId: teamId, sessionId: sessionId, token: store.token, display: desktop.display, device: desktop.deviceId)
        session.takesOver = takingOver
        if takingOver { session.handOff = (desktop.title, done) }
        return session
    }

    private func handedBackText(_ duration: String) -> String {
        guard let name = store.me?.name else { return String(localized: "Handed back after \(duration)") }
        return String(localized: "Handed back by \(name) after \(duration)")
    }

    /// The desktop's own shape once it shows; 16:10 until then.
    private var ratio: CGFloat {
        guard let size = live?.screenSize, size.width > 0, size.height > 0 else { return 16 / 10 }
        return size.width / size.height
    }

    private var screen: some View {
        ZStack {
            Color.black
            if let live {
                DesktopCanvas(desktop: live).allowsHitTesting(false)
                switch live.phase {
                case .live: EmptyView()
                case .connecting: ProgressView().tint(.white)
                case .failed(let message):
                    VStack(spacing: 10) {
                        Text(message).font(Theme.Text.caption).multilineTextAlignment(.center)
                        Button { live.retry() } label: { Text("Try again").foregroundStyle(Theme.surface) }
                            .buttonStyle(.borderedProminent)
                            .tint(Theme.brand)
                            .controlSize(.small)
                    }
                    .foregroundStyle(.white.opacity(0.8))
                    .padding(16)
                    .environment(\.colorScheme, .dark)
                }
            }
        }
        .aspectRatio(ratio, contentMode: .fit)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("computer.live")
    }
}
