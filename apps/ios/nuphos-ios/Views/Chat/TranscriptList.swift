#if os(iOS)
import ChatLayout
import SwiftUI
import UIKit

/// SwiftUI owns the message views; one collection-view controller owns layout
/// and scroll intent. Geometry observations never issue scroll commands.
struct TranscriptList: UIViewControllerRepresentable {
    let rows: [ChatRow]
    let submittedRowID: String?
    let sessionID: String
    /// Docked on the keyboard layout guide, under the transcript.
    let composer: AnyView
    /// Centered where the rows go while there are none to show.
    let placeholder: AnyView
    /// New rows fade in at their final position. Existing rows make room.
    /// When disabled, only the submitted row fades in.
    var animatesArrivals = false
    /// Rows run on under the floating header and blur out there, as under
    /// any iOS 26 bar, instead of fading into a canvas band.
    var softTopEdge = false
    /// Scrolls to a row, such as the post a reply quotes.
    var jump: TranscriptJump? = nil
    /// Told once when the end is on screen, after any jump; nil when nobody waits for it.
    var onEnd: (() -> Void)? = nil
    /// What swiping a row right does, as replying in Messages; nil for a row that can't be swiped.
    var swipeAction: ((ChatRow) -> (() -> Void)?)? = nil
    /// Room kept under the bar for something floating there, such as the read-aloud capsule.
    var topInset: CGFloat = 0
    let rowContent: (ChatRow) -> AnyView

    func makeUIViewController(context: Context) -> TranscriptController {
        TranscriptController()
    }

    func updateUIViewController(_ controller: TranscriptController, context: Context) {
        controller.setComposer(composer)
        controller.setSoftTopEdge(softTopEdge)
        controller.setTopInset(topInset)
        controller.swipeAction = swipeAction
        controller.placeholder.rootView = placeholder
        controller.update(rows: rows, submittedRowID: submittedRowID,
                          sessionID: sessionID, animatesArrivals: animatesArrivals, content: rowContent)
        controller.scroll(to: jump)
        // After the jump, or the end the transcript is leaving would count.
        controller.reportEnd(to: onEnd)
    }
}

