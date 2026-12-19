import Foundation
import Testing
@testable import nuphos_ios

/// The desktop viewer's protocol pieces, without UIKit: zlib, ZRLE, the RFB
/// handshake and update loop against a scripted server, the Diffie-Hellman
/// arithmetic and keysyms.
struct DesktopTests {
    @Test static func run() async throws {
        try inflate()
        try zrle()
        try await handshake()
        try await limits()
        try await signInRefused()
        try await video()
        try await fitWindow()
        try await pushed()
        try await quiet()
        h264()
        keysyms()
        rtcInput()
        rtcLossy()
        rtcLink()
        print("Desktop viewer tests passed")
    }

    static func hex(_ text: some StringProtocol) -> [UInt8] {
        var bytes: [UInt8] = []
        var index = text.startIndex
        while index < text.endIndex {
            let next = text.index(index, offsetBy: 2)
            bytes.append(UInt8(text[index..<next], radix: 16)!)
            index = next
        }
        return bytes
    }

    /// One zlib stream with sync and partial flushes, fed in uneven pieces that ignore the flush points.
    static func inflate() throws {
        let lines = try String(contentsOf: fixture("desktop-zlib.txt"), encoding: .utf8).split(separator: "\n")
        let expected = lines[0].split(separator: " ")
        let stream = lines.dropFirst().flatMap(hex)
        let inflater = ZlibStream()
        var output: [UInt8] = []
        var offset = 0
        var size = 1
        while offset < stream.count {
            let end = min(stream.count, offset + size)
            output += try inflater.inflate(Array(stream[offset..<end]))
            offset = end
            size = size * 7 % 1013 + 1
        }
        let fnv = output.reduce(UInt64(0xcbf2_9ce4_8422_2325)) { ($0 ^ UInt64($1)) &* 0x100_0000_01b3 }
        #expect(output.count == Int(expected[0])! && fnv == UInt64(expected[1])!, "inflated bytes differ")
    }

    static let red: UInt32 = 0xFF0000, blue: UInt32 = 0x0000FF, green: UInt32 = 0x00FF00

    /// A 70×3 rectangle: a 64-wide palette-RLE tile, then a 6-wide packed palette tile.
    static let zrleRect = hex("789c6a6260f8ff9f81a12185b1219289e13f1032ac08f903000000ffff")

    static func expectedRect() -> [UInt32] {
        var pixels = [UInt32](repeating: 0, count: 70 * 3)
        let tileA = [UInt32](repeating: red, count: 101) + [blue] + [UInt32](repeating: red, count: 90)
        let tileB: [UInt32] = [blue, green, blue, green, blue, green, green, blue, green, blue, green, blue] + [UInt32](repeating: blue, count: 6)
        for i in 0..<192 { pixels[(i / 64) * 70 + i % 64] = tileA[i] }
        for i in 0..<18 { pixels[(i / 6) * 70 + 64 + i % 6] = tileB[i] }
        return pixels
    }

    static func zrle() throws {
        let inflater = ZlibStream()
        let rect = try RFBDecode.zrle(try inflater.inflate(zrleRect), width: 70, height: 3)
        #expect(rect == expectedRect())
        let solid = try RFBDecode.zrle([1, 0x00, 0xFF, 0x00], width: 3, height: 2)
        #expect(solid == [UInt32](repeating: green, count: 6))
        let plainRLE = try RFBDecode.zrle([128, 0xFF, 0, 0, 2, 0, 0, 0xFF, 0], width: 4, height: 1)
        #expect(plainRLE == [blue, blue, blue, red])
        let raw = try RFBDecode.zrle([0, 0xFF, 0, 0, 0, 0xFF, 0], width: 2, height: 1)
        #expect(raw == [blue, green])
        #expect((try? RFBDecode.zrle([128, 0, 0, 0, 9], width: 2, height: 1)) == nil, "A run past the tile is corrupt")
        #expect((try? ZlibStream().inflate(zrleRect, limit: 10)) == nil, "More output than the rectangle can hold is refused")
    }

    final class Recorder: @unchecked Sendable {
        var sent: [UInt8] = []
        var frames: [RFBFramebuffer] = []
        var cursor: RFBCursor?
        var pointer: (Int, Int)?
        var size: (Int, Int)?
        var video: [(data: [UInt8], flags: Int)] = []
        var updates: [(bytes: Int, consumed: Int)] = []
        var name: String?
        var resized: (Int, Int)?
    }

