import Foundation
#if canImport(Rtcview)
import Rtcview
#endif

/// The desktop over WebRTC (#7718), as on Android: the Go viewer in apps/android/rtcview, which
/// scripts/bind-rtcview.sh binds into the app, answers the computer's offer and hands over H.264
/// access units for `H264Stream`. Its signals go over the desktop's WebSocket. A build without the
/// framework (visionOS, or the swiftc test builds) has no viewer, and the WebSocket keeps the desktop.
nonisolated final class DesktopRtc: RtcViewer, @unchecked Sendable {
    /// What the viewer has for the session, on the viewer's own threads.
    struct Events: Sendable {
        /// A signal for the computer, the JSON that goes in {"rtc":…}.
        var signal: @Sendable (String) -> Void
        /// One access unit in Annex B; the flag says it starts a picture with its parameter sets.
        var frame: @Sendable ([UInt8], Bool) -> Void
        /// The input channel is open.
        var open: @Sendable () -> Void
        /// The connection ended without `close()`.
        var lost: @Sendable () -> Void
    }

    #if canImport(Rtcview)
    static let available = true
    private let viewer: RtcviewViewer

    /// Nil when the viewer cannot use the servers the backend sent.
    init?(iceServers: String, events: Events) {
        guard let viewer = RtcviewNewViewer(iceServers, Listener(events), nil) else { return nil }
        self.viewer = viewer
    }

    /// A signal from the computer, the JSON inside its {"rtc":…}.
    func signal(_ json: String) { try? viewer.signal(json) }
    /// An input event; `lossy` goes on the hover channel. False when no channel took it.
    func send(_ text: String, lossy: Bool) -> Bool { viewer.send(text, lossy: lossy) }
    func keyframe() { viewer.keyframe() }
    func close() { viewer.close() }
    #else
    static let available = false
    init?(iceServers: String, events: Events) { nil }
    func signal(_ json: String) {}
    func send(_ text: String, lossy: Bool) -> Bool { false }
    func keyframe() {}
    func close() {}
    #endif

    /// Whether an RFB event may go on the lossy hover channel: only a pointer move with no button
    /// held, before (`held`) or now, as the next move says where the pointer is.
    static func lossy(_ bytes: [UInt8], held: UInt8) -> Bool {
        bytes.count == 6 && bytes[0] == 5 && bytes[1] | held == 0
    }

    /// An RFB pointer or key event as the computer's data channels take it, as Nuphos Desktop
    /// sends it; nil for any other message, which stays on the WebSocket.
    static func input(_ bytes: [UInt8]) -> String? {
        func be(_ at: Int, _ count: Int) -> UInt32 { bytes[at..<at + count].reduce(UInt32(0)) { $0 << 8 | UInt32($1) } }
        switch (bytes.first, bytes.count) {
        case (5, 6): return #"{"k":"p","x":\#(be(2, 2)),"y":\#(be(4, 2)),"b":\#(bytes[1])}"#
        case (4, 8): return #"{"k":"k","d":\#(bytes[1] != 0),"s":\#(be(4, 4))}"#
        default: return nil
        }
    }
}

#if canImport(Rtcview)
nonisolated private final class Listener: NSObject, RtcviewListenerProtocol, @unchecked Sendable {
    private let events: DesktopRtc.Events
    init(_ events: DesktopRtc.Events) { self.events = events }
    func signal(_ json: String?) { events.signal(json ?? "{}") }
    func frame(_ unit: Data?, key: Bool) { events.frame(Array(unit ?? Data()), key) }
    func open() { events.open() }
    func lost() { events.lost() }
}
#endif
