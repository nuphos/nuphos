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
    var facePhoto: (String) -> Data? = { _ in nil }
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
                // Align to the pages themselves. `.paging` steps by the scroll view's own height, which is the
                // whole screen minus half of the bottom inset, so a restored page drifted up by half the
                // page-dots strip for every page, in the pager.
                .scrollTargetBehavior(.viewAligned(limitBehavior: .always))
                .scrollPosition(id: currentPage, anchor: .center)
                // A swipe on a single portrait must still cancel the button press.
                .scrollBounceBehavior(.always, axes: .vertical)
                .onAppear {
                    // Restore explicitly when coming back from a chat. The initial value
                    // of the scroll binding alone can leave the first page on screen.
                    if position > 0 { proxy.scrollTo(position, anchor: .top) }
                }
            }
            // The scroll view runs under the title row and the dots strip. Keep the neighbouring pages out of them.
            .clipped()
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
                SectionIcon(section: section, size: 43)
                Text(verbatim: section == .groups ? String(localized: "No group chats yet") : String(localized: "No Bot chats yet"))
                    .font(.system(size: 13)).foregroundStyle(Ink.secondary)
            }
            .padding(.top, 14).padding(.horizontal, 11)
            .frame(maxWidth: .infinity, minHeight: 80)
            .accessibilityElement(children: .combine)
        } else if let cursor = more {
            Button { if !checking && index == position { loadMore(cursor) } } label: {
                HStack(spacing: 4) {
                    if checking { WristProgress() } else { Image(systemName: "ellipsis.circle") }
                    Text(section == .groups ? String(localized: "More group chats") : String(localized: "More Bots"))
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
                    GroupFace(target: item, photo: photo(item), facePhoto: facePhoto, size: side)
                } else {
                    RealFace(target: item, size: side)
                }
                // The name is always centered under the portrait, whatever its length. The chevron
                // is fixed at the top trailing corner, so neither moves with the name.
                ZStack(alignment: .topTrailing) {
                    Text(verbatim: item.name).lineLimit(2).minimumScaleFactor(0.74)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 16).frame(maxWidth: .infinity)
                        .accessibilityIdentifier("portrait-name")
                    Group {
                        if busy {
                            WristProgress().scaleEffect(0.78)
                        } else {
                            Image(systemName: "chevron.right")
                                .font(.system(size: 11, weight: .semibold)).foregroundStyle(Ink.muted)
                        }
                    }
                    .frame(width: 14, height: 19)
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
        .accessibilityLabel(Text(verbatim: item.isGroup ? String(localized: "Group, \(item.name)") : item.name))
        .accessibilityValue(Text(verbatim: busy ? String(localized: "Loading") : more == nil
            ? (item.isGroup ? String(localized: "Group \(index + 1) of \(items.count)") : String(localized: "Bot \(index + 1) of \(items.count)"))
            : (item.isGroup ? String(localized: "Group \(index + 1), more below") : String(localized: "Bot \(index + 1), more below"))))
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

/// A section's Desktop sidebar icon, drawn as a template so it takes the text colour.
struct SectionIcon: View {
    let section: PickerSection
    let size: CGFloat
    var body: some View {
        Image(section.icon).renderingMode(.template).resizable().scaledToFit()
            .frame(width: size, height: size).accessibilityHidden(true)
    }
}

/// A group's icon by the Desktop rule (see `GroupIcon`): its own picture, else
/// its members' faces, else its initial. The small badge marks it as a group
/// except where the faces cluster, which already reads as one.
private struct GroupFace: View {
    let target: LiveTarget
    let photo: Data?
    var facePhoto: (String) -> Data? = { _ in nil }
    let size: CGFloat

    private var icon: GroupIcon { GroupIcon.choose(hasPhoto: photo.flatMap { UIImage(data: $0) } != nil, members: target.members) }

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            content.frame(width: size, height: size)
            if case .cluster = icon {} else {
                Image(systemName: "person.3.fill").font(.system(size: size * 0.17, weight: .semibold))
                    .foregroundStyle(Ink.canvas).padding(size * 0.06)
                    .frame(minWidth: size * 0.34, minHeight: size * 0.28)
                    .background(Ink.text, in: Capsule())
            }
        }
        .frame(width: size, height: size).accessibilityIdentifier("portrait-face")
    }

    @ViewBuilder private var content: some View {
        switch icon {
        case .photo:
            #if canImport(UIKit)
            if let photo, let image = UIImage(data: photo) {
                Image(uiImage: image).resizable().scaledToFill()
                    .frame(width: size, height: size).clipShape(Circle())
            }
            #endif
        case .single(let face):
            MemberFace(face: face, photo: face.photoTag.flatMap(facePhoto), size: size)
        case .cluster(let faces):
            let scale = size / 36
            ZStack(alignment: .topLeading) {
                ForEach(Array(faces.enumerated()), id: \.offset) { index, face in
                    let slot = GroupIcon.slots[index]
                    // Each face is ringed by what lies behind the icon: the ring
                    // cuts the faces beneath it out rather than painting a colour.
                    Circle().frame(width: (slot.size + 4) * scale, height: (slot.size + 4) * scale)
                        .offset(x: (slot.x - 2) * scale, y: (slot.y - 2) * scale)
                        .blendMode(.destinationOut)
                    MemberFace(face: face, photo: face.photoTag.flatMap(facePhoto), size: slot.size * scale)
                        .offset(x: slot.x * scale, y: slot.y * scale)
                }
            }
            .frame(width: size, height: size, alignment: .topLeading).compositingGroup()
        case .initial:
            Text(verbatim: String(target.name.prefix(1))).font(.system(size: size * 0.46, weight: .medium))
                .foregroundStyle(Ink.text).frame(width: size, height: size).background(Ink.sunken).clipShape(Circle())
        }
    }
}

