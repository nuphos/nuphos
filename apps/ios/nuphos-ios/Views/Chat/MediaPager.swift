#if os(iOS)
import AVKit
import Photos
import SwiftUI
import UniformTypeIdentifiers
import UIKit

/// Full-screen preview of a message's images and videos. Swiping sideways
/// steps through them and wraps at either end, a pinch zooms an image, and a
/// pull down closes it. Whichever way a drag starts decides which of those it is.
struct MediaPager: View {
    let urls: [URL]
    @State var current: URL
    /// Where a video page plays from: its copy on disk, or a link to stream.
    var load: (URL) async throws -> URL = { $0 }
    @State private var pull: CGFloat = 0
    @State private var closing = false
    @State private var topInset: CGFloat = 0
    @State private var saving = Saving.idle
    @State private var saveTask: Task<Void, Never>?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    /// Whether the pager can show `url`: a video, or an image UIImage decodes.
    static func shows(_ url: URL) -> Bool {
        isVideo(url) || UIImage(contentsOfFile: url.path) != nil
    }

    fileprivate static func isVideo(_ url: URL) -> Bool {
        UTType(filenameExtension: url.pathExtension)?.conforms(to: .movie) == true
    }

    var body: some View {
        // The bar sits above the pages rather than over them: a SwiftUI
        // button drawn over the UIKit pager never gets its tap. Each button
        // takes a 44 pt square, not just its glyph, so a finger finds it.
        VStack(spacing: 0) {
            HStack {
                Button(action: close) { Label("Done", image: "lucide-x").frame(width: 44, height: 44).contentShape(.rect) }
                Spacer()
                if urls.count > 1, let index = urls.firstIndex(of: current) {
                    Text(verbatim: "\(index + 1) / \(urls.count)").monospacedDigit()
                }
                Spacer()
                Button(action: save) {
                    switch saving {
                    case .idle, .failed, .denied: LucideIcon("download")
                    case .saving: ProgressView().tint(.white)
                    case .saved: LucideIcon("check")
                    }
                }
                .frame(width: 44, height: 44).contentShape(.rect)
                .disabled(saving.isSaving)
                .accessibilityLabel("Save")
                .accessibilityIdentifier("media-save")
                ShareLink(item: current) { LucideIcon("share").frame(width: 44, height: 44).contentShape(.rect) }
                .accessibilityLabel("Share")
            }
            .labelStyle(.iconOnly)
            .font(.body.weight(.medium))
            .foregroundStyle(.white)
            .padding(.horizontal, 8)
            // With nothing above it, as on an iPhone Duo whose status bar is
            // at the side, the bar keeps off the top edge: a touch there goes
            // to the system's pull-down first.
            .padding(.top, max(0, 20 - topInset))
            .opacity(pull > 0 ? 0 : 1)
            Pages(urls: urls, current: $current, pull: $pull, load: load, close: close)
                .ignoresSafeArea(edges: [.horizontal, .bottom])
        }
        .overlay(alignment: .bottom) {
            if let status = saving.status {
                status.font(.footnote.weight(.medium)).foregroundStyle(.white)
                    .padding(.horizontal, 14).padding(.vertical, 8)
                    .background(.black.opacity(0.7), in: Capsule())
                    .padding(.bottom, 32)
                    .accessibilityIdentifier("media-save-status")
            }
        }
        .onChange(of: current) {
            saveTask?.cancel()
            saving = .idle
        }
        .onDisappear { saveTask?.cancel() }
        .background(Color.black.opacity(1 - min(pull / 300, 0.6)).ignoresSafeArea())
        .opacity(closing ? 0 : 1)
        .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.top } action: { topInset = $0 }
        .presentationBackground(.clear)
    }

    /// Puts the open image or video in Photos. A video not yet on disk, or an
    /// image from a link, is downloaded first, counting the bytes as they arrive.
    private func save() {
        let url = current
        if PHPhotoLibrary.authorizationStatus(for: .addOnly).isDenied {
            saving = .denied
            if let settings = URL(string: UIApplication.openSettingsURLString) { openURL(settings) }
            return
        }
        saveTask?.cancel()
        saving = .saving(done: 0, total: 0)
        saveTask = Task {
            // Turning the page cancels this task, but Photos still finishes
            // what it began: nothing it reports may land on the new page.
            func show(_ state: Saving) { if !Task.isCancelled { saving = state } }
            var temp: URL?
            defer { if let temp { try? FileManager.default.removeItem(at: temp) } }
            do {
                var local = try await load(url)
                try Task.checkCancellation()
                if !local.isFileURL {
                    local = try await DownloadProgress.fetch(local) { done, total in
                        Task { @MainActor in if current == url, saving.isSaving { saving = .saving(done: done, total: total) } }
                    }
                    temp = local
                } else if let size = try? local.resourceValues(forKeys: [.fileSizeKey]).fileSize {
                    show(.saving(done: 0, total: Int64(size)))
                }
                let video = MediaPager.isVideo(url)
                try await PHPhotoLibrary.shared().performChanges {
                    if video {
                        PHAssetCreationRequest.creationRequestForAssetFromVideo(atFileURL: local)
                    } else {
                        PHAssetCreationRequest.creationRequestForAssetFromImage(atFileURL: local)
                    }
                }
                show(.saved)
            } catch {
                show(PHPhotoLibrary.authorizationStatus(for: .addOnly).isDenied ? .denied : .failed)
            }
        }
    }

    /// Fades out where it is; the cover's own slide down is skipped.
    private func close() {
        withAnimation(.easeOut(duration: 0.2)) {
            closing = true
        } completion: {
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) { dismiss() }
        }
    }
}