    static func be16(_ value: Int) -> [UInt8] { [UInt8(value >> 8), UInt8(value & 0xFF)] }
    static func be32(_ value: Int) -> [UInt8] { [24, 16, 8, 0].map { UInt8(truncatingIfNeeded: value >> $0) } }
    static func rect(_ x: Int, _ y: Int, _ w: Int, _ h: Int, _ encoding: Int) -> [UInt8] {
        be16(x) + be16(y) + be16(w) + be16(h) + be32(encoding)
    }

    /// A TigerVNC-like server: no security, an 80×4 screen, then one update
    /// with every encoding the client asks for, split across odd chunks.
    static func handshake() async throws {
        let recorder = Recorder()
        let client = RFBClient(send: { recorder.sent += $0 }, handlers: .init(
            ready: { w, h in recorder.size = (w, h) },
            frame: { recorder.frames.append($0) },
            cursor: { recorder.cursor = $0 },
            pointer: { recorder.pointer = ($0, $1) },
            clipboard: { _ in },
            update: { bytes, _, _, consumed in recorder.updates.append((bytes, consumed)) }
        ))
        var server = Array("RFB 003.008\n".utf8) + [1, 1] + be32(0)
        server += be16(80) + be16(4) + [UInt8](repeating: 0, count: 16) + be32(3) + Array("Box".utf8)
        server += [0, 0] + be16(5)
        server += rect(0, 0, 70, 3, 16) + be32(zrleRect.count) + zrleRect
        server += rect(70, 0, 2, 1, 0) + [0, 0, 0xFF, 0, 0, 0xFF, 0, 0]
        server += rect(0, 3, 70, 1, 1) + be16(0) + be16(0)
        server += rect(1, 1, 2, 2, -239) + [UInt8](repeating: 0xFF, count: 16) + [0x80, 0x40]
        server += rect(40, 2, 0, 0, -232)
        let (chunks, input) = AsyncThrowingStream<[UInt8], Error>.makeStream()
        var offset = 0
        while offset < server.count {
            let end = min(server.count, offset + 5)
            input.yield(Array(server[offset..<end]))
            offset = end
        }
        input.finish()
        do {
            try await client.run(RFBByteStream(chunks))
            Issue.record("The stream ended, so the client must throw")
        } catch is RFBByteStream.Closed {}

        #expect(recorder.size! == (80, 4))
        #expect(recorder.updates.count == 1 && recorder.updates[0].consumed == server.count, "One update, reported once all its bytes were read")
        var expected = Array("RFB 003.008\n".utf8) + [1, 1] + RFBClient.pixelFormat
        expected += [2, 0] + be16(RFBClient.encodings.count) + RFBClient.encodings.flatMap { be32(Int($0)) }
        expected += RFBClient.updateRequest(incremental: false, width: 80, height: 4)
        expected += RFBClient.updateRequest(incremental: true, width: 80, height: 4)
        #expect(recorder.sent == expected, "client messages differ")

        let frame = recorder.frames.last!
        let rect = expectedRect()
        for y in 0..<3 {
            #expect(Array(frame.pixels[(y * 80)..<(y * 80 + 70)]) == Array(rect[(y * 70)..<(y * 70 + 70)]))
        }
        #expect(frame.pixels[70] == red && frame.pixels[71] == green)
        #expect(Array(frame.pixels[240..<310]) == Array(frame.pixels[0..<70]), "CopyRect copies row 0 to row 3")
        #expect(recorder.cursor!.pixels == [0xFFFF_FFFF, 0, 0, 0xFFFF_FFFF] && recorder.cursor!.hotX == 1)
        #expect(recorder.pointer! == (40, 2))
    }

    /// A server that announces a screen larger than the cap is refused before any allocation.
    static func limits() async throws {
        let client = RFBClient(send: { _ in }, handlers: .init(
            ready: { _, _ in }, frame: { _ in },
            cursor: { _ in }, pointer: { _, _ in }, clipboard: { _ in }
        ))
        let server = Array("RFB 003.008\n".utf8) + [1, 1] + be32(0) + be16(65535) + be16(65535)
        let (chunks, input) = AsyncThrowingStream<[UInt8], Error>.makeStream()
        input.yield(server)
        input.finish()
        do {
            try await client.run(RFBByteStream(chunks))
            Issue.record("A 65535×65535 screen must be refused")
        } catch RFBClient.Failure.unexpected {}
    }

