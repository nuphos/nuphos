// Serves this Mac's main display as a conversation's desktop, with no Mac
// account: the viewer reaches it only through the owner's authenticated relay.
//
//   mac-screen-host <socket-path> [--own-permissions]
//
// It speaks the part of RFB 3.8 the relay and both viewers already use, with
// security None, and sends the screen as Open H.264 rectangles (encoding 50).
// Capture and encoding follow Sill (github.com/Saffsanity/sill, Apache-2.0,
// Copyright 2026 Noah Saffer): ScreenCaptureKit at the display's size in
// points, VideoToolbox in real time with no frame reordering, a keyframe at
// least every 4 s, and only the newest frame kept, so a slow link shows the
// present rather than a queue. Unlike Sill it uses H.264, which noVNC in the
// Desktop app also decodes. It encodes a frame when the viewer asks for one,
// or, once a viewer that answers fences enables continuous updates, whenever
// the screen changes: a fence follows each pushed frame, and its answer times
// the round trip. A frame goes out only while the oldest unanswered one is
// younger than the shortest recent round trip plus QUEUED, and the bit rate
// falls when round trips grow, so pushing never builds a queue on a slow link
// either, however far away the viewer is. While the viewer moves the pointer
// it draws the cursor itself (the Cursor pseudo-encoding), so the cursor
// follows the hand with no round trip; otherwise the cursor is in the picture,
// where a viewer that only watches still sees it move.
//
// Needs Screen Recording (capture) and Accessibility (input) for the app that
// launches it, or for this host itself with --own-permissions.

import AppKit
import CoreMedia
import Darwin
import IOKit.pwr_mgt
import ScreenCaptureKit
import VideoToolbox
import os

setvbuf(stdout, nil, _IOLBF, 0)
// A viewer that leaves mid-write must not take the host down with it.
signal(SIGPIPE, SIG_IGN)

func fail(_ message: String) -> Never {
    fputs("mac-screen-host: \(message)\n", stderr)
    exit(1)
}

let arguments = CommandLine.arguments
guard arguments.count == 2 || (arguments.count == 3 && arguments[2] == "--own-permissions") else {
    fputs("usage: mac-screen-host <socket-path> [--own-permissions]\n", stderr)
    exit(64)
}
let socketPath = arguments[1]
/// Set in the copy --own-permissions starts: the pid of the Nuphos that started the first one.
let parentKey = "NUPHOS_MAC_SCREEN_PARENT"

@_silgen_name("responsibility_spawnattrs_setdisclaim")
func responsibility_spawnattrs_setdisclaim(_ attrs: UnsafeMutablePointer<posix_spawnattr_t?>, _ disclaim: Int32) -> Int32

nonisolated(unsafe) var disclaimedHost: pid_t = 0

/// macOS charges a child's Screen Recording and Accessibility to whoever is
/// responsible for it: under the CLI that is Terminal, or node under launchd.
/// This starts a copy of the host that disclaims that, so the grants are the
/// host's own, then passes SIGTERM on to it and exits as it does.
func runDisclaimed() -> Never {
    var attrs: posix_spawnattr_t?
    posix_spawnattr_init(&attrs)
    guard responsibility_spawnattrs_setdisclaim(&attrs, 1) == 0 else { fail("could not take its own permissions") }
    let path = Bundle.main.executablePath ?? arguments[0]
    var environment = ProcessInfo.processInfo.environment
    environment[parentKey] = String(getppid())
    let argv: [UnsafeMutablePointer<CChar>?] = [strdup(path), strdup(socketPath), nil]
    let envp: [UnsafeMutablePointer<CChar>?] = environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
    var pid: pid_t = 0
    let error = posix_spawn(&pid, path, nil, &attrs, argv, envp)
    guard error == 0 else { fail("could not start: \(String(cString: strerror(error)))") }
    disclaimedHost = pid
    signal(SIGTERM) { _ in kill(disclaimedHost, SIGTERM) }
    var status: Int32 = 0
    while waitpid(pid, &status, 0) == -1 && errno == EINTR {}
    // Exited normally: its code; killed by a signal: a failure.
    exit(status & 0x7f == 0 ? (status >> 8) & 0xff : 1)
}
if arguments.count == 3 { runDisclaimed() }
let ownPermissions = ProcessInfo.processInfo.environment[parentKey] != nil

// Nuphos started this host; only Nuphos may connect, and the host goes when Nuphos does.
let parent = ProcessInfo.processInfo.environment[parentKey].flatMap { pid_t($0) } ?? getppid()
let parentGone = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .main)
parentGone.setEventHandler { leave() }
parentGone.resume()
// Nuphos stops the host with SIGTERM (phone control switched off, the app quitting).
signal(SIGTERM, SIG_IGN)
let terminated = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
terminated.setEventHandler { leave() }
terminated.resume()

/// Every window fitted now, once each, so the host puts them back however it ends.
let fittedLock = NSLock()
nonisolated(unsafe) var fittedWindows: [FittedWindow] = []

func leave(_ code: Int32 = 0) -> Never {
    fittedLock.lock()
    let windows = fittedWindows
    fittedLock.unlock()
    for window in windows { window.restore() }
    exit(code)
}
// Nuphos went before the watch above began.
if kill(parent, 0) != 0 { exit(0) }

let permissionHolder = ownPermissions ? "mac-screen-host" : "Nuphos"
// Only Nuphos.app can be added with + and restarted by hand; the CLI starts a new host each time.
let screenRecordingFallback = ownPermissions ? "" : " If Nuphos is not in the list, click + to add it and turn it on, then quit and reopen Nuphos."
if !CGPreflightScreenCaptureAccess() {
    CGRequestScreenCaptureAccess()
    fail("Screen Recording is not allowed for \(permissionHolder) yet. Allow it on this Mac in System Settings > Privacy & Security > Screen & System Audio Recording.\(screenRecordingFallback)")
}
// Without it macOS drops every event the viewer sends, silently: a screen nobody can use.
if !AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary) {
    fail("Accessibility is not allowed for \(permissionHolder) yet. Allow it on this Mac in System Settings > Privacy & Security > Accessibility.")
}

// MARK: - Socket