final class TranscriptController: UIViewController, UICollectionViewDelegate, UIGestureRecognizerDelegate, ChatLayoutDelegate {
    private let layout = CollectionViewChatLayout()
    private lazy var collection = TranscriptCollectionView(frame: .zero, collectionViewLayout: layout)
    private var dataSource: ChatLayoutDiffableDataSource<Int, String>!
    private var rows: [ChatRow] = []
    private var byID: [String: ChatRow] = [:]
    private var content: ((ChatRow) -> AnyView)?
    private var sessionID = ""
    private var submittedID: String?
    /// Rows that come in with a transition once their cells exist.
    private var arrivals: Set<String> = []
    /// Whether the reader was at the end where they or the transcript last
    /// came to rest. Read from the position itself, so no event can leave it
    /// stale; layout settling under the reader does not count as moving.
    private var following = true
    private var positioned = false
    private var applying = false
    private var pending: (() -> Void)?
    private var previousSize = CGSize.zero
    /// The transcript's own height last layout: the keyboard changes it, the composer does not.
    private var previousBoundsHeight: CGFloat = 0
    private var previousContentHeight: CGFloat = 0
    private var contentHeight: NSKeyValueObservation?
    private let composer = UIHostingController(rootView: AnyView(EmptyView()))
    let placeholder = UIHostingController(rootView: AnyView(EmptyView()))
    /// Where the composer shows: on the keyboard, as tall as the composer.
    private let composerFrame = UILayoutGuide()
    private lazy var composerHeight = composerFrame.heightAnchor.constraint(equalToConstant: 0)
    private let composerContainer = ComposerContainer()
    private var composerContent = AnyView(EmptyView())
    /// From the header down to the keyboard: the most the composer can take without covering the header.
    private var composerRoom: CGFloat = .infinity
    private let latestButton = UIButton(type: .system)
    private let topFade = CanvasFade()
    private let keyboardFill = UIView()
    var swipeAction: ((ChatRow) -> (() -> Void)?)? {
        didSet { swipe.isEnabled = swipeAction != nil }
    }
    /// One pan for every row, which only begins on a rightward pull: a
    /// vertical drag fails it at once and the transcript scrolls untouched.
    private lazy var swipe = UIPanGestureRecognizer(target: self, action: #selector(swiped(_:)))
    /// A tap on the transcript puts the keyboard away. It only observes: the
    /// touch still reaches links, buttons and selection underneath.
    private lazy var dismissTap: UITapGestureRecognizer = {
        let tap = UITapGestureRecognizer(target: self, action: #selector(dismissKeyboard))
        tap.cancelsTouchesInView = false
        tap.delegate = self
        return tap
    }()
    private var swiping: (cell: TranscriptCell, action: () -> Void)?
    private let swipeFeedback = UIImpactFeedbackGenerator(style: .light)

    private let root = RotationLayoutView()
    override func loadView() { view = root }

    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        // Without a queued animation there is no completion to clear it.
        root.rotating = coordinator.animate(alongsideTransition: nil) { [root] _ in root.rotating = false }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        layout.delegate = self
        layout.settings.estimatedItemSize = CGSize(width: 300, height: 100)
        layout.settings.additionalInsets = UIEdgeInsets(top: 12, left: 0, bottom: 12, right: 0)
        // Hosted rows may resize for disclosure/Markdown changes.
        layout.supportSelfSizingInvalidation = true
        collection.backgroundColor = .clear
        // Plan loads and disclosure toggles change SwiftUI state without a
        // new ChatRow snapshot. Propagate their Auto Layout size changes too.
        collection.selfSizingInvalidation = .enabledIncludingConstraints
        // Such a row, a file card filling in too, changes only the content:
        // laying out again keeps a reader who follows at the end.
        contentHeight = collection.observe(\.contentSize) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.view.setNeedsLayout() }
        }
        collection.alwaysBounceVertical = true
        collection.keyboardDismissMode = .interactive
        // Rows run on to the screen bottom under the glass composer, as in
        // Messages. The system softens the edge instead of a drawn strip.
        if #available(iOS 26, *) { collection.bottomEdgeEffect.style = .soft }
        collection.delegate = self
        collection.accessibilityIdentifier = "chat.transcript"
        collection.register(TranscriptCell.self, forCellWithReuseIdentifier: "row")
        swipe.delegate = self
        swipe.isEnabled = false
        collection.addGestureRecognizer(swipe)
        collection.addGestureRecognizer(dismissTap)
        // Decided on the same touch as the scroll's own pan, so it adds no delay.
        collection.panGestureRecognizer.require(toFail: swipe)
        collection.translatesAutoresizingMaskIntoConstraints = false
        // Under the keyboard the page is this colour, so its rounded corners show the canvas rather
        // than what is behind the page. Its top is the keyboard's, so it has no height while the
        // keyboard is down and never covers the transcript running to the screen's edge.
        keyboardFill.backgroundColor = UIColor(Theme.chatCanvas)
        keyboardFill.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(keyboardFill)
        view.addSubview(collection)
        // The composer rides the keyboard layout guide and the collection runs
        // on under it, inset by its height, so rows are not cut at its top.
        // The composer is glass floating over the rows, which show blurred
        // through it. The nav bar fades the rows out at the top. One keyboard source moves the composer
        // and the collection, inside the keyboard's own animation and
        // interactive drag, and nothing else moves them.
        view.addSubview(topFade)
        // Below the composer rows blur and fade out, so no half line of text
        // runs through the home indicator area. Above the composer the glass
        // stays clear.
        addChild(composer)
        // The composer animates its own height, a paste or a cleared draft.
        // Its host is always the page's height and only slides with the
        // keyboard, so the composer grows and shrinks from its bottom edge and
        // that edge stays on the keyboard in every frame. A host that resized
        // with the keyboard would hand the move to the composer's own
        // animation, which runs ahead of the keyboard and sinks behind it.
        composer.view.backgroundColor = .clear
        // The guide already keeps it clear of the keyboard and home indicator;
        // SwiftUI's own keyboard avoidance would move it a second time.
        composer.safeAreaRegions = []
        composer.view.translatesAutoresizingMaskIntoConstraints = false
        composerContainer.translatesAutoresizingMaskIntoConstraints = false
        composerContainer.addSubview(composer.view)
        view.addSubview(composerContainer)
        view.addLayoutGuide(composerFrame)
        composer.didMove(toParent: self)
        // The guide's top is the screen bottom while the keyboard is down, so
        // rows run to the physical edge under the glass composer (as in
        // Messages) and still follow the keyboard up. The composer itself
        // stays above the home indicator. The collection's automatic safe
        // area inset adds the strip below the composer to its bottom inset.
        view.keyboardLayoutGuide.usesBottomSafeArea = false
        let composerBottom = composerContainer.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor)
        composerBottom.priority = .defaultHigh
        let frameBottom = composerFrame.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor)
        frameBottom.priority = .defaultHigh
        NSLayoutConstraint.activate([
            composerBottom,
            frameBottom,
            composerContainer.bottomAnchor.constraint(lessThanOrEqualTo: view.safeAreaLayoutGuide.bottomAnchor),
            composerFrame.bottomAnchor.constraint(lessThanOrEqualTo: view.safeAreaLayoutGuide.bottomAnchor),
            keyboardFill.topAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            keyboardFill.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            keyboardFill.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            keyboardFill.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            collection.topAnchor.constraint(equalTo: view.topAnchor),
            collection.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            collection.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            collection.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            composerContainer.heightAnchor.constraint(equalTo: view.heightAnchor),
            composerContainer.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            composerContainer.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            composer.view.topAnchor.constraint(equalTo: composerContainer.topAnchor),
            composer.view.bottomAnchor.constraint(equalTo: composerContainer.bottomAnchor),
            composer.view.leadingAnchor.constraint(equalTo: composerContainer.leadingAnchor),
            composer.view.trailingAnchor.constraint(equalTo: composerContainer.trailingAnchor),
            composerHeight,
            topFade.topAnchor.constraint(equalTo: view.topAnchor),
            topFade.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: CanvasFade.fade),
            topFade.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            topFade.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        addChild(placeholder)
        placeholder.view.backgroundColor = .clear
        placeholder.safeAreaRegions = []
        collection.backgroundView = placeholder.view
        placeholder.didMove(toParent: self)
        #if DEBUG
        if CommandLine.arguments.contains("-composer-keyboard-probe") { probeComposerOnKeyboard() }
        #endif
        dataSource = ChatLayoutDiffableDataSource(collectionView: collection) { [weak self] collection, path, id in
            guard let self, let row = self.byID[id], let content = self.content else { return nil }
            let cell = collection.dequeueReusableCell(withReuseIdentifier: "row", for: path) as! TranscriptCell
            cell.configure(AnyView(content(row)
                .environment(\.transcriptReadingInteraction, { [weak self] in
                    self?.following = false
                    self?.layout.keepContentOffsetAtBottomOnBatchUpdates = false
                })
                .fixedSize(horizontal: false, vertical: true).id(id)), parent: self)
            return cell
        }
        var config = UIButton.Configuration.filled()
        config.image = UIImage(named: "lucide-arrow-down")
        config.cornerStyle = .capsule
        config.baseBackgroundColor = .secondarySystemBackground
        config.baseForegroundColor = .label
        latestButton.configuration = config
        latestButton.accessibilityLabel = "Scroll to latest message"
        latestButton.accessibilityIdentifier = "chat.latest"
        latestButton.addTarget(self, action: #selector(showLatest), for: .touchUpInside)
        latestButton.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(latestButton)
        NSLayoutConstraint.activate([
            latestButton.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -16),
            latestButton.bottomAnchor.constraint(equalTo: composerFrame.topAnchor, constant: -12),
        ])
        latestButton.isHidden = true
    }

    /// Keeps the rows clear of something floating under the bar. A reader at the
    /// top stays at the top, so the first row moves down instead of under it.
    func setTopInset(_ inset: CGFloat) {
        loadViewIfNeeded()
        let delta = inset - collection.contentInset.top
        guard delta != 0 else { return }
        let atTop = collection.contentOffset.y <= -collection.adjustedContentInset.top + 1
        collection.contentInset.top = inset
        collection.verticalScrollIndicatorInsets.top = inset
        if atTop { collection.contentOffset.y = -collection.adjustedContentInset.top }
    }

    func setSoftTopEdge(_ soft: Bool) {
        guard #available(iOS 26, *) else { return }
        topFade.isHidden = soft
        collection.topEdgeEffect.style = soft ? .soft : .automatic
    }

    func update(rows transcript: [ChatRow], submittedRowID: String?, sessionID: String, animatesArrivals: Bool = false,
                content: @escaping (ChatRow) -> AnyView) {
        loadViewIfNeeded()
        let sameSession = self.sessionID == sessionID
        self.content = content
        self.sessionID = sessionID
        guard !applying, !collection.isDragging, !collection.isDecelerating else {
            pending = { [weak self] in
                self?.update(rows: transcript, submittedRowID: submittedRowID, sessionID: sessionID,
                             animatesArrivals: animatesArrivals, content: content)
            }
            return
        }
        // A diffable snapshot traps on a repeated ID, and the transcript can
        // briefly hold one message twice while a send reconciles with the
        // server. Show the first; the next update carries the settled copy.
        var seen = Set<String>()
        let incoming = transcript.filter { seen.insert($0.id).inserted }
        let sent = submittedRowID != nil && submittedRowID != submittedID
        guard rows != incoming || sent else { return }
        let old = byID
        let updated = Dictionary(uniqueKeysWithValues: incoming.map { ($0.id, $0) })
        let anchor = readingAnchor(keeping: updated)
        // Decided before the change: applying it moves the offset itself.
        let follow = !positioned || following
        // Only rows that are new to an open transcript move: never a first
        // read, another conversation, or a refresh that changed nothing on screen.
        let moves = animatesArrivals && sameSession && positioned && !old.isEmpty
        let before = moves ? onScreen() : [:]
        let leaving = moves ? departing(keeping: updated) : []
        if moves { arrivals.formUnion(incoming.map(\.id).filter { old[$0] == nil }) }
        var snapshot = NSDiffableDataSourceSnapshot<Int, String>()
        snapshot.appendSections([0])
        snapshot.appendItems(incoming.map(\.id))
        snapshot.reconfigureItems(incoming.filter { old[$0.id] != nil && old[$0.id] != $0 }.map(\.id))
        if sent, let submittedRowID {
            submittedID = submittedRowID
            arrivals.insert(submittedRowID)
        }
        layout.keepContentOffsetAtBottomOnBatchUpdates = positioned && follow
        applying = true
        dataSource.apply(snapshot, animatingDifferences: false, commitAlongsideUpdates: {
            self.rows = incoming
            self.byID = updated
        }, completion: { [weak self] in
            guard let self else { return }
            self.applying = false
            self.updateLatestButton()
            self.flushPending()
        })
        // Batch completion can run after a display frame even without animations,
        // which would show new rows at their estimated size for that frame.
        // Commit the position in the same turn as the change.
        collection.layoutIfNeeded()
        if sent || follow {
            UIView.performWithoutAnimation { positionAtEnd() }
        } else if let anchor {
            restore(id: anchor.id, offset: anchor.offset)
        }
        if moves { slide(from: before, leaving: leaving) }
        animateArrivals()
    }

    private var lastJump: TranscriptJump?
    /// A jump the transcript opens at, until it has been laid out and holds the row.
    private var opening: TranscriptJump?

    /// Brings a loaded row to the middle; the reader is no longer at the end.
    func scroll(to jump: TranscriptJump?) {
        guard let jump, jump != lastJump else { return }
        lastJump = jump
        guard jump.animated else {
            opening = jump
            openAtJump()
            return
        }
        guard let path = dataSource.indexPath(for: jump.rowID) else { return }
        following = false
        layout.keepContentOffsetAtBottomOnBatchUpdates = false
        collection.scrollToItem(at: path, at: .centeredVertically, animated: true)
    }

    /// Placed as the reading position is, measuring the rows around it: an animated scroll over
    /// hundreds of rows not measured yet stops short of the one asked for.
    private func openAtJump() {
        guard positioned, let id = opening?.rowID, byID[id] != nil else { return }
        opening = nil
        following = false
        layout.keepContentOffsetAtBottomOnBatchUpdates = false
        restore(id: id, offset: collection.bounds.inset(by: collection.adjustedContentInset).height / 4)
        following = atEnd
        reportEnd()
    }

    private var onEnd: (() -> Void)?

    func reportEnd(to action: (() -> Void)?) {
        onEnd = action
        reportEnd()
    }

    private func reportEnd() {
        guard let action = onEnd, positioned, opening == nil, nearBottom else { return }
        onEnd = nil
        // It changes what the page shows, which may be updating now.
        DispatchQueue.main.async(execute: action)
    }

    /// A draft lives in the page's state, so every keystroke arrives here.
    func setComposer(_ content: AnyView) {
        composerContent = content
        composer.rootView = AnyView(content
            .frame(maxWidth: .infinity)
            .onGeometryChange(for: CGFloat.self) { ceil($0.size.height) } action: { [weak self] height in
                self?.composerResized(to: height)
            }
            .frame(maxHeight: composerRoom, alignment: .bottom)
            .frame(maxHeight: .infinity, alignment: .bottom))
    }

    /// The composer's height places the transcript, the fade and the button
    /// above it. Outside the keyboard's animation they follow the composer's
    /// own resizing on the same spring.
    private func composerResized(to height: CGFloat) {
        composerContainer.composerHeight = height
        let animated = composerHeight.constant != 0 && UIView.inheritedAnimationDuration == 0
        composerHeight.constant = height
        view.setNeedsLayout()
        if animated { UIView.animate(springDuration: 0.25, bounce: 0.15) { self.view.layoutIfNeeded() } }
    }

    /// Before layout, so the transcript is sized and positioned against the
    /// composer's new height in the same pass, inside the keyboard's animation.
    override func viewWillLayoutSubviews() {
        super.viewWillLayoutSubviews()
        let height = composerHeight.constant
        if collection.contentInset.bottom != height {
            collection.contentInset.bottom = height
            collection.verticalScrollIndicatorInsets.bottom = height
            // Counting the composer as part of the keyboard lets a drag pick
            // both up at the composer's top edge.
            view.keyboardLayoutGuide.keyboardDismissPadding = height
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        // The visible area and content change without a scroll, so the button follows every layout.
        defer { updateLatestButton() }
        let room = max(0, composerFrame.layoutFrame.maxY - view.safeAreaInsets.top)
        if room != composerRoom {
            composerRoom = room
            setComposer(composerContent)
        }
        // The keyboard resizes the transcript from the bottom. A reader away from
        // the end moves the rows by the same distance, inside the keyboard's
        // animation, so the content rides up with the composer, as in Grok Bot.
        // A reader at the end is placed below.
        let boundsHeight = collection.bounds.height
        defer { previousBoundsHeight = boundsHeight }
        if positioned, !following, !root.rotating, previousBoundsHeight > 0, boundsHeight != previousBoundsHeight,
           !collection.isTracking, !collection.isDragging, !collection.isDecelerating {
            let top = -collection.adjustedContentInset.top
            let bottom = max(top, collection.contentSize.height - boundsHeight + collection.adjustedContentInset.bottom)
            let moved = collection.contentOffset.y + previousBoundsHeight - boundsHeight
            collection.contentOffset.y = min(max(moved, top), bottom)
        }
        // The visible area: the composer changes it through the inset alone.
        let size = collection.bounds.inset(by: collection.adjustedContentInset).size
        let height = collection.contentSize.height
        guard size.width > 0, size.height > 0, size != previousSize || height != previousContentHeight else { return }
        previousSize = size
        previousContentHeight = height
        // Never under a finger or a fling: an interactive keyboard dismissal
        // resizes the transcript mid-gesture, and moving it then fights the
        // reader. The
        // finger is still down (isTracking) for a moment after isDragging clears.
        if !positioned || (following && !collection.isTracking && !collection.isDragging && !collection.isDecelerating) {
            // Inside the keyboard's animation, so the rows travel with it. A
            // rotation moves them straight to their new layout instead.
            if root.rotating { UIView.performWithoutAnimation(positionAtEnd) } else { positionAtEnd() }
        }
        openAtJump()
        animateArrivals()
    }

    /// Fade visible arrivals in place without moving the reading anchor.
    private func animateArrivals() {
        guard collection.bounds.height > 0, !arrivals.isEmpty else { return }
        for (index, row) in rows.enumerated() where arrivals.contains(row.id) {
            guard let cell = collection.cellForItem(at: IndexPath(item: index, section: 0)) else { continue }
            let fade = CABasicAnimation(keyPath: "opacity")
            fade.fromValue = 0
            fade.toValue = 1
            fade.duration = 0.2
            fade.timingFunction = CAMediaTimingFunction(name: .easeOut)
            cell.layer.add(fade, forKey: "sent-arrival")
        }
        arrivals.removeAll()
    }

    /// Each row on screen, by id, at its distance from the top of the visible area.
    private func onScreen() -> [String: CGFloat] {
        Dictionary(collection.indexPathsForVisibleItems.compactMap { path in
            guard rows.indices.contains(path.item), let frame = layout.layoutAttributesForItem(at: path)?.frame else { return nil }
            return (rows[path.item].id, frame.minY - collection.contentOffset.y)
        }, uniquingKeysWith: { first, _ in first })
    }

    /// Pictures of the rows on screen that the update removes, where they are now.
    private func departing(keeping kept: [String: ChatRow]) -> [UIView] {
        collection.indexPathsForVisibleItems.compactMap { path in
            guard rows.indices.contains(path.item), kept[rows[path.item].id] == nil,
                  let cell = collection.cellForItem(at: path),
                  let picture = cell.snapshotView(afterScreenUpdates: false) else { return nil }
            picture.frame = collection.convert(cell.frame, to: view)
            return picture
        }
    }

    /// The rows on screen glide from where they were to where the update put
    /// them, together, and the rows it removed shrink and fade on the way.
    private func slide(from before: [String: CGFloat], leaving: [UIView]) {
        let after = onScreen()
        // The lowest row on screen both times: the change is below it.
        let moved = after.filter { before[$0.key] != nil }.max { $0.value < $1.value }.map { before[$0.key]! - $0.value } ?? 0
        let motion = !UIAccessibility.isReduceMotionEnabled
        if motion, moved != 0 {
            for path in collection.indexPathsForVisibleItems where rows.indices.contains(path.item) && !arrivals.contains(rows[path.item].id) {
                // Additive, so a glide that starts before the last one ends adds to it.
                collection.cellForItem(at: path)?.layer.add(Self.glide(from: moved), forKey: nil)
            }
        }
        for picture in leaving {
            view.insertSubview(picture, belowSubview: composerContainer)
            let frame = picture.frame
            picture.layer.anchorPoint = CGPoint(x: 0, y: 1)
            picture.frame = frame
            UIView.animate(withDuration: 0.2, delay: 0, options: .curveEaseOut) {
                picture.alpha = 0
                if motion { picture.transform = CGAffineTransform(translationX: 0, y: -moved).scaledBy(x: 0.8, y: 0.8) }
            } completion: { _ in picture.removeFromSuperview() }
        }
    }

    private static func glide(from y: CGFloat) -> CABasicAnimation {
        let glide = CABasicAnimation(keyPath: "transform.translation.y")
        glide.fromValue = y
        glide.toValue = 0
        glide.isAdditive = true
        glide.duration = 0.2
        glide.timingFunction = CAMediaTimingFunction(name: .easeOut)
        return glide
    }

    /// The end of the content.
    private func positionAtEnd() {
        guard collection.bounds.height > 0, let last = rows.indices.last else { return }
        hold { scroll(to: .greatestFiniteMagnitude) }
        positioned = true
        following = atEnd
        reportEnd()
    }

    /// Puts a row's top `offset` points below the top of the visible area.
    private func restore(id: String, offset: CGFloat) {
        guard let index = rows.firstIndex(where: { $0.id == id }) else { return }
        let path = IndexPath(item: index, section: 0)
        UIView.performWithoutAnimation {
            hold {
                guard let frame = layout.layoutAttributesForItem(at: path)?.frame else { return }
                scroll(to: frame.minY - offset - collection.adjustedContentInset.top - layout.settings.additionalInsets.top)
            }
        }
    }

    /// Sets the offset directly, kept within the content. ChatLayout's
    /// restoreContentOffset is not used: it lays out while answering nil for
    /// every item, and UIKit aborts when it needs a visible cell's attributes
    /// in that pass ("missing final attributes for cell").
    private func scroll(to y: CGFloat) {
        let top = -collection.adjustedContentInset.top
        let end = layout.collectionViewContentSize.height - collection.bounds.height + collection.adjustedContentInset.bottom
        collection.contentOffset.y = min(max(y, top), max(top, end))
    }

    /// Rows come into view at their estimated height and are measured by the
    /// next layout pass. Measure them now, then take the position again, so
    /// it is never committed, or clamped, at a size the content will not keep.
    /// A shrink, even one measured here, starts UIKit's own animated clamp;
    /// stopped last, it cannot pull the reader off the position afterwards.
    private func hold(_ position: () -> Void) {
        for _ in 0..<3 {
            position()
            let before = layout.collectionViewContentSize.height
            collection.layoutIfNeeded()
            if layout.collectionViewContentSize.height == before { break }
        }
        collection.setContentOffset(collection.contentOffset, animated: false)
    }

    /// The first row on screen that the update keeps. When a turn ends, the
    /// rows on screen can all be replaced: its work folds into one row and its
    /// reply takes the server's id. The nearest kept row above them holds the
    /// position then; with no anchor at all, the old offset lands anywhere.
    private func readingAnchor(keeping kept: [String: ChatRow]) -> (id: String, offset: CGFloat)? {
        guard positioned else { return nil }
        let top = layout.visibleBounds.minY
        var anchor: UICollectionViewLayoutAttributes?
        for (index, row) in rows.enumerated() where kept[row.id] != nil {
            guard let attributes = layout.layoutAttributesForItem(at: IndexPath(item: index, section: 0)) else { continue }
            if attributes.frame.maxY > top {
                if anchor == nil || attributes.frame.minY < layout.visibleBounds.maxY { anchor = attributes }
                break
            }
            anchor = attributes
        }
        guard let anchor else { return nil }
        return (rows[anchor.indexPath.item].id, anchor.frame.minY - top - layout.settings.additionalInsets.top)
    }

    func sizeForItem(_ chatLayout: CollectionViewChatLayout, at indexPath: IndexPath) -> ItemSize {
        return .auto
    }

    @objc private func showLatest() {
        positionAtEnd()
        updateLatestButton()
    }

    private var distanceToEnd: CGFloat {
        layout.collectionViewContentSize.height - collection.bounds.maxY + collection.adjustedContentInset.bottom
    }

    /// Close enough that the latest-message button adds nothing.
    private var nearBottom: Bool { distanceToEnd < 48 }

    /// A reader who left the end by any distance is reading, not following.
    private var atEnd: Bool { distanceToEnd < 1 }

    private func updateLatestButton() {
        // A composer grown up to the header leaves the button no room above it.
        latestButton.isHidden = nearBottom || latestButton.frame.minY < view.safeAreaInsets.top
    }

    /// How far a swipe must pull a row for it to act, as in Messages.
    private static let swipePull: CGFloat = 60

    @objc private func dismissKeyboard() { view.endEditing(true) }

    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard gesture === dismissTap else { return true }
        // Real controls keep their own tap.
        return !(touch.view is UIControl)
    }

    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        gesture === dismissTap
    }

    func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        guard gesture === swipe else { return true }
        let velocity = swipe.velocity(in: collection)
        // Started clear of the edge, where the system's back swipe begins.
        guard velocity.x > abs(velocity.y) * 1.5,
              swipe.location(in: view).x - swipe.translation(in: view).x > 24,
              let path = collection.indexPathForItem(at: swipe.location(in: collection)),
              let cell = collection.cellForItem(at: path) as? TranscriptCell,
              let id = dataSource.itemIdentifier(for: path), let row = byID[id],
              let action = swipeAction?(row) else { return false }
        swiping = (cell, action)
        swipeFeedback.prepare()
        return true
    }

    @objc private func swiped(_ gesture: UIPanGestureRecognizer) {
        guard let cell = swiping?.cell else { return }
        let dx = max(gesture.translation(in: collection).x, 0)
        // Resists past the point it acts at.
        let pull = dx < Self.swipePull ? dx : Self.swipePull + (dx - Self.swipePull) * 0.25
        switch gesture.state {
        case .changed:
            if pull >= Self.swipePull, cell.pull < Self.swipePull { swipeFeedback.impactOccurred() }
            cell.setPull(pull, reached: pull >= Self.swipePull)
        case .ended, .cancelled, .failed:
            if gesture.state == .ended, cell.pull >= Self.swipePull { swiping?.action() }
            swiping = nil
            UIView.animate(springDuration: 0.3, bounce: 0.2) { cell.setPull(0, reached: false) }
        default:
            break
        }
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        layout.keepContentOffsetAtBottomOnBatchUpdates = false
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        UIEventLog.chatScroll(sessionId: sessionID, contentOffset: scrollView.contentOffset)
        updateLatestButton()
        reportEnd()
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { settle() }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { settle() }
    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) { settle() }
    func scrollViewDidScrollToTop(_ scrollView: UIScrollView) { settle() }

    /// Every way the reader moves the transcript comes to rest here: a drag, a
    /// fling, a status-bar tap, VoiceOver's animated scroll.
    private func settle() {
        following = atEnd
        flushPending()
    }

    private func flushPending() {
        let next = pending
        pending = nil
        next?()
    }

    #if DEBUG
    private var keyboardProbe: TranscriptFrameProbe?
    /// In every frame, how far the composer's field sits above the keyboard,
    /// as drawn. A UI test reads it from the transcript's value, with the
    /// least and most it has been: riding the keyboard, it only ever takes
    /// its resting values, never one in between or beyond.
    private func probeComposerOnKeyboard() {
        func drawnMaxY(_ view: UIView) -> CGFloat {
            let layer = view.layer.presentation() ?? view.layer
            return layer.convert(layer.bounds, to: nil).maxY
        }
        func field(in view: UIView) -> UITextView? {
            view as? UITextView ?? view.subviews.lazy.compactMap(field(in:)).first
        }
        var lowest = CGFloat.infinity, highest = -CGFloat.infinity
        keyboardProbe = TranscriptFrameProbe { [weak self] in
            guard let self, let field = field(in: composer.view), field.window != nil else { return }
            let gap = drawnMaxY(composerContainer) - drawnMaxY(field)
            lowest = min(lowest, gap)
            highest = max(highest, gap)
            collection.accessibilityValue = [gap, lowest, highest].map { String(Int($0.rounded())) }.joined(separator: " ")
        }
    }

    /// Runs against real UIKit layout and the real Markdown renderer. No API
    /// requests or saved authentication are involved.
    func runScrollRegression() async {
        let stepMarker = TranscriptStepMarker()
        let render: (ChatRow) -> AnyView = { row in
            switch row {
            case .user(_, _, let text, _, _, _):
                AnyView(UserBubble(text: text).padding(16))
            case .assistantText(_, _, let text, let streaming):
                AnyView(AssistantMarkdown(text: text, streaming: streaming).frame(maxWidth: .infinity, alignment: .leading).padding(16))
            case .hint(let id, let text, let isError) where id.hasPrefix("event."):
                AnyView(HintRow(text: text, isError: isError).padding(.horizontal, 16).padding(.bottom, 18))
            case .activity(let text, let live):
                AnyView(ActivityRow(text: text, live: live).padding(.horizontal, 16).padding(.bottom, 18))
            case .event(_, let event):
                AnyView(EventLine(event: event).padding(.horizontal, 16).padding(.bottom, 18))
            case .hint(let id, _, _) where id == "step-card":
                AnyView(TranscriptDisclosureFixture(marker: stepMarker).padding(16))
            case .hint:
                AnyView(TranscriptResizingFixture().padding(16))
            default: AnyView(EmptyView())
            }
        }
        var fixture: [ChatRow] = (0..<40).flatMap { index -> [ChatRow] in
            [.user(id: "user.\(index)", messageId: "\(index)", text: "Question \(index)", images: []),
             .assistantText(id: "answer.\(index)", messageId: "a\(index)",
                            text: String(repeating: "Paragraph **\(index)** with a [link](https://example.com). A long response must preserve the reading position.\n\n", count: index == 39 ? 60 : 6), streaming: false)]
        }
        let fixture0 = fixture
        func apply(_ submitted: String? = nil) {
            update(rows: fixture, submittedRowID: submitted, sessionID: "scroll-regression", content: render)
        }
        func pause() async { try? await Task.sleep(for: .seconds(1)) }
        var cases = 0
        func check(_ name: String, _ passed: Bool, _ detail: String) {
            cases += 1
            UIEventLog.regression(name: name, passed: passed, detail: detail)
        }
        apply()
        var openingError: CGFloat = 0
        let probe = TranscriptFrameProbe { [unowned self] in openingError = max(openingError, abs(distanceToEnd)) }
        await pause()
        probe.stop()
        check("open_every_frame", openingError < 20, "maxBottomGap=\(openingError)")
        let opened = collection.contentOffset.y
        // Equivalent to a tap without a pan: no scroll intent is generated.
        collection.layoutIfNeeded()
        await pause()
        check("open_stable", abs(collection.contentOffset.y - opened) < 1 && nearBottom,
              "before=\(opened) after=\(collection.contentOffset.y) nearBottom=\(nearBottom)")
        fixture.append(.user(id: "user.sent", messageId: "sent", text: "A newly sent question", images: []))
        apply("user.sent")
        let sentCell = collection.cellForItem(at: IndexPath(item: fixture.count - 1, section: 0))
        let arrival = sentCell?.layer.animation(forKey: "sent-arrival") as? CABasicAnimation
        check("sent_transition", arrival?.keyPath == "opacity", "fade in place")
        // A send sits at the end, above the composer, like any message.
        var sendingError: CGFloat = 0
        let sendingProbe = TranscriptFrameProbe { [unowned self] in sendingError = max(sendingError, abs(distanceToEnd)) }
        await pause()
        sendingProbe.stop()
        check("send_every_frame", sendingError < 1, "maxBottomGap=\(sendingError)")
        let sentOffset = collection.contentOffset.y
        await pause()
        check("send_stable", abs(collection.contentOffset.y - sentOffset) < 1 && abs(distanceToEnd) < 1,
              "before=\(sentOffset) after=\(collection.contentOffset.y) gap=\(distanceToEnd)")
        // The reply streams in below it and the end stays in view.
        var streamingError: CGFloat = 0
        let streamingProbe = TranscriptFrameProbe { [unowned self] in streamingError = max(streamingError, abs(distanceToEnd)) }
        fixture.append(.assistantText(id: "answer.sent", messageId: "reply", text: "Starting", streaming: true))
        for step in 1...15 {
            fixture[fixture.count - 1] = .assistantText(id: "answer.sent", messageId: "reply",
                text: String(repeating: "Streaming paragraph with **bold text**.\n\n", count: step), streaming: true)
            apply("user.sent")
            try? await Task.sleep(for: .milliseconds(100))
        }
        await pause()
        streamingProbe.stop()
        check("stream_every_frame", streamingError < 1, "maxBottomGap=\(streamingError)")
        let beforeRefresh = collection.contentOffset.y
        for _ in 0..<5 { apply("user.sent") }
        await pause()
        check("unchanged_refresh", abs(collection.contentOffset.y - beforeRefresh) < 1,
              "before=\(beforeRefresh) after=\(collection.contentOffset.y)")
        showLatest()
        await pause()
        check("latest_button", nearBottom, "offset=\(collection.contentOffset.y)")
        fixture = [.hint(id: "async-card", text: "", isError: false),
                   .user(id: "footer", messageId: "footer", text: "This must remain below the card", images: [])]
        apply("user.sent")
        restore(id: "async-card", offset: 0)
        await pause()
        let cardPath = IndexPath(item: 0, section: 0)
        let footerPath = IndexPath(item: 1, section: 0)
        if let cell = collection.cellForItem(at: cardPath) as? TranscriptCell,
           let card = layout.layoutAttributesForItem(at: cardPath),
           let footer = layout.layoutAttributesForItem(at: footerPath) {
            let fitting = cell.preferredLayoutAttributesFitting(card).size.height
            check("async_card_layout", fitting > 300 && abs(card.size.height - fitting) < 1 && footer.frame.minY >= card.frame.minY + fitting,
                  "allocated=\(card.size.height) fitting=\(fitting) nextY=\(footer.frame.minY)")
        } else { check("async_card_layout", false, "missing cells") }
        fixture = [.hint(id: "step-card", text: "", isError: false),
                   .user(id: "step-footer", messageId: "footer", text: "Below the expanded step", images: [])]
        following = true
        apply("user.sent")
        try? await Task.sleep(for: .milliseconds(400))
        func markerY() -> CGFloat { stepMarker.view?.convert(.zero, to: view).y ?? .infinity }
        let initialY = markerY()
        var stepDrift: CGFloat = 0
        let stepProbe = TranscriptFrameProbe { stepDrift = max(stepDrift, abs(markerY() - initialY)) }
        try? await Task.sleep(for: .seconds(1.5))
        stepProbe.stop()
        let expandedHeight = layout.layoutAttributesForItem(at: cardPath)?.size.height ?? 0
        check("step_anchor", initialY.isFinite && stepDrift < 1 && expandedHeight > 300,
              "maxTitleDrift=\(stepDrift) expandedHeight=\(expandedHeight)")
        // A send returns to the end and its reply keeps the end in view. A
        // touch while it streams must never move the transcript back down,
        // wherever the reader was.
        func y(of id: String) -> CGFloat {
            guard let index = rows.firstIndex(where: { $0.id == id }),
                  let attributes = layout.layoutAttributesForItem(at: IndexPath(item: index, section: 0)) else { return .infinity }
            return attributes.frame.minY - collection.bounds.minY - collection.adjustedContentInset.top
        }
        func touch() {
            scrollViewWillBeginDragging(collection)
            scrollViewDidEndDragging(collection, willDecelerate: false)
        }
        func sendAndStream(_ name: String) async {
            let question = "user.\(name)", answer = "answer.\(name)"
            fixture.append(.user(id: question, messageId: name, text: "Send while \(name)", images: []))
            apply(question)
            await pause()
            let sentGap = distanceToEnd
            var lastOffset = collection.contentOffset.y, backward: CGFloat = 0
            let probe = TranscriptFrameProbe { [unowned self] in
                backward = max(backward, lastOffset - collection.contentOffset.y)
                lastOffset = collection.contentOffset.y
            }
            fixture.append(.assistantText(id: answer, messageId: name, text: "", streaming: true))
            for step in 1...30 {
                fixture[fixture.count - 1] = .assistantText(id: answer, messageId: name,
                    text: String(repeating: "Streaming paragraph with **bold text**.\n\n", count: step), streaming: true)
                apply(question)
                if step == 4 { touch() }
                try? await Task.sleep(for: .milliseconds(150))
            }
            await pause()
            probe.stop()
            check("send_stream_\(name)", abs(sentGap) < 1 && backward < 1 && nearBottom,
                  "sentGap=\(sentGap) maxBackward=\(backward) nearBottom=\(nearBottom)")
        }
        fixture = fixture0
        apply()
        showLatest()
        await pause()
        await sendAndStream("bottom")
        restore(id: "user.20", offset: 0)
        touch()
        await pause()
        await sendAndStream("up")
        // A turn that ends replaces the rows of its reply: the work folds into
        // one row and the answer takes the server's id. A reader inside the
        // reply must stay where they are.
        fixture.append(.user(id: "user.ended", messageId: "ended", text: "A question whose turn ends", images: []))
        apply("user.ended")
        await pause()
        fixture.append(.assistantText(id: "text.local.0", messageId: "local",
            text: String(repeating: "Work narrated while the tools ran.\n\n", count: 40), streaming: true))
        fixture.append(.assistantText(id: "text.local.1", messageId: "local",
            text: String(repeating: "The final answer, long enough to hold the reader.\n\n", count: 60), streaming: true))
        apply("user.ended")
        await pause()
        restore(id: "text.local.0", offset: -300)
        touch()
        await pause()
        let endedY = y(of: "user.ended")
        fixture.removeLast(2)
        fixture.append(.hint(id: "event.work.server", text: "Worked for 12s", isError: false))
        fixture.append(.assistantText(id: "text.server.1", messageId: "server",
            text: String(repeating: "The final answer, long enough to hold the reader.\n\n", count: 60), streaming: false))
        apply("user.ended")
        await pause()
        check("turn_end_keeps_reader", endedY.isFinite && abs(y(of: "user.ended") - endedY) < 1,
              "before=\(endedY) after=\(y(of: "user.ended"))")
        // Messages that arrive from elsewhere (a teammate, the next turn)
        // follow a reader at the end, however they got there, and never move
        // one who is not, however they left it.
        func arrive(_ name: String) {
            fixture.append(.user(id: "user.\(name)", messageId: name, text: "A message from a teammate", images: []))
            fixture.append(.assistantText(id: "answer.\(name)", messageId: "r\(name)",
                text: String(repeating: "An incoming reply that is longer than the screen.\n\n", count: 30), streaming: false))
            apply()
        }
        // A fling or a status-bar tap reaches the end without a drag ending there.
        collection.setContentOffset(CGPoint(x: 0, y: layout.collectionViewContentSize.height - collection.bounds.height + collection.adjustedContentInset.bottom), animated: true)
        await pause()
        arrive("at_end")
        await pause()
        check("incoming_at_end", nearBottom, "offset=\(collection.contentOffset.y) nearBottom=\(nearBottom)")
        // A light drag that stops a few points short of the end is reading.
        collection.contentOffset.y -= 20
        touch()
        let peeked = collection.contentOffset.y
        arrive("light_drag")
        await pause()
        check("incoming_after_light_drag", abs(collection.contentOffset.y - peeked) < 1,
              "before=\(peeked) after=\(collection.contentOffset.y)")
        collection.setContentOffset(CGPoint(x: 0, y: -collection.adjustedContentInset.top), animated: true)
        await pause()
        let readingY = y(of: "user.1")
        arrive("scrolled_up")
        await pause()
        check("incoming_keeps_reader", abs(y(of: "user.1") - readingY) < 1 && !nearBottom,
              "before=\(readingY) after=\(y(of: "user.1"))")
        // At the end, a short event row arrives — a join notice, or a message
        // another session or GitHub delivered — then the turn starts and
        // streams. The rows already on screen may only move up, never back.
        // The second run starts by removing the first run's rows while the
        // reader follows; that must leave the reader at the end too.
        let arrivals: [(String, ChatRow)] = [
            ("event_then_stream", .hint(id: "event.joined", text: "Yuanlin joined the session", isError: false)),
            ("agent_event_then_stream", .event(id: "user.github", event: .init(name: "GitHub", logo: "logo-github",
                text: "nuphos/nuphos#631 check_suite.completed\n\nAll checks passed."))),
        ]
        for (name, arrival) in arrivals {
            fixture = fixture0
            apply()
            showLatest()
            await pause()
            func screenY(_ id: String) -> CGFloat {
                guard let index = rows.firstIndex(where: { $0.id == id }),
                      let frame = layout.layoutAttributesForItem(at: IndexPath(item: index, section: 0))?.frame else { return .nan }
                return frame.minY - collection.contentOffset.y
            }
            var lastY = screenY("answer.39"), down: CGFloat = 0, frames = 0
            let eventProbe = TranscriptFrameProbe {
                let y = screenY("answer.39")
                if y.isFinite, lastY.isFinite { down = max(down, y - lastY) }
                lastY = y
                frames += 1
            }
            fixture.append(arrival)
            apply()
            try? await Task.sleep(for: .milliseconds(400))
            fixture.append(.activity(text: "Thinking…", live: true))
            apply()
            try? await Task.sleep(for: .milliseconds(400))
            fixture.insert(.assistantText(id: "answer.event", messageId: "event", text: "", streaming: true), at: fixture.count - 1)
            for step in 1...8 {
                fixture[fixture.count - 2] = .assistantText(id: "answer.event", messageId: "event",
                    text: String(repeating: "Streaming after an event row.\n\n", count: step), streaming: true)
                apply()
                try? await Task.sleep(for: .milliseconds(150))
            }
            await pause()
            eventProbe.stop()
            check(name, down < 1 && nearBottom, "maxDownward=\(down) frames=\(frames) nearBottom=\(nearBottom)")
        }
        // Rows that arrive while the reader is two pages up keep the 100 pt
        // estimate until Scroll to latest measures them. A shorter row must not
        // leave UIKit clamping the offset back up after the tap.
        let latecomers: [(String, [ChatRow])] = [
            ("latest_after_arrival", [.user(id: "user.latecomer", messageId: "latecomer", text: "A short post", images: [])]),
            ("latest_after_error_row", [.activity(text: "Running tools…", live: true),
                                        .hint(id: "event.stop-failed", text: "Could not stop the turn", isError: true)]),
        ]
        for (name, latecomer) in latecomers {
            fixture = fixture0
            apply()
            showLatest()
            await pause()
            collection.contentOffset.y -= 2 * collection.bounds.height
            touch()
            await pause()
            fixture += latecomer
            apply()
            await pause()
            let shownBefore = !latestButton.isHidden
            showLatest()
            let tapped = collection.contentOffset.y
            await pause()
            let newestBottom = layout.layoutAttributesForItem(at: IndexPath(item: rows.count - 1, section: 0))?.frame.maxY ?? .infinity
            let composerTop = view.convert(CGPoint(x: 0, y: composerFrame.layoutFrame.minY), to: collection).y
            check(name, shownBefore && atEnd && newestBottom <= composerTop && latestButton.isHidden,
                  "gap=\(distanceToEnd) tapped=\(tapped) after=\(collection.contentOffset.y) newestBottom=\(newestBottom) " +
                  "composerTop=\(composerTop) buttonBefore=\(shownBefore) buttonAfter=\(!latestButton.isHidden)")
        }
        // A rotation must move rows straight to their new layout. Animated,
        // each row cross-fades between two cells and its text stretches, so
        // rows draw over each other until the rotation ends.
        func animatedRows() -> Int {
            collection.subviews.compactMap { $0 as? TranscriptCell }.filter { cell in
                var layers = [cell.layer]
                while let layer = layers.popLast() {
                    if layer.animationKeys()?.isEmpty == false { return true }
                    layers += layer.sublayers ?? []
                }
                return false
            }.count
        }
        // Compact phones and the Duo cover stay in portrait. The unfolded
        // phone must still change width without animating rows. iPadOS refuses
        // an app's request to rotate its resizable window, so iPad has no case.
        let portraitOnly = traitCollection.horizontalSizeClass == .compact
        for (name, orientation) in [("rotate_landscape", UIInterfaceOrientationMask.landscapeRight), ("rotate_portrait", .portrait)]
            where traitCollection.userInterfaceIdiom == .phone {
            let width = collection.bounds.width
            var worst = 0
            let rotationProbe = TranscriptFrameProbe { worst = max(worst, animatedRows()) }
            view.window?.windowScene?.requestGeometryUpdate(.iOS(interfaceOrientations: orientation))
            try? await Task.sleep(for: .seconds(1.5))
            rotationProbe.stop()
            let matchesPolicy = portraitOnly
                ? collection.bounds.width == width && view.window?.windowScene?.interfaceOrientation == .portrait
                : collection.bounds.width != width
            check(name, matchesPolicy && worst == 0,
                  "width=\(width)->\(collection.bounds.width) maxAnimatedRows=\(worst)")
        }
        // The transcript resizes under a reader who drags or flings up. They
        // are reading and must not be pulled back to the end.
        func drag(_ steps: Int, by delta: CGFloat, resize: (Int) -> Void) async {
            collection.simulatedDragging = true
            scrollViewWillBeginDragging(collection)
            for step in 0..<steps {
                collection.contentOffset.y += delta
                resize(step)
                view.layoutIfNeeded()
                try? await Task.sleep(for: .milliseconds(16))
            }
            collection.simulatedDragging = false
        }
        func atTheEnd() async {
            fixture = fixture0
            apply()
            showLatest()
            await pause()
        }
        await atTheEnd()
        var start = collection.contentOffset.y
        await drag(20, by: -60) { self.additionalSafeAreaInsets.bottom = CGFloat(300 - $0 * 15) }
        scrollViewDidEndDragging(collection, willDecelerate: false)
        var released = collection.contentOffset.y
        await pause()
        check("resize_while_dragging", released < start - 600 && abs(collection.contentOffset.y - released) < 1,
              "start=\(start) released=\(released) after=\(collection.contentOffset.y)")
        additionalSafeAreaInsets.bottom = 0
        await atTheEnd()
        start = collection.contentOffset.y
        await drag(20, by: -60) { _ in }
        collection.simulatedDecelerating = true
        scrollViewDidEndDragging(collection, willDecelerate: true)
        additionalSafeAreaInsets.bottom = 80
        view.layoutIfNeeded()
        collection.simulatedDecelerating = false
        scrollViewDidEndDecelerating(collection)
        released = collection.contentOffset.y
        await pause()
        check("resize_while_decelerating", released < start - 600 && abs(collection.contentOffset.y - released) < 1,
              "start=\(start) released=\(released) after=\(collection.contentOffset.y)")
        additionalSafeAreaInsets.bottom = 0
        view.layoutIfNeeded()
        UIEventLog.regression(name: "suite_complete", passed: true, detail: "cases=\(cases)")
    }
    #endif
}