    static func quietClient(_ recorder: Recorder) -> RFBClient {
        RFBClient(send: { recorder.sent += $0 }, handlers: .init(
            ready: { w, h in recorder.size = (w, h) }, frame: { recorder.frames.append($0) },
            cursor: { _ in }, pointer: { _, _ in }, clipboard: { _ in },
            video: { data, flags in recorder.video.append((data, flags)) }
        ))
    }

    static func run(_ client: RFBClient, against server: [UInt8]) async throws {
        let (chunks, input) = AsyncThrowingStream<[UInt8], Error>.makeStream()
        input.yield(server)
        input.finish()
        try await client.run(RFBByteStream(chunks))
    }

    /// A computer that only offers an account sign-in (Screen Sharing behind an older Nuphos) is refused, not asked.
    static func signInRefused() async throws {
        let recorder = Recorder()
        do {
            try await run(quietClient(recorder), against: Array("RFB 003.889\n".utf8) + [1, 30])
            Issue.record("Only security None is accepted")
        } catch RFBClient.Failure.needsSignIn {}
        #expect(recorder.sent == Array("RFB 003.008\n".utf8), "Nothing is answered to a sign-in it cannot do")
    }

    /// Open H.264 rectangles go to the video handler, and an update of only video paints no pixels.
    static func video() async throws {
        let recorder = Recorder()
        let payload: [UInt8] = [0, 0, 0, 1, 0x65, 1, 2, 3]
        var server = Array("RFB 003.008\n".utf8) + [1, 1] + be32(0)
        server += be16(16) + be16(8) + [UInt8](repeating: 0, count: 16) + be32(0)
        server += [0, 0] + be16(1) + rect(0, 0, 16, 8, 50) + be32(payload.count) + be32(1) + payload
        do {
            try await run(quietClient(recorder), against: server)
        } catch is RFBByteStream.Closed {}
        #expect(recorder.video.count == 1 && recorder.video[0].data == payload && recorder.video[0].flags == 1)
        #expect(recorder.frames.isEmpty, "No pixel frame for an update that only carried video")
        #expect(RFBClient.encodings.first == 50, "Open H.264 is asked for first")
    }

    /// A Mac's Nuphos host names itself, a fitted window's new size comes as DesktopSize before its
    /// frame, and the request for one is SetDesktopSize with screen 1.
    static func fitWindow() async throws {
        let recorder = Recorder()
        var handlers = RFBClient.Handlers(
            ready: { _, _ in }, frame: { _ in }, cursor: { _ in }, pointer: { _, _ in }, clipboard: { _ in },
            video: { data, flags in recorder.video.append((data, flags)) }
        )
        handlers.named = { recorder.name = $0 }
        handlers.resized = { w, h in recorder.resized = (w, h) }
        let client = RFBClient(send: { recorder.sent += $0 }, handlers: handlers)
        let payload: [UInt8] = [0, 0, 0, 1, 0x65, 1]
        var server = Array("RFB 003.008\n".utf8) + [1, 1] + be32(0)
        server += be16(16) + be16(8) + [UInt8](repeating: 0, count: 16) + be32(10) + Array("Nuphos Mac".utf8)
        server += [0, 0] + be16(2) + rect(0, 0, 32, 20, -223) + rect(0, 0, 32, 20, 50) + be32(payload.count) + be32(1) + payload
        do {
            try await run(client, against: server)
        } catch is RFBByteStream.Closed {}
        #expect(recorder.name.map(RFBClient.fitsWindows) == true, "The Mac host's name says it fits windows")
        #expect(recorder.resized.map { $0 == (32, 20) } == true && recorder.video.count == 1, "The frame fits the new size")
        #expect(!RFBClient.fitsWindows("Box"))
        let fit = RFBClient.setDesktopSize(width: 600, height: 400, window: true)
        #expect(fit == [251, 0] + be16(600) + be16(400) + [1, 0] + be32(1) + be16(0) + be16(0) + be16(600) + be16(400) + be32(0))
        #expect(RFBClient.setDesktopSize(width: 600, height: 400, window: false)[11] == 0, "Screen 0 is the whole display")
    }

