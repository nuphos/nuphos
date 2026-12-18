import SwiftUI

/// The capsule at the top of a conversation while one of its replies is read
/// aloud: the stop control, wherever the reply has scrolled to. Reading starts
/// from the reply's long-press menu; nothing shows under replies.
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