nonisolated final class Connection: @unchecked Sendable {
    let fd: Int32
    private let writes = DispatchQueue(label: "mac-screen-host.write")
    /// Set on the write queue, so nothing is written to the fd once it may belong to another viewer.
    private var closed = false

    init(fd: Int32) { self.fd = fd }

    func read(_ count: Int) -> [UInt8]? {
        var out = [UInt8](repeating: 0, count: count)
        var got = 0
        while got < count {
            let n = out.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress! + got, count - got) }
            if n <= 0 { return nil }
            got += n
        }
        return out
    }

    func send(_ bytes: [UInt8]) {
        writes.async { [self] in
            guard !closed else { return }
            var sent = 0
            while sent < bytes.count {
                let n = bytes.withUnsafeBytes { Darwin.write(fd, $0.baseAddress! + sent, bytes.count - sent) }
                if n <= 0 { return }
                sent += n
            }
        }
    }

    /// Ends the `read` waiting for the viewer, whose thread then closes the connection.
    func hangUp() {
        writes.async { [self] in
            guard !closed else { return }
            shutdown(fd, SHUT_RDWR)
        }
    }

    func close() {
        writes.async { [self] in
            guard !closed else { return }
            closed = true
            Darwin.close(fd)
        }
    }
}

func be16(_ v: Int) -> [UInt8] { [UInt8(v >> 8 & 0xFF), UInt8(v & 0xFF)] }
func be32(_ v: Int) -> [UInt8] { [24, 16, 8, 0].map { UInt8(truncatingIfNeeded: v >> $0) } }

// MARK: - Encoder

/// H.264 in real time with Sill's settings. Each frame comes back as Annex B,
/// with the parameter sets in front of every keyframe.
nonisolated final class Encoder: @unchecked Sendable {
    private let session: VTCompressionSession

    /// Bits a second for RFB QualityLevel 0 to 9, the most the bit rate climbs to; a viewer that sets none gets level 6, noVNC's own default.
    static let bitrates = [500_000, 1_000_000, 1_500_000, 2_000_000, 3_000_000, 4_000_000, 6_000_000, 8_000_000, 10_000_000, 12_000_000]

    init(width: Int, height: Int, bitrate: Int) {
        var made: VTCompressionSession?
        func create(_ specification: CFDictionary?) -> OSStatus {
            VTCompressionSessionCreate(
                allocator: nil, width: Int32(width), height: Int32(height), codecType: kCMVideoCodecType_H264,
                encoderSpecification: specification, imageBufferAttributes: nil, compressedDataAllocator: nil,
                outputCallback: nil, refcon: nil, compressionSessionOut: &made)
        }
        // Low-latency rate control: no frame is held back, and each frame keeps to the bit rate.
        var status = create([kVTVideoEncoderSpecification_EnableLowLatencyRateControl: true] as CFDictionary)
        if status != noErr {
            fputs("mac-screen-host: no low-latency H.264 encoder (\(status)), using the standard one\n", stderr)
            status = create(nil)
        }
        guard status == noErr, let made else { fail("no H.264 encoder (\(status))") }
        session = made
        func set(_ key: CFString, _ value: CFTypeRef) { VTSessionSetProperty(made, key: key, value: value) }
        set(kVTCompressionPropertyKey_RealTime, kCFBooleanTrue)
        set(kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_High_AutoLevel)
        set(kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse)
        set(kVTCompressionPropertyKey_MaxKeyFrameInterval, 120 as CFNumber)
        set(kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, 4 as CFNumber)
        set(kVTCompressionPropertyKey_ExpectedFrameRate, 30 as CFNumber)
        self.bitrate(bitrate)
        VTCompressionSessionPrepareToEncodeFrames(made)
    }

    /// Bits a second, taken from the next frame on.
    func bitrate(_ rate: Int) {
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AverageBitRate, value: rate as CFNumber)
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_DataRateLimits, value: [rate / 8 * 2, 1] as CFArray)
    }

    /// The last reference to an encoder often goes in its own output callback: a viewer that left
    /// while a frame was in flight. Invalidating the session there frees what VideoToolbox is still
    /// emitting from, and the host crashed for every viewer (#6876). So the session ends here instead,
    /// once its frames are out, which also answers every encode still waiting for its frame.
    private static let teardown = DispatchQueue(label: "mac-screen-host.encoder-teardown")

    deinit {
        // Only the teardown queue touches it from here on.
        nonisolated(unsafe) let session = session
        Self.teardown.async {
            VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: .invalid)
            VTCompressionSessionInvalidate(session)
        }
    }

    func encode(_ image: CVPixelBuffer, at time: CMTime, keyframe: Bool, done: @escaping @Sendable ([UInt8]?) -> Void) {
        let options = keyframe ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
        let status = VTCompressionSessionEncodeFrame(
            session, imageBuffer: image, presentationTimeStamp: time, duration: .invalid,
            frameProperties: options, infoFlagsOut: nil
        ) { status, _, sample in
            guard status == noErr, let sample else { return done(nil) }
            done(Self.annexB(sample))
        }
        if status != noErr { done(nil) }
    }

    private static func annexB(_ sample: CMSampleBuffer) -> [UInt8]? {
        guard let block = CMSampleBufferGetDataBuffer(sample) else { return nil }
        let start: [UInt8] = [0, 0, 0, 1]
        var out: [UInt8] = []
        let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[CFString: Any]]
        let keyframe = attachments?.first?[kCMSampleAttachmentKey_NotSync] as? Bool != true
        if keyframe, let format = CMSampleBufferGetFormatDescription(sample) {
            var count = 0
            CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, parameterSetIndex: 0, parameterSetPointerOut: nil,
                                                               parameterSetSizeOut: nil, parameterSetCountOut: &count, nalUnitHeaderLengthOut: nil)
            for index in 0..<count {
                var pointer: UnsafePointer<UInt8>?
                var size = 0
                if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, parameterSetIndex: index, parameterSetPointerOut: &pointer,
                                                                      parameterSetSizeOut: &size, parameterSetCountOut: nil,
                                                                      nalUnitHeaderLengthOut: nil) == noErr, let pointer {
                    out += start + declaringNoReordering(Array(UnsafeBufferPointer(start: pointer, count: size)))
                }
            }
        }
        var length = 0
        var data: UnsafeMutablePointer<CChar>?
        guard CMBlockBufferGetDataPointer(block, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &length, dataPointerOut: &data) == noErr,
              let data else { return nil }
        let bytes = UnsafeRawPointer(data).assumingMemoryBound(to: UInt8.self)
        // The encoder writes 4-byte big-endian lengths before each unit; Annex B wants start codes.
        var offset = 0
        while offset + 4 <= length {
            let size = Int(bytes[offset]) << 24 | Int(bytes[offset + 1]) << 16 | Int(bytes[offset + 2]) << 8 | Int(bytes[offset + 3])
            offset += 4
            guard size > 0, offset + size <= length else { break }
            out += start + Array(UnsafeBufferPointer(start: bytes + offset, count: size))
            offset += size
        }
        return out
    }
}

