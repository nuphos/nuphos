import SwiftUI

/// Voice input refused for want of a subscription (`402 subscription_required`), asked before
/// recording and again when a take is sent. No price, purchase or link: a plan is chosen in
/// Nuphos on a computer, as for a Box (`NewBoxView`).
struct VoiceSubscriptionSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var height: CGFloat = 360
    @State private var inset: CGFloat = 0

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                LucideIcon("mic")
                    .font(.system(size: 28, weight: .medium))
                    .foregroundStyle(Theme.heading)
                    .frame(width: 64, height: 64)
                    .background(Theme.sunken, in: Circle())
                    .accessibilityHidden(true)
                VStack(spacing: 8) {
                    Text("Voice input needs a subscription")
                        .font(.title3.weight(.semibold))
                        .foregroundStyle(Theme.heading)
                        .accessibilityAddTraits(.isHeader)
                    Text("Voice input turns what you say into text. It's included with a Nuphos subscription.")
                        .foregroundStyle(Theme.body)
                    Text("Your team doesn't have a subscription yet.")
                        .foregroundStyle(Theme.body)
                    Text("Choose a plan in Nuphos on your computer.")
                        .font(.subheadline)
                        .foregroundStyle(Theme.muted)
                        .padding(.top, 4)
                }
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                Button { dismiss() } label: { Text("OK").frame(maxWidth: .infinity) }
                    .buttonStyle(DesignPrimaryButtonStyle(minimumHeight: 50))
                    .accessibilityIdentifier("voice-subscription-ok")
            }
            // A readable line on iPad, where the sheet is wider.
            .frame(maxWidth: 420)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 24).padding(.top, 32).padding(.bottom, 12)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(Theme.canvas)
        .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.bottom } action: { inset = $0 }
        // As tall as what it shows; larger text scrolls.
        .presentationDetents([.height(height + inset), .large])
        .presentationDragIndicator(.visible)
    }
}