/// A rotation resizes the transcript inside the system's animation. Animated,
/// the collection view cross-fades each row between its old and new layout
/// and the drawn text stretches, so rows draw over each other for a moment.
/// While rotating, the whole subtree takes its new size at once instead.
#if DEBUG
/// Lets the scroll regression stand in for a finger: only a real touch makes
/// a scroll view report `isDragging` or `isDecelerating`.
final class TranscriptCollectionView: UICollectionView {
    var simulatedDragging = false
    var simulatedDecelerating = false
    override var isDragging: Bool { simulatedDragging || super.isDragging }
    override var isDecelerating: Bool { simulatedDecelerating || super.isDecelerating }
}
#else
typealias TranscriptCollectionView = UICollectionView
#endif

/// The composer's host runs from the page's top to the keyboard; touches
/// above the composer itself reach the transcript.
private final class ComposerContainer: UIView {
    var composerHeight: CGFloat = 0
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        point.y < bounds.height - composerHeight ? nil : super.hitTest(point, with: event)
    }
}

private final class RotationLayoutView: UIView {
    var rotating = false
    override func layoutSubviews() {
        guard rotating else { return super.layoutSubviews() }
        UIView.performWithoutAnimation {
            super.layoutSubviews()
            for subview in subviews { subview.layoutIfNeeded() }
        }
    }
}