/// The SPS among a keyframe's parameter sets, saying that frames are never
/// reordered, which the encoder already guarantees (AllowFrameReordering is
/// off) but does not write down. Without it a Mac's hardware decoder, the
/// Desktop viewer's in Chromium, keeps every frame until its buffer fills,
/// while noVNC waits for each frame before asking for the next: the viewer
/// never shows one (#2954). Adds the VUI's bitstream_restriction with
/// max_num_reorder_frames 0. Any other unit, or an SPS laid out otherwise, is
/// returned as it is.
func declaringNoReordering(_ unit: [UInt8]) -> [UInt8] {
    struct Unreadable: Error {}
    guard unit.first.map({ $0 & 0x1F == 7 }) == true else { return unit }
    // The payload without its emulation prevention bytes.
    var raw: [UInt8] = []
    var zeros = 0
    for byte in unit.dropFirst() {
        if zeros >= 2, byte == 3 { zeros = 0; continue }
        raw.append(byte)
        zeros = byte == 0 ? zeros + 1 : 0
    }
    var at = 0
    func bits(_ count: Int) throws -> Int {
        var value = 0
        for _ in 0..<count {
            guard at < raw.count * 8 else { throw Unreadable() }
            value = value << 1 | Int(raw[at >> 3] >> (7 - UInt8(at & 7)) & 1)
            at += 1
        }
        return value
    }
    func golomb() throws -> Int {
        var length = 0
        while try bits(1) == 0 {
            length += 1
            if length > 31 { throw Unreadable() }
        }
        return (1 << length) - 1 + (try bits(length))
    }
    // H.264 7.3.2.1.1 and E.1.1, up to the flag this sets.
    let restriction: Int
    let references: Int
    do {
        let profile = try bits(8)
        _ = try bits(16)  // constraint flags and level
        _ = try golomb()  // seq_parameter_set_id
        if [100, 110, 122, 244, 44, 83, 86, 118, 128].contains(profile) {
            if try golomb() == 3 { _ = try bits(1) }  // chroma format
            _ = try golomb(); _ = try golomb(); _ = try bits(1)  // bit depths, transform bypass
            guard try bits(1) == 0 else { return unit }  // scaling matrices
        }
        _ = try golomb()  // log2_max_frame_num
        // pic_order_cnt_type 2 already means display order is decode order.
        guard try golomb() == 0 else { return unit }
        _ = try golomb()  // log2_max_pic_order_cnt_lsb
        references = try golomb()
        _ = try bits(1); _ = try golomb(); _ = try golomb()  // gaps, width, height
        if try bits(1) == 0 { _ = try bits(1) }  // frame_mbs_only
        _ = try bits(1)  // direct_8x8_inference
        if try bits(1) == 1 { for _ in 0..<4 { _ = try golomb() } }  // cropping
        guard try bits(1) == 1 else { return unit }  // VUI
        if try bits(1) == 1, try bits(8) == 255 { _ = try bits(32) }  // aspect ratio
        if try bits(1) == 1 { _ = try bits(1) }  // overscan
        if try bits(1) == 1 { _ = try bits(4); if try bits(1) == 1 { _ = try bits(24) } }  // video signal
        if try bits(1) == 1 { _ = try golomb(); _ = try golomb() }  // chroma location
        if try bits(1) == 1 { _ = try bits(32); _ = try bits(32); _ = try bits(1) }  // timing
        guard try bits(2) == 0 else { return unit }  // HRD parameters
        _ = try bits(1)  // pic_struct_present
        restriction = at
        guard try bits(1) == 0 else { return unit }  // restricted already
    } catch {
        return unit
    }
    var out = (0..<restriction).map { Int(raw[$0 >> 3] >> (7 - UInt8($0 & 7)) & 1) }
    func put(_ value: Int, _ count: Int) { for shift in (0..<count).reversed() { out.append(value >> shift & 1) } }
    func putGolomb(_ value: Int) {
        let length = Int.bitWidth - (value + 1).leadingZeroBitCount
        put(0, length - 1)
        put(value + 1, length)
    }
    // The flag; motion vectors may cross picture edges; no byte, bit or vector
    // limits (the defaults); no reordering; a buffer of the reference frames.
    put(0b11, 2)
    for value in [2, 1, 15, 15, 0, references] { putGolomb(value) }
    put(1, 1)  // rbsp_stop_one_bit
    while out.count % 8 != 0 { out.append(0) }
    var result = [unit[0]]
    zeros = 0
    for start in stride(from: 0, to: out.count, by: 8) {
        let byte = UInt8(out[start..<start + 8].reduce(0) { $0 << 1 | $1 })
        if zeros >= 2, byte <= 3 { result.append(3); zeros = 0 }
        result.append(byte)
        zeros = byte == 0 ? zeros + 1 : 0
    }
    return result
}

// MARK: - Input

