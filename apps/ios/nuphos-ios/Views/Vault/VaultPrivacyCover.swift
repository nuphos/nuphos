import SwiftUI

/// Hides a Vault screen while the app is not in front or the screen is being recorded or
/// mirrored: iOS cannot block a screenshot, but the app switcher and a recording see only this.
private struct VaultPrivacyCover: ViewModifier {
    @Environment(\.scenePhase) private var scenePhase
    @State private var capturing = UIScreen.main.isCaptured

    func body(content: Content) -> some View {
        content
            .onReceive(NotificationCenter.default.publisher(for: UIScreen.capturedDidChangeNotification)) { _ in
                capturing = UIScreen.main.isCaptured
            }
            .overlay {
                if scenePhase != .active || capturing {
                    ZStack {
                        Theme.canvas
                        LucideIcon("lock").foregroundStyle(Theme.muted).scaleEffect(1.6)
                    }
                    .ignoresSafeArea()
                }
            }
    }
}

extension View {
    func vaultPrivacyCover() -> some View { modifier(VaultPrivacyCover()) }
}
