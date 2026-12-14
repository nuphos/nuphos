import SwiftUI

/// A full-height scroll target keeps Crown and swipe scrolling native, while
/// the fixed indicator uses the entire display, including the clock inset.
struct BotPicker: View {
    let items: [LiveTarget]
    let more: UUID?
    @Binding var position: Int
    let reduceMotion: Bool
    let checking: Bool
    let choose: (LiveTarget) -> Void
    let loadMore: (UUID) -> Void

    /// The phone-made group thumbnail for a roster entry, if cached.
    var photo: (LiveTarget) -> Data? = { _ in nil }
    var section: PickerSection = .bots

    private var contentCount: Int { items.count + (more == nil ? 0 : 1) }
    // An empty roster still shows one page, so the message has somewhere to live.
    private var pageCount: Int { max(contentCount, 1) }

    private var currentPage: Binding<Int?> {
        Binding(get: { position }, set: { value in
            if let value, (0..<pageCount).contains(value) { position = value }
        })
    }

    var body: some View {
        GeometryReader { viewport in
            ScrollViewReader { proxy in
                ScrollView(.vertical) {
                    // Lay out complete pages at the viewport's measured height.
                    // Estimating lazy heights can restore the wrong portrait.
                    VStack(spacing: 0) {
                        ForEach(0..<pageCount, id: \.self) { index in
                            page(at: index, size: viewport.size)
                                .frame(width: viewport.size.width, height: viewport.size.height)
                                // Tie the effect to the scroll itself. A stationary page has no animation.
                                .scrollTransition(reduceMotion || pageCount == 1 ? .identity : .interactive,
                                                  axis: .vertical) { page, phase in
                                    let distance = abs(phase.value)
                                    return page.scaleEffect(1 - 0.10 * distance)
                                        .opacity(1 - 0.36 * distance)
                                }
                                .id(index)
                        }
                    }
                    .scrollTargetLayout()
                }
                .contentMargins(.vertical, 0, for: .scrollContent)
                .scrollDisabled(checking)
                .disabled(checking)
                .scrollIndicators(.hidden)
                .scrollTargetBehavior(.paging)
                .scrollPosition(id: currentPage, anchor: .center)
                // A swipe on a single portrait must still cancel the button press.
                .scrollBounceBehavior(.always, axes: .vertical)
                .onAppear {
                    // Restore explicitly when coming back from a chat. The initial value
                    // of the scroll binding alone can leave the first page on screen.
                    if position > 0 { proxy.scrollTo(position, anchor: .top) }
                }
            }
            .overlay(alignment: .leading) {
                if pageCount > 1 {
                    BotPageDots(count: pageCount, position: position, hasMore: more != nil)
                        .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: position)
                        .padding(.leading, 6)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
            }
        }
    }

    @ViewBuilder private func page(at index: Int, size: CGSize) -> some View {
        if items.indices.contains(index) {
            portrait(items[index], index: index, size: size)
        } else if contentCount == 0 {
            VStack(spacing: 10) {
                Image(systemName: section.icon).font(.system(size: 43, weight: .medium))
                Text(verbatim: section == .groups ? "目前沒有群組聊天" : "目前沒有 Bot 私聊")
                    .font(.system(size: 13)).foregroundStyle(Ink.secondary)
            }
            .padding(.top, 14).padding(.horizontal, 11)
            .frame(maxWidth: .infinity, minHeight: 80)
            .accessibilityElement(children: .combine)
        } else if let cursor = more {
            Button { if !checking && index == position { loadMore(cursor) } } label: {
                HStack(spacing: 4) {
                    if checking { WristProgress() } else { Image(systemName: "ellipsis.circle") }
                    Text(section == .groups ? "更多群組聊天" : "更多 Bot")
                }
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(Rectangle())
            }
        }
    }

    private func portrait(_ item: LiveTarget, index: Int, size: CGSize) -> some View {
        // The size follows the width only. The pager keeps a strip for its page dots, so the
        // height differs by device and with or without the pager, and the portrait must not.
        let side = min(size.width * 0.47, 130)
        let busy = checking && index == position
        return Button { if !checking && position == index { choose(item) } } label: {
            VStack(spacing: 5) {
                if item.isGroup {
                    GroupFace(target: item, photo: photo(item), size: side)
                } else {
                    RealFace(target: item, size: side)
                }
                HStack(spacing: 4) {
                    Text(verbatim: item.name).lineLimit(2).minimumScaleFactor(0.74)
                        .multilineTextAlignment(.center)
                    Group {
                        if busy {
                            WristProgress().scaleEffect(0.78)
                        } else {
                            Image(systemName: "chevron.right")
                                .font(.system(size: 11, weight: .semibold)).foregroundStyle(Ink.muted)
                        }
                    }
                    .frame(width: 14, height: 16)
                    .accessibilityHidden(true)
                }
                .font(.system(size: 16, weight: .semibold))
                // Reserve both lines so shorter names do not shift the portrait.
                .frame(height: 40, alignment: .top)
            }
            .padding(.top, 10)
            .frame(maxWidth: .infinity).contentShape(Rectangle())
        }
        .padding(.horizontal, 16)
        .accessibilityLabel(Text(verbatim: (item.isGroup ? "群組，" : "") + item.name))
        .accessibilityValue(Text(verbatim: busy ? "載入中" : more == nil
            ? (item.isGroup ? "第 \(index + 1) 組，共 \(items.count) 組" : "第 \(index + 1) 位，共 \(items.count) 位")
            : "第 \(index + 1) \(item.isGroup ? "組" : "位")，還有更多"))
    }
}

