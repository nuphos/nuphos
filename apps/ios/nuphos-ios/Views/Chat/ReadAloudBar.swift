import SwiftUI

/// The capsule at the top of a conversation while one of its replies is read
/// aloud: pause or resume, and stop. Styled like the reaction notice above it.
struct ReadAloudBar: View {
    let reader: ReadAloud

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "speaker.wave.2.fill")
                .font(.subheadline)
                .foregroundStyle(Theme.link)
                .symbolEffect(.variableColor.iterative, isActive: reader.state == .speaking)
                .accessibilityHidden(true)
            Text(reader.state == .paused ? "Paused" : "Reading aloud")
                .font(Theme.Text.label.weight(.semibold))
                .foregroundStyle(Theme.heading)
                .lineLimit(1)
                .accessibilityIdentifier("read-aloud.status")
            Button {
                reader.state == .paused ? reader.resume() : reader.pause()
            } label: {
                Image(systemName: reader.state == .paused ? "play.fill" : "pause.fill")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Theme.heading)
                    .frame(width: 32, height: 32)
                    .background(Theme.muted.opacity(0.2), in: Circle())
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(reader.state == .paused ? "Resume reading" : "Pause reading")
            .accessibilityIdentifier("read-aloud.pause")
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