/// RFB pointer and key events as the Mac's own: clicks counted the way the
/// system counts them, the wheel as pixel scrolls, and text as Unicode so any
/// script types, whatever the keyboard layout.
nonisolated final class Input: @unchecked Sendable {
    private var buttons: UInt8 = 0
    private var point = CGPoint.zero
    private var flags: CGEventFlags = []
    private var lastDown: (time: TimeInterval, point: CGPoint, count: Int64) = (0, .zero, 0)
    private let source = CGEventSource(stateID: .hidSystemState)
    /// Where the picture's top-left is on the Mac: the display's, or the fitted window's.
    var origin: () -> CGPoint = { .zero }

    func pointer(mask: UInt8, x: Int, y: Int) {
        let origin = origin()
        point = CGPoint(x: origin.x + CGFloat(x), y: origin.y + CGFloat(y))
        let changed = mask ^ buttons
        for (bit, down, up, button) in [(UInt8(1), CGEventType.leftMouseDown, CGEventType.leftMouseUp, CGMouseButton.left),
                                        (4, .rightMouseDown, .rightMouseUp, .right)] where changed & bit != 0 {
            let pressed = mask & bit != 0
            if pressed {
                let now = ProcessInfo.processInfo.systemUptime
                let near = hypot(point.x - lastDown.point.x, point.y - lastDown.point.y) < 12
                lastDown = (now, point, now - lastDown.time < 0.35 && near ? lastDown.count + 1 : 1)
            }
            let event = CGEvent(mouseEventSource: source, mouseType: pressed ? down : up, mouseCursorPosition: point, mouseButton: button)
            event?.setIntegerValueField(.mouseEventClickState, value: lastDown.count)
            event?.flags = flags
            event?.post(tap: .cghidEventTap)
        }
        for (bit, dy, dx) in [(UInt8(8), Int32(24), Int32(0)), (16, -24, 0), (32, 0, 24), (64, 0, -24)]
        where mask & bit != 0 && buttons & bit == 0 {
            CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0)?.post(tap: .cghidEventTap)
        }
        if changed & 5 == 0 {
            let type: CGEventType = mask & 1 != 0 ? .leftMouseDragged : mask & 4 != 0 ? .rightMouseDragged : .mouseMoved
            let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: mask & 4 != 0 ? .right : .left)
            event?.flags = flags
            event?.post(tap: .cghidEventTap)
        }
        buttons = mask & 0x07
    }

    private static let modifiers: [UInt32: (CGEventFlags, CGKeyCode)] = [
        0xFFE1: (.maskShift, 56), 0xFFE2: (.maskShift, 60), 0xFFE3: (.maskControl, 59), 0xFFE4: (.maskControl, 62),
        0xFFE9: (.maskAlternate, 58), 0xFFEA: (.maskAlternate, 61), 0xFFE7: (.maskCommand, 55), 0xFFE8: (.maskCommand, 54),
        0xFFEB: (.maskCommand, 55), 0xFFEC: (.maskCommand, 54),
    ]

    private static let keys: [UInt32: CGKeyCode] = [
        0xFF0D: 36, 0xFF09: 48, 0xFF08: 51, 0xFF1B: 53, 0xFFFF: 117, 0xFF51: 123, 0xFF53: 124, 0xFF54: 125, 0xFF52: 126,
        0xFF50: 115, 0xFF57: 119, 0xFF55: 116, 0xFF56: 121, 0x20: 49,
        0xFFBE: 122, 0xFFBF: 120, 0xFFC0: 99, 0xFFC1: 118, 0xFFC2: 96, 0xFFC3: 97, 0xFFC4: 98, 0xFFC5: 100,
        0xFFC6: 101, 0xFFC7: 109, 0xFFC8: 103, 0xFFC9: 111,
    ]

    /// US-layout key codes, for characters typed with ⌘, ⌃ or ⌥ held: shortcuts follow key positions.
    private static let ansi: [Character: CGKeyCode] = {
        var map: [Character: CGKeyCode] = [:]
        let codes: [(String, [CGKeyCode])] = [
            ("asdfhgzxcv", [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]), ("bqweryt", [11, 12, 13, 14, 15, 16, 17]),
            ("123465", [18, 19, 20, 21, 22, 23]), ("=97-80]ou[ip", [24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35]),
            ("lj'k;\\,/nm.`", [37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 50]),
        ]
        for (characters, keyCodes) in codes { for (c, k) in zip(characters, keyCodes) { map[c] = k } }
        return map
    }()

    func key(_ keysym: UInt32, down: Bool) {
        if let (flag, code) = Self.modifiers[keysym] {
            if down { flags.insert(flag) } else { flags.remove(flag) }
            let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
            event?.type = .flagsChanged
            event?.flags = flags
            event?.post(tap: .cghidEventTap)
            return
        }
        if let code = Self.keys[keysym] { return post(code, down) }
        let scalar = keysym >= 0x0100_0000 ? keysym - 0x0100_0000 : keysym
        guard let unicode = Unicode.Scalar(scalar) else { return }
        let character = Character(unicode)
        if !flags.isDisjoint(with: [.maskCommand, .maskControl, .maskAlternate]),
           let code = Self.ansi[Character(character.lowercased())] {
            return post(code, down)
        }
        guard down else { return }
        // Typed text goes as the characters themselves, so it does not depend on the Mac's layout.
        let units = Array(String(character).utf16)
        for pressed in [true, false] {
            let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: pressed)
            event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
            event?.post(tap: .cghidEventTap)
        }
    }

    private func post(_ code: CGKeyCode, _ down: Bool) {
        let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
        event?.flags = flags
        event?.post(tap: .cghidEventTap)
    }
}

// MARK: - A fitted window