/// One member: a Bot's built-in face on its tint, a person's picture when the
/// phone sent one, else their initials on violet.
private struct MemberFace: View {
    let face: LiveFace
    let photo: Data?
    let size: CGFloat

    var body: some View {
        Group {
            if let avatar = face.avatar, LiveTarget.bundled.contains(avatar) {
                Image("bot-avatar-" + avatar).resizable().scaledToFit().frame(width: size / 1.18, height: size / 1.18)
                    .frame(width: size, height: size).background(Color(hex: face.tintHex))
            } else if let photo, let image = UIImage(data: photo) {
                Image(uiImage: image).resizable().scaledToFill().frame(width: size, height: size)
            } else if face.photoTag == nil, face.tint != nil || face.avatar != nil {
                // A Bot whose face this build does not ship.
                Text(verbatim: String(face.name.prefix(1))).font(.system(size: size * 0.5, weight: .medium))
                    .foregroundStyle(Color.black.opacity(0.7)).frame(width: size, height: size).background(Color(hex: face.tintHex))
            } else {
                Text(verbatim: face.initials).font(.system(size: size * 0.36, weight: .semibold, design: .rounded))
                    .foregroundStyle(.white).frame(width: size, height: size)
                    .background(LinearGradient(colors: [Color(hex: 0x8B5CF6), Color(hex: 0x6D28D9)],
                                               startPoint: .topLeading, endPoint: .bottomTrailing))
            }
        }
        .frame(width: size, height: size).clipShape(Circle())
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
/// The title row of a page: left of the clock, 35 pt high like the Inbox header. Like it, the row
/// drops the icon and then the type size before a long title would reach the clock.
struct PageTitle: View {
    let section: PickerSection

    var body: some View {
        ViewThatFits(in: .horizontal) {
            row(icon: true, size: 14)
            row(icon: false, size: 14)
            row(icon: false, size: 12)
            row(icon: false, size: 12, shrinks: true)
        }
        .padding(.leading, 10).padding(.trailing, 63)
        .frame(maxWidth: .infinity, minHeight: 35, alignment: .leading)
        .background(Ink.canvas)
    }

    private func row(icon: Bool, size: CGFloat, shrinks: Bool = false) -> some View {
        HStack(spacing: 5) {
            if icon { SectionIcon(section: section, size: 16) }
            Text(verbatim: section.title).font(.system(size: size, weight: .semibold))
                .lineLimit(1).minimumScaleFactor(shrinks ? 0.6 : 1).fixedSize(horizontal: !shrinks, vertical: false)
                .accessibilityIdentifier("page-title-" + section.rawValue)
            Spacer(minLength: 0)
        }
    }
}

struct PickerPages<Page: View>: View {
    let sections: [PickerSection]
    @Binding var selection: PickerSection
    @ViewBuilder let content: (PickerSection) -> Page

    var body: some View {
        // With group chats off there is nothing to swipe to, so skip the pager.
        if sections.count == 1, let only = sections.first {
            titled(only)
        } else {
            pager
        }
    }

    /// The Inbox draws its own header, with the count. The other pages get the same 35 pt title
    /// row above the portraits, so every page title sits at the same place under the clock.
    @ViewBuilder private func titled(_ section: PickerSection) -> some View {
        if section == .inbox {
            content(section)
        } else {
            VStack(spacing: 0) {
                PageTitle(section: section)
                content(section)
            }
        }
    }

    private var pager: some View {
        TabView(selection: $selection) {
            ForEach(Array(sections.enumerated()), id: \.element) { index, section in
                titled(section)
                    // The pager keeps its pages out of the top safe area and 2 pt in from the
                    // sides, which pushed a page title 40 pt below the clock. Pages reach the
                    // screen edge here, as they do without the pager.
                    .ignoresSafeArea(.container, edges: [.top, .horizontal])
                    .tag(section)
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel(Text(verbatim: section.title))
                    .accessibilityValue(Text(verbatim: String(localized: "Page \(index + 1) of \(sections.count)")))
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

private extension Color {
    init(hex: UInt32) {
        self.init(.sRGB, red: Double(hex >> 16) / 255, green: Double((hex >> 8) & 255) / 255, blue: Double(hex & 255) / 255)
    }
}