/// The chat canvas behind a bar, fading out over its last points toward the
/// transcript, so rows fade away at the bar instead of showing through it.
private final class CanvasFade: UIView {
    static let fade: CGFloat = 16
    private let gradient = CAGradientLayer()

    init() {
        super.init(frame: .zero)
        backgroundColor = UIColor(Theme.chatCanvas)
        isUserInteractionEnabled = false
        translatesAutoresizingMaskIntoConstraints = false
        gradient.colors = [UIColor.black.cgColor, UIColor.clear.cgColor]
        layer.mask = gradient
    }

    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        gradient.frame = bounds
        gradient.locations = [NSNumber(value: Double(max(0, 1 - Self.fade / max(bounds.height, 1)))), 1]
        CATransaction.commit()
    }
}

/// Explicit width-constrained measurement is essential for the embedded
/// Markdown UIView; an estimated hosting-configuration height can otherwise
/// let a long answer draw over the next cell.
private final class TranscriptCell: UICollectionViewCell {
    private let host = UIHostingController(rootView: AnyView(EmptyView()))
    /// Comes out from under the row as a swipe pulls it.
    private let arrow = UIImageView(image: UIImage(systemName: "arrowshape.turn.up.left.circle.fill",
                                                   withConfiguration: UIImage.SymbolConfiguration(pointSize: 24)))
    private(set) var pull: CGFloat = 0

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        // The collection already accounts for the keyboard and safe area.
        // A cell crossing that edge must not change its measured height:
        // ChatLayout compensates the offset and moves it back across the edge.
        host.safeAreaRegions = []
        host.view.backgroundColor = .clear
        host.view.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.topAnchor.constraint(equalTo: contentView.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: contentView.bottomAnchor),
            host.view.leadingAnchor.constraint(equalTo: contentView.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: contentView.trailingAnchor),
        ])
        host.sizingOptions = .intrinsicContentSize
        arrow.alpha = 0
        insertSubview(arrow, belowSubview: contentView)
    }

    func setPull(_ pull: CGFloat, reached: Bool) {
        self.pull = pull
        // Auto Layout places the host by center and bounds, so a layout mid-swipe keeps the transform.
        host.view.transform = CGAffineTransform(translationX: pull, y: 0)
        arrow.tintColor = UIColor(reached ? Theme.brand : Theme.muted)
        arrow.alpha = min(pull / 60, 1)
        arrow.center = CGPoint(x: 16 + min(pull, 60) - 28, y: bounds.midY)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func prepareForReuse() {
        super.prepareForReuse()
        layer.removeAllAnimations()
        setPull(0, reached: false)
    }

    func configure(_ content: AnyView, parent: UIViewController) {
        if host.parent !== parent {
            host.willMove(toParent: nil)
            host.removeFromParent()
            parent.addChild(host)
            host.didMove(toParent: parent)
        }
        host.rootView = content
        host.view.invalidateIntrinsicContentSize()
    }

    override func preferredLayoutAttributesFitting(_ attributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
        let result = attributes.copy() as! UICollectionViewLayoutAttributes
        let size = host.sizeThatFits(in: CGSize(width: attributes.size.width, height: .greatestFiniteMagnitude))
        result.size.height = ceil(size.height)
        return result
    }
}