/// The frontmost app's focused window, resized through Accessibility (public API, as Sill's
/// WindowSizer does) to the size a viewer's pane asks for, and put back where it was afterwards.
nonisolated final class FittedWindow: @unchecked Sendable {
    let element: AXUIElement
    let pid: pid_t
    let before: CGRect

    private init(element: AXUIElement, pid: pid_t, before: CGRect) {
        self.element = element
        self.pid = pid
        self.before = before
    }

    /// The frontmost app's window at `size` points, kept on `display`; nil when there is none or
    /// Accessibility is off. An app may keep a size of its own; `frame` says what it took.
    static func fit(_ size: CGSize, on display: CGRect, keeping old: FittedWindow?) -> FittedWindow? {
        guard AXIsProcessTrusted(), let app = NSWorkspace.shared.frontmostApplication,
              app.processIdentifier != getpid(), app.processIdentifier != parent else { return old }
        let pid = app.processIdentifier
        let axApp = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(axApp, 1)
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(axApp, kAXFocusedWindowAttribute as CFString, &value) == .success
                || AXUIElementCopyAttributeValue(axApp, kAXMainWindowAttribute as CFString, &value) == .success,
              let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return old }
        let element = value as! AXUIElement
        AXUIElementSetMessagingTimeout(element, 1)
        fittedLock.lock()
        defer { fittedLock.unlock() }
        guard let current = frame(of: element) else { return nil }
        // The same window keeps the frame it had before the first fit, whichever connection made
        // that one: a viewer's own and the one WebRTC captures fit it in turn (#7903).
        let same = fittedWindows.firstIndex { CFEqual($0.element, element) }.map { fittedWindows.remove(at: $0) }
        let window = FittedWindow(element: element, pid: pid, before: same?.before ?? current)
        fittedWindows.append(window)
        // Top-left stays, unless the new size would hang off the display.
        var origin = current.origin
        origin.x = max(display.minX, min(origin.x, display.maxX - size.width))
        origin.y = max(display.minY + 25, min(origin.y, display.maxY - size.height))
        window.set(CGRect(origin: origin, size: size))
        return window
    }

    var frame: CGRect? { Self.frame(of: element) }

    /// Back where it was, unless a later fit of the same window has that to do.
    func restore() {
        fittedLock.lock()
        defer { fittedLock.unlock() }
        guard let index = fittedWindows.firstIndex(where: { $0 === self }) else { return }
        fittedWindows.remove(at: index)
        set(before)
    }

    private func set(_ rect: CGRect) {
        var origin = rect.origin, size = rect.size
        if let position = AXValueCreate(.cgPoint, &origin) { AXUIElementSetAttributeValue(element, kAXPositionAttribute as CFString, position) }
        if let value = AXValueCreate(.cgSize, &size) { AXUIElementSetAttributeValue(element, kAXSizeAttribute as CFString, value) }
    }

    private static func frame(of element: AXUIElement) -> CGRect? {
        var position: CFTypeRef?, size: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXPositionAttribute as CFString, &position) == .success,
              AXUIElementCopyAttributeValue(element, kAXSizeAttribute as CFString, &size) == .success,
              let position, let size else { return nil }
        var origin = CGPoint.zero, extent = CGSize.zero
        AXValueGetValue(position as! AXValue, .cgPoint, &origin)
        AXValueGetValue(size as! AXValue, .cgSize, &extent)
        return CGRect(origin: origin, size: extent)
    }

    /// The capture's window for this one: the app's on-screen window whose frame is nearest.
    func captureWindow() -> SCWindow? {
        let done = DispatchSemaphore(value: 0)
        nonisolated(unsafe) var windows: [SCWindow] = []
        SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: true) { content, _ in
            windows = content?.windows ?? []
            done.signal()
        }
        done.wait()
        guard let frame else { return nil }
        return windows
            .filter { $0.owningApplication?.processID == pid && $0.windowLayer == 0 }
            .min { abs($0.frame.minX - frame.minX) + abs($0.frame.minY - frame.minY) < abs($1.frame.minX - frame.minX) + abs($1.frame.minY - frame.minY) }
    }
}

// MARK: - One viewer

/// The shortest round trip in the last 10 to 20 seconds: the link with nothing queued on it,
/// learned again when the route changes or after 20 quiet seconds.
struct Shortest {
    private var current = Double.infinity, previous = Double.infinity, since: TimeInterval = 0

    var value: TimeInterval? { min(current, previous).isFinite ? min(current, previous) : nil }

    mutating func add(_ trip: TimeInterval, at now: TimeInterval) {
        if now - since > 10 { (previous, current, since) = (now - since > 20 ? .infinity : current, .infinity, now) }
        current = min(current, trip)
    }
}

/// A FramebufferUpdate with one Cursor pseudo-encoding rectangle: colours in the pixel format the
/// handshake declared (blue, green, red, unused), then a bit mask of the pixels that are drawn.
func cursorUpdate(hotspot: (x: Int, y: Int), width: Int, height: Int, pixels: [UInt8], mask: [UInt8]) -> [UInt8] {
    [0, 0] + be16(1) + be16(hotspot.x) + be16(hotspot.y) + be16(width) + be16(height) + be32(-239) + pixels + mask
}

/// The Mac's cursor as it looks now, at its size in points, as the picture is.
func currentCursor() -> [UInt8]? {
    guard let cursor = NSCursor.currentSystem else { return nil }
    let w = Int(cursor.image.size.width.rounded(.up)), h = Int(cursor.image.size.height.rounded(.up))
    guard (1...256).contains(w), (1...256).contains(h),
          let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4,
                                        hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: w * 4, bitsPerPixel: 32),
          let context = NSGraphicsContext(bitmapImageRep: bitmap), let data = bitmap.bitmapData else { return nil }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    cursor.image.draw(in: NSRect(x: 0, y: 0, width: w, height: h))
    NSGraphicsContext.restoreGraphicsState()
    let row = (w + 7) / 8
    var pixels: [UInt8] = [], mask = [UInt8](repeating: 0, count: row * h)
    pixels.reserveCapacity(w * h * 4)
    for y in 0..<h {
        for x in 0..<w {
            let rgba = data + (y * w + x) * 4
            pixels += [rgba[2], rgba[1], rgba[0], 0]
            if rgba[3] > 127 { mask[y * row + x / 8] |= 0x80 >> UInt8(x & 7) }
        }
    }
    let hotspot = (x: min(Int(cursor.hotSpot.x), w - 1), y: min(Int(cursor.hotSpot.y), h - 1))
    return cursorUpdate(hotspot: hotspot, width: w, height: h, pixels: pixels, mask: mask)
}

