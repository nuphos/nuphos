import SwiftUI

/// The sheet's Cancel as the close icon the other toolbar icon buttons use: a round glass
/// button with room to tap, still spoken as "Cancel".
struct CancelToolbarButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) { LucideIcon("x") }
            .accessibilityLabel("Cancel")
    }
}