#if DEBUG
private final class TranscriptStepMarker {
    weak var view: UIView?
}

private struct TranscriptStepMarkerView: UIViewRepresentable {
    let marker: TranscriptStepMarker
    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        marker.view = view
        return view
    }
    func updateUIView(_ uiView: UIView, context: Context) {}
}

private struct TranscriptDisclosureFixture: View {
    let marker: TranscriptStepMarker
    @State private var expanded = false
    @Environment(\.transcriptReadingInteraction) private var readingInteraction
    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            ForEach(0..<12) { index in
                Text(verbatim: "Command \(index): expanded content below the stationary step title.")
                    .padding(.vertical, 8)
            }
        } label: {
            Text(verbatim: "Step 1 — expand downward")
                .background(TranscriptStepMarkerView(marker: marker))
        }
        .disclosureGroupStyle(PlanStepDisclosureStyle())
        .task {
            try? await Task.sleep(for: .milliseconds(800))
            readingInteraction()
            var transaction = Transaction(animation: nil)
            transaction.disablesAnimations = true
            withTransaction(transaction) { expanded = true }
        }
    }
}

/// Mimics a plan's local-state load without changing the ChatRow snapshot.
private struct TranscriptResizingFixture: View {
    @State private var loaded = false
    var body: some View {
        VStack(alignment: .leading) {
            Text(verbatim: "Asynchronously loaded plan")
            if loaded {
                ForEach(0..<12) { index in
                    Text(verbatim: "Step \(index): Card content must push the following message down.")
                        .padding(.vertical, 6)
                }
            } else { ProgressView() }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.gray.opacity(0.15))
        .task {
            try? await Task.sleep(for: .milliseconds(200))
            loaded = true
        }
    }
}

private final class TranscriptFrameProbe: NSObject {
    private var link: CADisplayLink?
    private let sample: () -> Void
    init(sample: @escaping () -> Void) {
        self.sample = sample
        super.init()
        link = CADisplayLink(target: self, selector: #selector(tick))
        link?.add(to: .main, forMode: .common)
    }
    @objc private func tick() { sample() }
    func stop() { link?.invalidate(); link = nil }
}

struct TranscriptRegressionScreen: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> TranscriptController {
        let controller = TranscriptController()
        // Every chat has a composer, and an empty one takes the whole height.
        controller.setComposer(AnyView(Color.clear.frame(height: 60)))
        Task { @MainActor [weak controller] in
            try? await Task.sleep(for: .milliseconds(500))
            await controller?.runScrollRegression()
        }
        return controller
    }
    func updateUIViewController(_ controller: TranscriptController, context: Context) {}
}
#endif
#endif