private extension PHAuthorizationStatus {
    var isDenied: Bool { self == .denied || self == .restricted }
}

/// What the Save button shows: nothing yet, the bytes copied so far, or how it ended.
private enum Saving: Equatable {
    case idle, saved, failed, denied
    case saving(done: Int64, total: Int64)

    var isSaving: Bool {
        if case .saving = self { true } else { false }
    }

    var status: Text? {
        switch self {
        case .idle: nil
        case .saved: Text("Saved")
        case .failed: Text("Couldn't save. Try again.")
        case .denied: Text("Allow Photos access in Settings.")
        case .saving(let done, let total):
            Text("Saving…") + Text(verbatim: Self.size(done, of: total))
        }
    }

    private static func size(_ done: Int64, of total: Int64) -> String {
        let bytes = { ByteCountFormatter.string(fromByteCount: $0, countStyle: .file) }
        if total <= 0 { return done > 0 ? " \(bytes(done))" : "" }
        return done > 0 ? " \(bytes(done)) / \(bytes(total))" : " \(bytes(total))"
    }
}

/// Downloads a link to a temp file Photos can read, reporting the bytes as they arrive.
final class DownloadProgress: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    let update: @Sendable (Int64, Int64) -> Void
    private var watching: NSKeyValueObservation?
    init(_ update: @escaping @Sendable (Int64, Int64) -> Void) { self.update = update }

    /// The caller removes the file. Its name keeps the link's extension, else the
    /// type's, since Photos reads the kind of file from it.
    static func fetch(_ remote: URL, session: URLSession = .shared, progress: @escaping @Sendable (Int64, Int64) -> Void) async throws -> URL {
        let watcher = DownloadProgress(progress)
        let (file, response) = try await session.download(from: remote, delegate: watcher)
        defer { try? FileManager.default.removeItem(at: file) }
        guard (response as? HTTPURLResponse).map({ (200..<300).contains($0.statusCode) }) ?? false else { throw URLError(.badServerResponse) }
        let ext = [remote.pathExtension, response.mimeType.flatMap { UTType(mimeType: $0)?.preferredFilenameExtension } ?? ""]
            .first { !$0.isEmpty } ?? "jpg"
        let local = file.deletingLastPathComponent().appending(path: "\(UUID().uuidString).\(ext)")
        try FileManager.default.moveItem(at: file, to: local)
        return local
    }

    /// A per-task delegate gets no download callbacks, so the bytes are read off the task.
    func urlSession(_ session: URLSession, didCreateTask task: URLSessionTask) {
        watching = task.observe(\.countOfBytesReceived) { [update] task, _ in
            update(task.countOfBytesReceived, task.countOfBytesExpectedToReceive)
        }
    }
}