private struct BotPageDots: View {
    let count, position: Int
    let hasMore: Bool

    var body: some View {
        // Keep the current page visible for larger rosters. Small end dots
        // indicate that the window continues, and ellipsis is a load action.
        let visible = min(count, 7)
        let start = min(max(0, position - visible / 2), count - visible)
        VStack(spacing: 4) {
            ForEach(0..<visible, id: \.self) { slot in
                let page = start + slot
                let active = page == position
                let edge = (slot == 0 && start > 0) || (slot == visible - 1 && page < count - 1)
                let diameter: CGFloat = active ? 6 : (edge ? 2.5 : 4)
                Group {
                    if hasMore && page == count - 1 {
                        Image(systemName: "ellipsis").font(.system(size: 7, weight: .bold))
                    } else {
                        Circle().frame(width: diameter, height: diameter)
                    }
                }
                .frame(width: 6, height: 6)
                .foregroundStyle(Ink.text.opacity(active ? 1 : 0.40))
            }
        }
    }
}

/// A group's own picture when the phone sent one, else its initial. The small
/// badge marks it as a group either way.
private struct GroupFace: View {
    let target: LiveTarget
    let photo: Data?
    let size: CGFloat

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            Group {
                #if canImport(UIKit)
                if let photo, let image = UIImage(data: photo) {
                    Image(uiImage: image).resizable().scaledToFill()
                } else { initial }
                #else
                initial
                #endif
            }
            .frame(width: size, height: size).background(Ink.sunken).clipShape(Circle())
            Image(systemName: "person.3.fill").font(.system(size: size * 0.17, weight: .semibold))
                .foregroundStyle(Ink.canvas).padding(size * 0.06)
                .frame(minWidth: size * 0.34, minHeight: size * 0.28)
                .background(Ink.text, in: Capsule())
        }
        .frame(width: size, height: size).accessibilityIdentifier("portrait-face")
    }

    private var initial: some View {
        Text(verbatim: String(target.name.prefix(1))).font(.system(size: size * 0.46, weight: .medium))
            .foregroundStyle(Ink.text).frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

private struct RealFace: View {
    let target: LiveTarget
    let size: CGFloat

    var body: some View {
        Group {
            if let avatar = target.avatar, LiveTarget.bundled.contains(avatar) {
                Image("bot-avatar-" + avatar).resizable().scaledToFit()
            } else {
                Text(verbatim: String(target.name.prefix(1)))
                    .font(.system(size: size * 0.50, weight: .medium))
                    .foregroundStyle(Ink.text)
            }
        }
        .frame(width: size, height: size).accessibilityIdentifier("portrait-face")
    }
}

/// The outer horizontal pages. Each page keeps its own vertical portraits, so
/// a later Inbox page is one more entry in `sections`.
struct PickerPages<Page: View>: View {
    let sections: [PickerSection]
    @Binding var selection: PickerSection
    @ViewBuilder let content: (PickerSection) -> Page

    var body: some View {
        // With group chats off there is nothing to swipe to, so skip the pager.
        if sections.count == 1, let only = sections.first {
            content(only)
        } else {
            pager
        }
    }

    private var pager: some View {
        TabView(selection: $selection) {
            ForEach(Array(sections.enumerated()), id: \.element) { index, section in
                content(section)
                    .tag(section)
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel(Text(verbatim: section.title))
                    .accessibilityValue(Text(verbatim: "第 \(index + 1) 頁，共 \(sections.count) 頁"))
                    .accessibilityIdentifier("page-" + section.rawValue)
            }
        }
        .tabViewStyle(.page(indexDisplayMode: .automatic))
        // When the offered pages change, the pager must start again from `selection`.
        // Left alone, it moves to the neighbour of a page that went away and writes
        // that back over the page the model chose.
        .id(sections.map(\.rawValue))
    }
}