nonisolated final class Viewer: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let connection: Connection
    private let display: SCDisplay
    private var width: Int
    private var height: Int
    /// Set while a window, not the whole display, is shown.
    private var fitted: FittedWindow?
    /// The next update starts with the picture's new size.
    private var resized = false
    private let lock = NSLock()
    private let input = Input()
    private var encoder: Encoder?
    private var stream: SCStream?
    private var latest: (image: CVPixelBuffer, time: CMTime)?
    private var fresh = false
    private var wanted = false
    private var keyframe = true
    private var encoding = false
    /// The viewer answers fences, so it was offered continuous updates.
    private var fenced = false
    /// It enabled them: frames are pushed as the screen changes.
    private var continuous = false
    /// When each pushed frame went out, and whether it was a keyframe, oldest first: the viewer
    /// answers their fences in order.
    private var unanswered: [(sent: TimeInterval, key: Bool)] = []
    private var shortest = Shortest()
    /// The most a pushed frame may wait in queues on the way, beyond the shortest round trip.
    private static let QUEUED = 0.1
    private static let LOWEST = 1_000_000
    /// The most the bit rate climbs to, from the viewer's QualityLevel: over WebRTC, what the link has room for.
    private var highest = Encoder.bitrates[6]
    private var bitrate = Encoder.bitrates[6]
    private var lastCut: TimeInterval = 0
    /// The viewer can draw the cursor itself (it asked for the Cursor pseudo-encoding).
    private var drawsCursor = false
    /// When the viewer last pointed, while it draws the cursor; nil while the cursor is in the picture.
    private var pointing: TimeInterval?
    /// Keeps the viewer's cursor in the Mac's shape while it draws it.
    private var cursorWatch: DispatchSourceTimer?
    private let queue = DispatchQueue(label: "mac-screen-host.capture")

    init(connection: Connection, display: SCDisplay) {
        self.connection = connection
        self.display = display
        width = display.width & ~1
        height = display.height & ~1
        super.init()
        let displayOrigin = CGDisplayBounds(display.displayID).origin
        input.origin = { [weak self] in self?.fittedOrigin() ?? displayOrigin }
    }

    private func fittedOrigin() -> CGPoint? {
        lock.lock()
        let window = fitted
        lock.unlock()
        return window?.frame?.origin
    }

    func run() {
        guard handshake() else { return finish() }
        startCapture()
        while let type = connection.read(1)?.first {
            switch type {
            case 0: guard connection.read(19) != nil else { return finish() }
            case 2:
                guard let head = connection.read(3), let list = connection.read((Int(head[1]) << 8 | Int(head[2])) * 4) else { return finish() }
                let encodings = stride(from: 0, to: list.count, by: 4).map { at in
                    Int32(bitPattern: list[at..<at + 4].reduce(0) { $0 << 8 | UInt32($1) })
                }
                let level = encodings.last(where: { (-32 ... -23).contains($0) })
                lock.lock()
                // The bit rate starts again there: a viewer that answers no fences, as over WebRTC, has no other way up.
                if let level { highest = Encoder.bitrates[Int(level + 32)]; bitrate = highest }
                let (retune, rate) = (level == nil ? nil : encoder, bitrate)
                // Fence and ContinuousUpdates: EndOfContinuousUpdates, once, says the viewer may enable them.
                let offer = !fenced && encodings.contains(-312) && encodings.contains(-313)
                if offer { fenced = true }
                drawsCursor = encodings.contains(-239)
                lock.unlock()
                // Not under the lock: setting it waits on the encoder, whose output takes the lock.
                retune?.bitrate(rate)
                if offer { connection.send([150]) }
            case 150:
                guard let enable = connection.read(9) else { return finish() }
                lock.lock()
                continuous = fenced && enable[0] != 0
                if !continuous { unanswered = [] }
                let stopped = !continuous
                lock.unlock()
                if stopped { connection.send([150]) }
                pump()
            case 248:
                guard let head = connection.read(8), let payload = connection.read(Int(head[7])) else { return finish() }
                let flags = UInt32(head[3]) << 24 | UInt32(head[4]) << 16 | UInt32(head[5]) << 8 | UInt32(head[6])
                if flags & 1 << 31 != 0 {
                    // Messages are handled in order, so blocking before and after holds already.
                    connection.send([248, 0, 0, 0] + be32(Int(flags & 3)) + [head[7]] + payload)
                } else {
                    lock.lock()
                    let rate = unanswered.isEmpty ? nil : answered(unanswered.removeFirst())
                    let encoder = encoder
                    lock.unlock()
                    // Not under the lock: setting it waits on the encoder, whose output takes the lock.
                    if let rate { encoder?.bitrate(rate) }
                    pump()
                }
            case 3:
                guard let request = connection.read(9) else { return finish() }
                lock.lock()
                wanted = true
                if request[0] == 0 { keyframe = true; fresh = latest != nil }
                lock.unlock()
                pump()
            case 4:
                guard let event = connection.read(7) else { return finish() }
                input.key(UInt32(event[3]) << 24 | UInt32(event[4]) << 16 | UInt32(event[5]) << 8 | UInt32(event[6]), down: event[0] != 0)
            case 5:
                guard let event = connection.read(5) else { return finish() }
                lock.lock()
                let handing = drawsCursor && pointing == nil
                if drawsCursor { pointing = ProcessInfo.processInfo.systemUptime }
                lock.unlock()
                if handing { handCursor() }
                input.pointer(mask: event[0], x: Int(event[1]) << 8 | Int(event[2]), y: Int(event[3]) << 8 | Int(event[4]))
            case 251:
                // SetDesktopSize: screen 1 at w×h fits the frontmost window to it; anything else shows the display.
                guard let head = connection.read(7) else { return finish() }
                let count = Int(head[5])
                guard count <= 16, let screens = connection.read(count * 16) else { return finish() }
                let w = Int(head[1]) << 8 | Int(head[2]), h = Int(head[3]) << 8 | Int(head[4])
                let id = count > 0 ? Int(screens[0]) << 24 | Int(screens[1]) << 16 | Int(screens[2]) << 8 | Int(screens[3]) : 0
                show(window: id == 1 && w >= 64 && h >= 64 ? CGSize(width: w, height: h) : nil)
            case 6:
                guard let head = connection.read(7) else { return finish() }
                let length = Int(head[3]) << 24 | Int(head[4]) << 16 | Int(head[5]) << 8 | Int(head[6])
                guard length < 1 << 20, connection.read(length) != nil else { return finish() }
            default:
                return finish()
            }
        }
        finish()
    }

    private func handshake() -> Bool {
        connection.send(Array("RFB 003.008\n".utf8))
        guard connection.read(12) != nil else { return false }
        connection.send([1, 1])
        guard connection.read(1) == [1] else { return false }
        connection.send(be32(0))
        guard connection.read(1) != nil else { return false }
        // The name tells a Nuphos viewer it can ask for one window fitted to its pane (SetDesktopSize).
        let name = Array("Nuphos Mac".utf8)
        connection.send(be16(width) + be16(height) + [32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0] + be32(name.count) + name)
        return true
    }

    /// Called with the lock held.
    private func configuration() -> SCStreamConfiguration {
        let config = SCStreamConfiguration()
        config.width = width
        config.height = height
        config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
        config.minimumFrameInterval = CMTime(value: 1, timescale: 30)
        config.queueDepth = 5
        config.showsCursor = pointing == nil
        config.colorSpaceName = CGColorSpace.sRGB
        return config
    }

    private func startCapture(window: SCWindow? = nil) {
        lock.lock()
        let config = configuration()
        lock.unlock()
        let filter = window.map { SCContentFilter(desktopIndependentWindow: $0) } ?? SCContentFilter(display: display, excludingWindows: [])
        nonisolated(unsafe) let stream = SCStream(filter: filter, configuration: config, delegate: self)
        do {
            try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        } catch {
            fputs("mac-screen-host: capture output failed: \(error)\n", stderr)
            return connection.hangUp()
        }
        lock.lock()
        self.stream = stream
        encoder = Encoder(width: width, height: height, bitrate: bitrate)
        latest = nil
        keyframe = true
        lock.unlock()
        stream.startCapture { [weak self] error in
            if let error { self?.stream(stream, didStopWithError: error) }
        }
        // A capture can start and never deliver a frame, with no error to log (#6471).
        queue.asyncAfter(deadline: .now() + 5) { [weak self] in
            guard let self else { return }
            lock.lock()
            let silent = stream === self.stream && latest == nil
            lock.unlock()
            if silent { os_log(.error, "capture started, but no frame after 5 s (screen locked: %{public}d, display asleep: %{public}d)", screenIsLocked(), CGDisplayIsAsleep(display.displayID) != 0) }
        }
    }

    /// The capture did not start, or macOS stopped it: no picture comes any more, so the viewer is
    /// let go and connects again, instead of keeping the last one (#7873).
    func stream(_ stream: SCStream, didStopWithError error: any Error) {
        os_log(.error, "capture failed: %{public}@", "\(error)")
        // Stop Sharing, on this Mac: over for every viewer. The code tells Nuphos not to start again
        // for one that only reconnects (startHost in mac-screen.ts).
        if (error as? SCStreamError)?.code == .userStopped { leave(3) }
        lock.lock()
        let current = stream === self.stream
        lock.unlock()
        if current { connection.hangUp() }
    }

    /// One window fitted to `size` points, or with nil the whole display; the stream restarts at the
    /// new size, which the next update announces.
    private func show(window size: CGSize?) {
        let bounds = CGDisplayBounds(display.displayID)
        var window: SCWindow?
        lock.lock()
        let old = fitted
        lock.unlock()
        var next: FittedWindow?
        if let size {
            next = FittedWindow.fit(size, on: bounds, keeping: old)
            usleep(150_000) // The app takes its new size.
            window = next?.captureWindow()
            if window == nil {
                next?.restore()
                next = nil
            }
        }
        if next !== old { old?.restore() }
        let frame = window.map(\.frame) ?? bounds
        lock.lock()
        let replaced = stream
        stream = nil
        fitted = next
        width = max(Int(frame.width.rounded()) & ~1, 2)
        height = max(Int(frame.height.rounded()) & ~1, 2)
        resized = true
        lock.unlock()
        replaced?.stopCapture { _ in }
        startCapture(window: window)
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, let image = CMSampleBufferGetImageBuffer(sample),
              let info = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let status = (info.first?[.status] as? Int).flatMap(SCFrameStatus.init(rawValue:)), status == .complete else { return }
        lock.lock()
        guard stream === self.stream else { return lock.unlock() }
        latest = (image, CMSampleBufferGetPresentationTimeStamp(sample))
        fresh = true
        lock.unlock()
        pump()
    }

    /// The viewer pointed for the first time in a while: the cursor leaves the picture and the
    /// viewer draws it, in the Mac's shape, until it has not pointed for 3 s and the cursor goes
    /// back into the picture, where a viewer that only watches sees it.
    private func handCursor() {
        restream()
        var shape: [UInt8] = []
        let watch = DispatchSource.makeTimerSource(queue: .main)
        watch.schedule(deadline: .now(), repeating: 0.05)
        watch.setEventHandler { [weak self] in
            guard let self else { return }
            lock.lock()
            let done = !drawsCursor || ProcessInfo.processInfo.systemUptime - (pointing ?? 0) > 3
            if done { pointing = nil; cursorWatch?.cancel(); cursorWatch = nil }
            lock.unlock()
            if done {
                restream()
                // Nothing for the viewer to draw: 1×1 and transparent, as some viewers ignore 0×0.
                connection.send(cursorUpdate(hotspot: (0, 0), width: 1, height: 1, pixels: [0, 0, 0, 0], mask: [0]))
            } else if let now = currentCursor(), now != shape {
                shape = now
                connection.send(now)
            }
        }
        lock.lock()
        cursorWatch?.cancel()
        cursorWatch = watch
        lock.unlock()
        watch.resume()
    }

    /// The capture takes whether the cursor is in the picture now.
    private func restream() {
        lock.lock()
        let (stream, config) = (stream, configuration())
        lock.unlock()
        stream?.updateConfiguration(config) { error in
            if let error { fputs("mac-screen-host: capture update failed: \(error)\n", stderr) }
        }
    }

    /// A fence came back. Its round trip, beyond the shortest lately, is time spent queued on the
    /// way: the bit rate falls when that grows and creeps back up while it is small. Returns a new
    /// bit rate for the encoder, if any. Called with the lock held.
    private func answered(_ frame: (sent: TimeInterval, key: Bool)) -> Int? {
        let now = ProcessInfo.processInfo.systemUptime
        let trip = now - frame.sent
        shortest.add(trip, at: now)
        // A keyframe is many frames' worth of bytes: the wait it makes is its own, not the link's.
        guard !frame.key, let floor = shortest.value else { return nil }
        let queued = trip - floor
        var rate = bitrate
        if queued > Self.QUEUED / 2, now - lastCut > trip {
            rate = rate * 4 / 5
            lastCut = now
        } else if queued < Self.QUEUED / 4 {
            rate += rate / 50
        }
        rate = min(max(rate, Self.LOWEST), highest)
        guard rate != bitrate else { return nil }
        bitrate = rate
        return rate
    }

    /// Whether another frame may be pushed: none waits, or the oldest waiting has not been queued
    /// for longer than QUEUED. Called with the lock held.
    private var roomToPush: Bool {
        guard continuous else { return false }
        guard let oldest = unanswered.first else { return true }
        guard let floor = shortest.value else { return false }
        return ProcessInfo.processInfo.systemUptime - oldest.sent < floor + Self.QUEUED
    }

    /// Encodes the newest frame when the viewer wants one, or takes pushed ones, and none is being encoded.
    private func pump() {
        lock.lock()
        guard wanted || roomToPush, fresh, !encoding, let frame = latest, let encoder else { return lock.unlock() }
        let fence = continuous
        wanted = false
        fresh = false
        encoding = true
        let key = keyframe
        keyframe = false
        let announce = resized
        resized = false
        let (w, h) = (width, height)
        lock.unlock()
        // Weak: a viewer that has gone is not kept alive, nor freed, by a frame still being encoded.
        encoder.encode(frame.image, at: frame.time, keyframe: key) { [weak self] data in
            guard let self else { return }
            if let data {
                // DesktopSize first when the picture changed size, then the frame (flags 1: a new stream).
                let size: [UInt8] = announce ? be16(0) + be16(0) + be16(w) + be16(h) + be32(-223) : []
                if fence {
                    lock.lock()
                    unanswered.append((ProcessInfo.processInfo.systemUptime, key))
                    lock.unlock()
                }
                // A pushed frame is followed by a fence the viewer answers once it has read the frame.
                connection.send([0, 0] + be16(announce ? 2 : 1) + size + be16(0) + be16(0) + be16(w) + be16(h) + be32(50)
                                + be32(data.count) + be32(announce ? 1 : 0) + data + (fence ? [248, 0, 0, 0] + be32(1 << 31) + [0] : []))
            } else if announce {
                lock.lock()
                resized = true
                lock.unlock()
            }
            lock.lock()
            encoding = false
            if data == nil { wanted = true; keyframe = true }
            lock.unlock()
            // Not on VideoToolbox's callback: encoding there waits for the encode that waits for this callback to return.
            queue.async { self.pump() }
        }
    }

    private func finish() {
        stream?.stopCapture { _ in }
        lock.lock()
        stream = nil
        cursorWatch?.cancel()
        cursorWatch = nil
        let window = fitted
        fitted = nil
        lock.unlock()
        window?.restore()
        connection.close()
    }
}

