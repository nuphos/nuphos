import SwiftUI

/// The capsule at the top of a conversation while one of its replies is read
/// aloud, so it can be stopped after scrolling away from that reply.
/// Styled like the reaction notice above it.
struct ReadAloudBar: View {
    let reader: ReadAloud

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "speaker.wave.2.fill")
                .font(.subheadline)
                .foregroundStyle(Theme.link)
                .symbolEffect(.variableColor.iterative, isActive: reader.state == .speaking)
                .accessibilityHidden(true)
            Text("Reading aloud")
                .font(Theme.Text.label.weight(.semibold))
                .foregroundStyle(Theme.heading)
                .lineLimit(1)
                .accessibilityIdentifier("read-aloud.status")
            Button {
                reader.stop()
            } label: {
                Image(systemName: "stop.fill")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Theme.heading)
                    .frame(width: 32, height: 32)
                    .background(Theme.muted.opacity(0.2), in: Circle())
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Stop reading")
            .accessibilityIdentifier("read-aloud.stop")
        }
        .padding(.leading, 14).padding(.trailing, 6).padding(.vertical, 6)
        .glass(interactive: true, in: Capsule())
        .padding(.horizontal, 16).padding(.top, 8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("read-aloud.bar")
    }
}

/// Under a finished agent reply, as on Desktop: a speaker that reads the reply
/// aloud and, in the same place, a stop while it is being read. It watches the
/// reader itself, since the transcript redraws a row only when the row changes.
struct ReadAloudButton: View {
    var reader = ReadAloud.shared
    let messageId: String
    let action: () -> Void

    var body: some View {
        let reading = reader.isReading(messageId)
        Button(action: action) {
            Group {
                if reading {
                    // A filled stop, as on Desktop and Android: Lucide's square,
                    // filled, so it does not read as a checkbox.
                    RoundedRectangle(cornerRadius: 2, style: .continuous)
                        .frame(width: 13, height: 13)
                        .frame(width: 16, height: 16)
                } else {
                    LucideIcon("volume-2", size: 16)
                }
            }
                .foregroundStyle(reading ? Theme.link : Theme.muted)
                .animation(.easeOut(duration: 0.15), value: reading)
                // A 44-point target that takes only the icon's room in the
                // layout, so the icon lines up with the reply's text.
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, -14)
        .padding(.vertical, -8)
        .accessibilityLabel(reading ? "Stop reading" : "Read aloud")
        .accessibilityIdentifier("read-aloud.button")
    }
}
