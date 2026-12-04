import ActivityKit
import SwiftUI
import WidgetKit

@main
struct NuphosWidgets: WidgetBundle {
    var body: some Widget {
        TurnActivityWidget()
        BotWidget()
        BotsWidget()
    }
}

/// One card for every running conversation (`TurnCard`). A row opens its
/// conversation; anywhere else opens the conversation list.
struct TurnActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TurnActivityAttributes.self) { context in
            TurnActivityContent(card: context.state)
                .activityBackgroundTint(.black)
                .activitySystemActionForegroundColor(.white)
                .widgetURL(SessionLink.conversations)
        } dynamicIsland: { context in
            // Nothing sits in the trailing region: it runs into the island's
            // rounded corner and clipped the status there.
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    TurnCardMark(size: 22, icon: context.state.icon).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    TurnIslandExpanded(card: context.state)
                }
            } compactLeading: {
                TurnCardMark(size: 18, icon: context.state.icon)
            } compactTrailing: {
                TurnCardCount(card: context.state)
            } minimal: {
                TurnCardCount(card: context.state)
            }
            .keylineTint(context.state.needsYou > 0 ? .orange : nil)
            .widgetURL(SessionLink.conversations)
        }
        // Without its own small layout, Apple Watch draws the compact Dynamic
        // Island views instead (#5464).
        .supplementalActivityFamilies([.small, .medium])
    }
}

/// The Lock Screen card, or its small version on Apple Watch.
private struct TurnActivityContent: View {
    let card: TurnActivityAttributes.ContentState
    @Environment(\.activityFamily) private var family

    var body: some View {
        switch family {
        case .small: TurnSmallCard(card: card)
        default: TurnCard(card: card)
        }
    }
}