// MARK: - Display

/// A sleeping display is not there to capture, so a screen opened then showed nothing (#4518).
/// `wake` wakes it, and `find` is asked again while it comes back. The answer is nil after five
/// seconds whatever a lookup does: one that never returns is left behind, not waited for (#4568).
func awakeDisplay<Display>(wake: @escaping () -> Void, find: @escaping () async throws -> Display?) async throws -> Display? {
    let (answer, give) = AsyncThrowingStream.makeStream(of: Display?.self)
    let search = Task {
        do {
            if let display = try await find() { give.yield(display); return }
            wake()
            while true {
                try await Task.sleep(nanoseconds: 250_000_000)
                if let display = try await find() { give.yield(display); return }
            }
        } catch {
            give.finish(throwing: error)
        }
    }
    let timer = Task {
        try await Task.sleep(nanoseconds: 5_000_000_000)
        give.yield(nil)
    }
    defer { search.cancel(); timer.cancel() }
    for try await display in answer { return display }
    return nil
}

// MARK: - Main

unlink(socketPath)
let server = socket(AF_UNIX, SOCK_STREAM, 0)
var address = sockaddr_un()
address.sun_family = sa_family_t(AF_UNIX)
let pathBytes = Array(socketPath.utf8)
guard pathBytes.count < MemoryLayout.size(ofValue: address.sun_path) else { fail("socket path too long") }
withUnsafeMutableBytes(of: &address.sun_path) { raw in
    raw.copyBytes(from: pathBytes)
    raw[pathBytes.count] = 0
}
let bound = withUnsafePointer(to: &address) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(server, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
}
guard bound == 0, listen(server, 4) == 0 else { fail("cannot listen on \(socketPath): \(String(cString: strerror(errno)))") }
chmod(socketPath, 0o600)
print("listening on \(socketPath)")