    /// A server that offers continuous updates pushes frames without requests and fences them; once it
    /// ends them, the client asks for each frame again.
    static func pushed() async throws {
        let recorder = Recorder()
        let frame = [0, 0] + be16(1) + rect(0, 0, 1, 1, 0) + [0, 0, 0xFF, 0]
        var server = Array("RFB 003.008\n".utf8) + [1, 1] + be32(0)
        server += be16(16) + be16(8) + [UInt8](repeating: 0, count: 16) + be32(0)
        server += [150] + frame + [248, 0, 0, 0] + be32(1 << 31 | 2) + [1, 7] + [150] + frame
        do {
            try await run(quietClient(recorder), against: server)
        } catch is RFBByteStream.Closed {}
        var expected = Array("RFB 003.008\n".utf8) + [1, 1] + RFBClient.pixelFormat
        expected += [2, 0] + be16(RFBClient.encodings.count) + RFBClient.encodings.flatMap { be32(Int($0)) }
        expected += RFBClient.updateRequest(incremental: false, width: 16, height: 8)
        expected += RFBClient.continuousUpdates(width: 16, height: 8)
        expected += RFBClient.fence(flags: 2, payload: [7])
        expected += RFBClient.updateRequest(incremental: true, width: 16, height: 8)
        expected += RFBClient.updateRequest(incremental: true, width: 16, height: 8)
        #expect(recorder.sent == expected, "No request while pushed, the fence answered, requests again after the end")
        #expect(recorder.frames.count == 2)
    }

    /// While WebRTC has the picture (#7718), no update is asked for and no fence answered, so the
    /// server stops sending pictures, but its clipboard still arrives for Copy to phone.
    static func quiet() async throws {
        let recorder = Recorder()
        let clipboard = Recorder()
        let frame = [0, 0] + be16(1) + rect(0, 0, 1, 1, 0) + [0, 0, 0xFF, 0]
        var server = Array("RFB 003.008\n".utf8) + [1, 1] + be32(0)
        server += be16(16) + be16(8) + [UInt8](repeating: 0, count: 16) + be32(0)
        server += frame + [248, 0, 0, 0] + be32(1 << 31 | 2) + [1, 7] + [3, 0, 0, 0] + be32(2) + Array("hi".utf8)
        var handlers = RFBClient.Handlers(
            ready: { _, _ in }, frame: { recorder.frames.append($0) },
            cursor: { _ in }, pointer: { _, _ in }, clipboard: { clipboard.name = $0 }
        )
        handlers.quiet = { true }
        do {
            try await run(RFBClient(send: { recorder.sent += $0 }, handlers: handlers), against: server)
        } catch is RFBByteStream.Closed {}
        var expected = Array("RFB 003.008\n".utf8) + [1, 1] + RFBClient.pixelFormat
        expected += [2, 0] + be16(RFBClient.encodings.count) + RFBClient.encodings.flatMap { be32(Int($0)) }
        expected += RFBClient.updateRequest(incremental: false, width: 16, height: 8)
        #expect(recorder.sent == expected, "Nothing is asked for or answered while quiet")
        #expect(clipboard.name == "hi", "The remote's clipboard still arrives")
    }

    /// Annex B parsing, and that deltas wait for a keyframe with parameter sets.
    static func h264() {
        let sps = hex("27640028ac56806c0237ee6e04040404"), pps = hex("28ee3cb0")
        let start: [UInt8] = [0, 0, 0, 1]
        let units = H264Stream.units(start + sps + [0, 0, 1] + pps + start + [0x65, 9, 9])
        #expect(units == [sps, pps, [0x65, 9, 9]], "Three- and four-byte start codes both split units")
        let stream = H264Stream()
        #expect(stream.sample(start + [0x41, 1, 2]) == nil, "A delta before any keyframe is dropped")
        #expect(stream.sample(start + sps + start + pps + start + [0x65, 1, 2]) != nil, "A keyframe with SPS and PPS makes a sample")
        #expect(stream.sample(start + [0x41, 3, 4]) != nil, "Deltas follow once a keyframe came")
        stream.reset()
        #expect(stream.sample(start + [0x41, 5, 6]) == nil, "After a reset, deltas wait again")
    }

    static func keysyms() {
        #expect(RFBKeysym.character("a") == 0x61 && RFBKeysym.character("é") == 0xE9)
        #expect(RFBKeysym.character("中") == 0x0100_4E2D)
        #expect(RFBKeysym.character("\n") == RFBKeysym.return && RFBKeysym.character("\u{8}") == RFBKeysym.backspace)
        #expect(RFBKeysym.function(12) == 0xFFC9)
        #expect(RFBClient.clipboard("hi") == [6, 0, 0, 0, 0, 0, 0, 2, 0x68, 0x69])
        #expect(RFBClient.clipboard("中文😀") == nil, "Text with no Latin-1 would clear the remote clipboard")
        #expect(RFBClient.clipboard(String(repeating: "a", count: 256 * 1024)) == nil, "The relay ends the stream past 256 KiB")
        #expect(RFBClient.clipboard(String(repeating: "a", count: 256 * 1024 - 8))?.count == 256 * 1024)
        #expect(RFBKeysym.shortcut(mac: true) == RFBKeysym.command && RFBKeysym.shortcut(mac: false) == RFBKeysym.control)
        #expect(RFBClient.pointer(buttons: 0xFF, x: -3, y: 9) == [5, 0x7F, 0, 0, 0, 9], "Bit 7 would make the relay read an extended pointer event")
    }