private struct Pages: UIViewControllerRepresentable {
    let urls: [URL]
    @Binding var current: URL
    @Binding var pull: CGFloat
    let load: (URL) async throws -> URL
    let close: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIViewController(context: Context) -> UIPageViewController {
        let pager = UIPageViewController(transitionStyle: .scroll, navigationOrientation: .horizontal, options: [.interPageSpacing: 16])
        pager.dataSource = context.coordinator
        pager.delegate = context.coordinator
        pager.setViewControllers([context.coordinator.page(current)], direction: .forward, animated: false)
        // One touch, one axis: the paging scroll view waits for the pull to
        // decline, and the pull only takes drags that start mostly downward.
        let pull = UIPanGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.pull(_:)))
        pull.delegate = context.coordinator
        pager.view.addGestureRecognizer(pull)
        let scrolls = pager.view.subviews.compactMap { $0 as? UIScrollView }
        assert(!scrolls.isEmpty, "UIPageViewController no longer exposes its paging scroll view")
        for scroll in scrolls { scroll.panGestureRecognizer.require(toFail: pull) }
        return pager
    }

    func updateUIViewController(_ pager: UIPageViewController, context: Context) {
        context.coordinator.parent = self
    }

    @MainActor
    final class Coordinator: NSObject, UIPageViewControllerDataSource, UIPageViewControllerDelegate, UIGestureRecognizerDelegate {
        var parent: Pages
        init(_ parent: Pages) { self.parent = parent }

        func page(_ url: URL) -> UIViewController & Page {
            MediaPager.isVideo(url) ? PlayerPage(url: url, load: parent.load) : ZoomPage(url: url)
        }

        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer,
                  let page = (pan.view?.next as? UIPageViewController)?.viewControllers?.first,
                  (page as? ZoomPage)?.isZoomed != true else { return false }
            let velocity = pan.velocity(in: pan.view)
            return velocity.y > abs(velocity.x)
        }

        /// The image follows the finger and shrinks a little; letting go far
        /// enough down, or with a flick, closes the preview.
        @objc func pull(_ pan: UIPanGestureRecognizer) {
            guard let page = (pan.view?.next as? UIPageViewController)?.viewControllers?.first?.view else { return }
            let offset = pan.translation(in: pan.view)
            switch pan.state {
            case .changed:
                let scale = 1 - min(max(offset.y, 0) / 300, 1) * 0.3
                page.transform = CGAffineTransform(translationX: offset.x, y: offset.y).scaledBy(x: scale, y: scale)
                parent.pull = max(offset.y, 0)
            case .ended where offset.y > 100 || pan.velocity(in: pan.view).y > 800:
                parent.close()
            case .ended, .cancelled:
                UIView.animate(withDuration: 0.25) { page.transform = .identity }
                withAnimation(.snappy(duration: 0.25)) { parent.pull = 0 }
            default: break
            }
        }

        /// The neighbour `step` away, wrapping past either end.
        private func neighbour(of controller: UIViewController, step: Int) -> UIViewController? {
            let urls = parent.urls
            guard urls.count > 1, let index = urls.firstIndex(of: (controller as! Page).url) else { return nil }
            return page(urls[(index + step + urls.count) % urls.count])
        }

        func pageViewController(_ pager: UIPageViewController, viewControllerBefore controller: UIViewController) -> UIViewController? {
            neighbour(of: controller, step: -1)
        }

        func pageViewController(_ pager: UIPageViewController, viewControllerAfter controller: UIViewController) -> UIViewController? {
            neighbour(of: controller, step: 1)
        }

        func pageViewController(_ pager: UIPageViewController, didFinishAnimating finished: Bool, previousViewControllers: [UIViewController], transitionCompleted completed: Bool) {
            if let page = pager.viewControllers?.first as? Page { parent.current = page.url }
        }
    }
}

private protocol Page: UIViewController {
    var url: URL { get }
}

/// One image in a scroll view, for the pinch. Until it is zoomed there is
/// nothing to pan, so its own pan stays out of the way of paging and the pull.
private final class ZoomPage: UIViewController, Page, UIScrollViewDelegate {
    let url: URL
    private let scroll = UIScrollView()
    private let image = UIImageView()