// With nobody watching for IDLE seconds the host exits; Nuphos starts it again for the next viewer.
let idle: Double = 60
nonisolated(unsafe) var viewers = 0
nonisolated(unsafe) var idleExit: DispatchWorkItem?

func viewerCount(_ change: Int) {
    DispatchQueue.main.async {
        viewers += change
        idleExit?.cancel()
        guard viewers == 0 else { return }
        let item = DispatchWorkItem { exit(0) }
        idleExit = item
        DispatchQueue.main.asyncAfter(deadline: .now() + idle, execute: item)
    }
}
viewerCount(0)

func screenIsLocked() -> Bool {
    (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool ?? false
}

// A locked Mac turns its display off after seconds, and there is nothing left to capture. So the
// display stays awake while somebody watches a locked Mac; an unlocked one keeps its own timer.
nonisolated(unsafe) var displayAwake: IOPMAssertionID = 0
let lockWatch = DispatchSource.makeTimerSource(queue: .main)
lockWatch.schedule(deadline: .now(), repeating: 1)
lockWatch.setEventHandler {
    let wanted = viewers > 0 && screenIsLocked()
    guard wanted != (displayAwake != 0) else { return }
    if wanted {
        IOPMAssertionCreateWithName(kIOPMAssertPreventUserIdleDisplaySleep as CFString, IOPMAssertionLevel(kIOPMAssertionLevelOn),
                                    "Somebody is watching this locked Mac's screen" as CFString, &displayAwake)
    } else {
        IOPMAssertionRelease(displayAwake)
        displayAwake = 0
    }
}
lockWatch.activate()

Thread.detachNewThread {
    while true {
        let fd = accept(server, nil, nil)
        guard fd >= 0 else { continue }
        // Another process of the same user would otherwise use Nuphos's Screen Recording and Accessibility.
        var peer: pid_t = 0
        var size = socklen_t(MemoryLayout<pid_t>.size)
        guard getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &peer, &size) == 0, peer == parent else {
            Darwin.close(fd)
            continue
        }
        Task {
            do {
                let display = try await awakeDisplay(wake: {
                    // What a key press does, and as little: the display sleeps again on its own timer.
                    var activity: IOPMAssertionID = 0
                    IOPMAssertionDeclareUserActivity("A viewer opened this Mac's screen" as CFString, kIOPMUserActiveLocal, &activity)
                }, find: {
                    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                    return content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first
                })
                guard let display else {
                    os_log(.error, "no display to show, even after waking it")
                    Darwin.close(fd)
                    return
                }
                let viewer = Viewer(connection: Connection(fd: fd), display: display)
                Thread.detachNewThread {
                    viewerCount(+1)
                    viewer.run()
                    viewerCount(-1)
                }
            } catch {
                os_log(.error, "no screen: %{public}@", "\(error)")
                Darwin.close(fd)
            }
        }
    }
}
dispatchMain()