    /// Pointer and key events go on WebRTC's data channels as Nuphos Desktop sends them (#7718).
    static func rtcInput() {
        #expect(DesktopRtc.input(RFBClient.pointer(buttons: 1, x: 1280, y: 700)) == #"{"k":"p","x":1280,"y":700,"b":1}"#)
        #expect(DesktopRtc.input(RFBClient.key(0x0100_4E2D, down: true)) == #"{"k":"k","d":true,"s":16797229}"#)
        #expect(DesktopRtc.input(RFBClient.key(RFBKeysym.return, down: false)) == #"{"k":"k","d":false,"s":65293}"#)
        #expect(DesktopRtc.input(RFBClient.clipboard("hi")!) == nil, "The clipboard stays on the WebSocket")
    }

    /// Only a move with no button held, before or now, goes on the lossy hover channel.
    static func rtcLossy() {
        #expect(DesktopRtc.lossy(RFBClient.pointer(buttons: 0, x: 1, y: 2), held: 0), "A plain move may be dropped")
        #expect(!DesktopRtc.lossy(RFBClient.pointer(buttons: 1, x: 1, y: 2), held: 0), "A press may not")
        #expect(!DesktopRtc.lossy(RFBClient.pointer(buttons: 1, x: 3, y: 4), held: 1), "Nor a drag")
        #expect(!DesktopRtc.lossy(RFBClient.pointer(buttons: 0, x: 3, y: 4), held: 1), "Nor the release that ends it")
        #expect(!DesktopRtc.lossy(RFBClient.key(0x61, down: true), held: 0), "Nor a key")
    }

    final class FakeViewer: RtcViewer, @unchecked Sendable {
        var signals: [String] = []
        var closes = 0
        func signal(_ json: String) { signals.append(json) }
        func close() { closes += 1 }
    }

    /// The WebRTC viewer of one connection: made once on config, fed signals, live on its first keyframe.
    static func rtcLink() {
        let config = #"{"rtc":{"kind":"config","iceServers":[{"urls":["stun:stun.example.com:3478"]}]}}"#
        let link = RtcLink<FakeViewer>()
        var made: [String] = []
        let make = { (servers: String) -> FakeViewer? in
            made.append(servers)
            return FakeViewer()
        }
        link.signaled(#"{"rtc":{"kind":"offer","sdp":"v=0"}}"#, make: make)
        #expect(link.viewer == nil && made.isEmpty, "A signal before config makes nothing")
        link.signaled(config, make: make)
        guard let viewer = link.viewer else {
            Issue.record("Config makes the viewer")
            return
        }
        #expect(made == [#"[{"urls":["stun:stun.example.com:3478"]}]"#], "The viewer gets the backend's ICE servers")
        link.signaled(#"{"rtc":{"kind":"config"}}"#, make: make)
        #expect(made.count == 1 && link.viewer === viewer, "A second config makes no second viewer")
        link.signaled(#"{"rtc":{"kind":"offer","sdp":"v=0"}}"#, make: make)
        link.signaled(#"{"t":"control"}"#, make: make)
        #expect(viewer.signals.count == 1 && viewer.signals[0].contains("offer"), "Signals after config go to the viewer, other JSON does not")
        #expect(link.show(key: false) == nil && !link.live, "Units before the first keyframe are dropped")
        #expect(link.show(key: true) == true && link.live, "The first keyframe starts the decoder over and makes the link live")
        #expect(link.show(key: true) == false && link.show(key: false) == false, "Live comes once; later units continue the stream")
        link.close()
        #expect(viewer.closes == 1 && link.viewer == nil, "Closing the link closes its viewer")
        link.signaled(config, make: make)
        #expect(made.count == 1, "No viewer is made after close")

        let racing = RtcLink<FakeViewer>()
        let late = FakeViewer()
        racing.signaled(config) { _ in
            racing.close()
            return late
        }
        #expect(late.closes == 1 && racing.viewer == nil, "A viewer made as the link closed is closed at once")
    }
}