    var isZoomed: Bool { scroll.zoomScale > 1 }

    init(url: URL) {
        self.url = url
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        scroll.frame = view.bounds
        scroll.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        scroll.delegate = self
        scroll.maximumZoomScale = 4
        scroll.panGestureRecognizer.isEnabled = false
        scroll.showsVerticalScrollIndicator = false
        scroll.showsHorizontalScrollIndicator = false
        scroll.contentInsetAdjustmentBehavior = .never
        if url.isFileURL {
            image.image = UIImage(contentsOfFile: url.path)
        } else {
            fetch()
        }
        image.contentMode = .scaleAspectFit
        image.frame = scroll.bounds
        image.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        image.accessibilityIdentifier = url.lastPathComponent
        scroll.addSubview(image)
        view.addSubview(scroll)
    }

    /// A Markdown image opens with its remote URL. If it can't load, the page
    /// says so and offers to try again, as a video's does.
    private func fetch() {
        Task {
            if let data = try? await URLSession.shared.data(from: url).0, let fetched = UIImage(data: data) {
                image.image = fetched
            } else {
                offerRetry(String(localized: "Couldn't load the image. Try again.")) { [weak self] in self?.fetch() }
            }
        }
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { image }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        scrollView.panGestureRecognizer.isEnabled = isZoomed
    }
}
/// One video with the system's playback controls; it pauses once swiped away.
/// A video not yet on disk is fetched when its page shows, behind a spinner;
/// if that fails, the page says so and offers to try again.
private final class PlayerPage: UIViewController, Page {
    let url: URL
    private let load: (URL) async throws -> URL
    private let player = AVPlayerViewController()

    init(url: URL, load: @escaping (URL) async throws -> URL) {
        self.url = url
        self.load = load
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        player.view.backgroundColor = .clear
        player.view.frame = view.bounds
        player.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        player.view.accessibilityIdentifier = url.lastPathComponent
        addChild(player)
        view.addSubview(player.view)
        player.didMove(toParent: self)
        Task { await show() }
    }

    /// Plays as soon as the video's start has been read, whether from its
    /// copy or streamed from its link; the spinner shows until then.
    private func show() async {
        let spinner = UIActivityIndicatorView(style: .large)
        spinner.color = .white
        centre(spinner)
        spinner.startAnimating()
        defer { spinner.removeFromSuperview() }
        guard let source = try? await load(url),
              case let asset = AVURLAsset(url: source), (try? await asset.load(.isPlayable)) == true else {
            offerRetry(String(localized: "Couldn't load the video. Try again.")) { [weak self] in Task { await self?.show() } }
            return
        }
        guard !LiveVoiceSession.deviceCallActive else {
            offerRetry(String(localized: "A voice call is already in progress.")) { [weak self] in Task { await self?.show() } }
            return
        }
        // The default category is muted by the silent switch, and voice input
        // leaves it on .record; a video plays its sound like Photos does.
        try? AVAudioSession.sharedInstance().setCategory(.playback)
        player.player = AVPlayer(playerItem: AVPlayerItem(asset: asset))
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        player.player?.pause()
        guard player.player != nil, !LiveVoiceSession.deviceCallActive else { return }
        // Music the video paused resumes in its own app.
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

private extension UIViewController {
    func centre(_ subview: UIView) {
        subview.center = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
        subview.autoresizingMask = [.flexibleTopMargin, .flexibleBottomMargin, .flexibleLeftMargin, .flexibleRightMargin]
        view.addSubview(subview)
    }

    /// `message` in the middle of the page; tapping it takes it away and calls `retry`.
    func offerRetry(_ message: String, retry: @escaping @MainActor () -> Void) {
        var config = UIButton.Configuration.plain()
        config.title = message
        config.image = UIImage(named: "lucide-rotate-cw")
        config.imagePlacement = .top
        config.imagePadding = 8
        config.baseForegroundColor = .white
        let button = UIButton(configuration: config, primaryAction: UIAction { action in
            (action.sender as? UIView)?.removeFromSuperview()
            retry()
        })
        button.sizeToFit()
        centre(button)
    }
}
#endif
