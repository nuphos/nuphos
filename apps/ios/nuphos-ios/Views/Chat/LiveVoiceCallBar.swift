import SwiftUI

/// Compact native call bar anchored at the bottom of a 1:1 Bot chat while a live voice call is open.
/// Call-period messages stay collapsed above until the call ends, while open questions remain answerable.
struct LiveVoiceCallBar: View {
    let session: LiveVoiceSession
    let faces: [ChatFace]

    private var statusTitle: LocalizedStringKey {
        switch session.phase {
        case .connecting:
            return "Connecting…"
        case .reconnecting:
            return "Reconnecting…"
        case .listening, .thinking, .speaking, .ended:
            if session.isMuted { return "Muted" }
            switch session.phase {
            case .speaking: return "Speaking"
            case .thinking: return "Thinking…"
            default: return "Listening"
            }
        }
    }

    private var statusDetail: String {
        switch session.phase {
        case .connecting:
            return String(localized: "Calling \(session.botName)")
        case .reconnecting:
            return String(localized: "Your call is still open")
        case .listening, .thinking, .speaking:
            if session.isMuted {
                return String(localized: "Mic is off · call still open")
            }
            switch session.phase {
            case .speaking:
                return String(localized: "Speak to interrupt")
            case .thinking:
                if let text = session.activeRequestText, !text.isEmpty {
                    return text
                }
                return String(localized: "\(session.botName) is working in the chat")
            default:
                return String(localized: "Talking with \(session.botName)")
            }
        case .ended:
            return ""
        }
    }

    private var statusDotColor: Color {
        switch session.phase {
        case .connecting, .reconnecting:
            return Theme.warning
        case .listening, .thinking, .speaking:
            if session.isMuted { return Theme.muted }
            return session.phase == .thinking ? Theme.link : Theme.success
        case .ended:
            return Theme.muted
        }
    }

    var body: some View {
        HStack(spacing: 12) {
            ChatIcon(faces: faces, title: session.botName, size: 36)

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(statusDotColor)
                        .frame(width: 7, height: 7)
                        .accessibilityHidden(true)

                    Text(statusTitle)
                        .font(Theme.Text.label.weight(.semibold))
                        .foregroundStyle(session.phase == .reconnecting ? Theme.warning : Theme.heading)
                        .lineLimit(1)
                        .accessibilityIdentifier("live-voice.status")

                    if let startedAt = session.startedAt {
                        Text(startedAt, style: .timer)
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(Theme.muted)
                            .fixedSize()
                    }
                }

                if !statusDetail.isEmpty {
                    Text(statusDetail)
                        .font(.caption)
                        .foregroundStyle(Theme.muted)
                        .lineLimit(1)
                        .accessibilityIdentifier("live-voice.detail")
                }
            }

            Spacer(minLength: 4)

            Button {
                session.toggleMute()
            } label: {
                Image(systemName: session.isMuted ? "mic.slash.fill" : "mic.fill")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(session.isMuted ? Theme.chatCanvas : Theme.heading)
                    .frame(width: 40, height: 40)
                    .background(
                        session.isMuted ? Theme.heading : Theme.muted.opacity(0.2),
                        in: Circle()
                    )
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(session.isMuted ? "Unmute microphone" : "Mute microphone")
            .accessibilityIdentifier("live-voice.mute")

            Button {
                session.end(reason: .user)
            } label: {
                Image(systemName: "phone.down.fill")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 40, height: 40)
                    .background(Color.red, in: Circle())
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("End voice call")
            .accessibilityIdentifier("live-voice.end")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .glass(interactive: true, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("live-voice.bar")
    }
}

/// Dismissible banner shown above the composer when a live voice call ends with an error or limit.
struct LiveVoiceNoticeBar: View {
    let reason: LiveVoiceSession.EndReason
    let dismiss: () -> Void

    private var message: String {
        switch reason {
        case .minutes:
            return String(localized: "This month's voice minutes are used up.")
        case .limit:
            return String(localized: "This call reached its maximum length.")
        case .microphoneDenied:
            return String(localized: "Allow microphone access for Nuphos in Settings to start a voice call.")
        case .botUnavailable:
            return String(localized: "This Bot can't answer calls right now.")
        case .failed(let text):
            return text.isEmpty ? String(localized: "The voice call couldn't be connected. Try again.") : text
        case .user, .subscriptionRequired:
            return ""
        }
    }

    private var iconName: String {
        switch reason {
        case .minutes, .limit: return "clock.fill"
        case .microphoneDenied: return "mic.slash.fill"
        default: return "exclamationmark.triangle.fill"
        }
    }

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: iconName)
                .font(.subheadline)
                .foregroundStyle(Theme.warning)
                .accessibilityHidden(true)

            Text(message)
                .font(.caption)
                .foregroundStyle(Theme.heading)
                .fixedSize(horizontal: false, vertical: true)

            Spacer(minLength: 4)

            #if os(iOS) && !NUPHOS_SHARE_EXTENSION
            if reason == .microphoneDenied, let url = URL(string: UIApplication.openSettingsURLString) {
                Button("Open Settings") {
                    UIApplication.shared.open(url)
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.link)
                .buttonStyle(.plain)
                .accessibilityIdentifier("live-voice.notice.settings")
            }
            #endif

            Button(action: dismiss) {
                LucideIcon("x")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(Theme.muted)
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss voice notice")
            .accessibilityIdentifier("live-voice.notice.dismiss")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(Theme.outline, lineWidth: 1)
        )
        .padding(.horizontal, 16)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("live-voice.notice")
    }
}
