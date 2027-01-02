// The H.264 the Mac's screen host sends must say it never reorders frames.
// Without that, a Mac's hardware decoder (the Desktop viewer's, in Chromium)
// holds every frame back, and noVNC, waiting for each one before it asks for
// the next, shows nothing: the blank tab of #2954. Builds the host's own
// Encoder on this Mac and reads the SPS it writes for a keyframe.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

const source = readFileSync(new URL('mac-screen-host.swift', import.meta.url), 'utf8')
/** The host's encoder section, as it ships. */
const encoder = source
  .slice(source.indexOf('// MARK: - Encoder'), source.indexOf('// MARK: - Input'))
  .replaceAll(/^nonisolated /gmu, '')

/** The host's Encoder, run once on a 320×200 grey frame: the keyframe's Annex B bytes. */
function encodeKeyframe() {
  const dir = mkdtempSync(path.join(tmpdir(), 'mac-screen-host-'))
  const program = path.join(dir, 'main.swift')

  writeFileSync(
    program,
    [
      'import CoreMedia',
      'import CoreVideo',
      'import Foundation',
      'import VideoToolbox',
      'func fail(_ message: String) -> Never { fatalError(message) }',
      ...source.split('\n').filter((line) => /^func be(16|32)/u.test(line)),
      encoder,
      'var image: CVPixelBuffer?',
      'CVPixelBufferCreate(nil, 320, 200, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,',
      '                    [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &image)',
      'CVPixelBufferLockBaseAddress(image!, [])',
      'for plane in 0..<2 { memset(CVPixelBufferGetBaseAddressOfPlane(image!, plane), 128,',
      '    CVPixelBufferGetBytesPerRowOfPlane(image!, plane) * CVPixelBufferGetHeightOfPlane(image!, plane)) }',
      'CVPixelBufferUnlockBaseAddress(image!, [])',
      'let done = DispatchSemaphore(value: 0)',
      'Encoder(width: 320, height: 200, bitrate: 6_000_000).encode(image!, at: .zero, keyframe: true) { data in',
      '    print((data ?? []).map { String(format: "%02x", $0) }.joined()); done.signal()',
      '}',
      'done.wait()',
    ].join('\n'),
  )
  execFileSync('xcrun', ['swiftc', '-o', path.join(dir, 'encode'), program], { stdio: 'inherit' })

  return Buffer.from(execFileSync(path.join(dir, 'encode'), { encoding: 'utf8' }).trim(), 'hex')
}

/** The SPS fields a decoder sizes its reorder buffer from (H.264 7.3.2.1.1 and E.1.1). */
function readSps(nal) {
  const raw = []

  for (let i = 1, zeros = 0; i < nal.length; i++) {
    if (zeros >= 2 && nal[i] === 3) {
      zeros = 0
      continue
    }
    raw.push(nal[i])
    zeros = nal[i] === 0 ? zeros + 1 : 0
  }
  let at = 0
  const bits = (n) => {
    let v = 0

    for (let k = 0; k < n; k++, at++) v = v * 2 + ((raw[at >> 3] >> (7 - (at & 7))) & 1)

    return v
  }
  const golomb = () => {
    let zeros = 0

    while (bits(1) === 0) zeros++

    return 2 ** zeros - 1 + bits(zeros)
  }
  const profile = bits(8)

  bits(16)
  golomb()
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128].includes(profile)) {
    if (golomb() === 3) bits(1)
    golomb()
    golomb()
    bits(1)
    assert.equal(bits(1), 0, 'no scaling matrices')
  }
  golomb()
  const order = golomb()

  if (order === 0) golomb()
  const references = golomb()

  bits(1)
  const width = (golomb() + 1) * 16
  const height = (golomb() + 1) * 16

  if (bits(1) === 0) bits(1)
  bits(1)
  if (bits(1)) for (let k = 0; k < 4; k++) golomb()
  if (!bits(1)) return { order, references, width, height }
  if (bits(1) && bits(8) === 255) bits(32)
  if (bits(1)) bits(1)
  if (bits(1)) {
    bits(4)
    if (bits(1)) bits(24)
  }
  if (bits(1)) (golomb(), golomb())
  if (bits(1)) (bits(32), bits(32), bits(1))
  assert.equal(bits(2), 0, 'no HRD parameters')
  bits(1)
  if (!bits(1)) return { order, references, width, height }
  bits(1)
  for (let k = 0; k < 4; k++) golomb()

  return { order, references, width, height, reorder: golomb(), buffering: golomb() }
}

test(
  'the screen host’s SPS says frames are never reordered',
  { skip: process.platform !== 'darwin' && 'VideoToolbox is macOS only', timeout: 120_000 },
  () => {
    const frame = encodeKeyframe()
    const units = []

    for (let i = 0; i + 4 < frame.length; i++) if (frame.readUInt32BE(i) === 1) units.push(i + 4)
    const sps = units.find((start) => (frame[start] & 0x1f) === 7)

    assert.notEqual(sps, undefined, 'a keyframe starts with its SPS')
    const fields = readSps(frame.subarray(sps, units.find((start) => start > sps) - 4))

    // Picture order count type 2 already means decode order is display order.
    if (fields.order !== 2) assert.equal(fields.reorder, 0, JSON.stringify(fields))
    assert.ok(fields.buffering === undefined || fields.buffering >= fields.references)
    // Nothing before the restriction moved: still a 320×200 picture (in 16-pixel macroblocks).
    assert.deepEqual([fields.width, fields.height], [320, 208])
  },
)

test(
  'the screen host survives an encoder released while its frames are in flight (#6876)',
  { skip: process.platform !== 'darwin' && 'VideoToolbox is macOS only', timeout: 180_000 },
  () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mac-screen-host-'))
    const program = path.join(dir, 'main.swift')

    // Like a viewer leaving, or swapping its encoder for a new size, mid-encode: each frame's
    // completion holds the owner, so the encoder often goes in its own output callback.
    writeFileSync(
      program,
      [
        'import CoreMedia',
        'import CoreVideo',
        'import Foundation',
        'import VideoToolbox',
        'func fail(_ message: String) -> Never { fatalError(message) }',
        ...source.split('\n').filter((line) => /^func be(16|32)/u.test(line)),
        encoder,
        'final class Owner: @unchecked Sendable { var encoder: Encoder? = Encoder(width: 640, height: 400, bitrate: 6_000_000) }',
        'var image: CVPixelBuffer?',
        'CVPixelBufferCreate(nil, 640, 400, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,',
        '                    [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &image)',
        'let frame = image!',
        'let all = DispatchGroup()',
        'for round in 0..<300 {',
        '    var owner: Owner? = Owner()',
        '    for k in 0..<3 {',
        '        all.enter()',
        '        owner!.encoder!.encode(frame, at: CMTime(value: Int64(k), timescale: 30), keyframe: k == 0) { [owner] _ in',
        '            _ = owner',
        '            all.leave()',
        '        }',
        '    }',
        '    if round % 2 == 1 { owner!.encoder = nil }',
        '    owner = nil',
        '}',
        // Every encode is answered: one left waiting would freeze a viewer's picture.
        'print(all.wait(timeout: .now() + 60) == .success ? "answered" : "waiting")',
      ].join('\n'),
    )
    execFileSync('xcrun', ['swiftc', '-O', '-o', path.join(dir, 'release'), program], {
      stdio: 'inherit',
    })
    const run = spawnSync(path.join(dir, 'release'), { encoding: 'utf8', timeout: 90_000 })

    assert.equal(
      run.signal,
      null,
      `the encoder crashed or hung (${String(run.signal)}): ${run.stderr}`,
    )
    assert.equal(run.stdout.trim(), 'answered')
  },
)

/**
 * The host's display lookup, as it ships, run against a display that is asleep for `asleep` lookups,
 * each taking `lookupMs`; lookup number `hangAt` never returns, not even when cancelled.
 */
function findDisplay(asleep, lookupMs = 0, hangAt = 0) {
  const dir = mkdtempSync(path.join(tmpdir(), 'mac-screen-host-'))
  const program = path.join(dir, 'main.swift')

  writeFileSync(
    program,
    [
      'import Foundation',
      source.slice(source.indexOf('// MARK: - Display'), source.indexOf('// MARK: - Main')),
      'nonisolated(unsafe) var lookups = 0',
      'nonisolated(unsafe) var wakes = 0',
      `let found = try await awakeDisplay(wake: { wakes += 1 }, find: { lookups += 1; if lookups == ${String(hangAt)} { await withUnsafeContinuation { (_: UnsafeContinuation<Void, Never>) in } }; try await Task.sleep(nanoseconds: ${String(lookupMs)} * 1_000_000); return lookups > ${String(asleep)} ? "display" : nil })`,
      'print("\\(found ?? "none") \\(wakes) \\(lookups)")',
    ].join('\n'),
  )
  execFileSync('xcrun', ['swiftc', '-o', path.join(dir, 'find'), program], { stdio: 'inherit' })

  return execFileSync(path.join(dir, 'find'), { encoding: 'utf8' }).trim()
}

test(
  'the screen host wakes a sleeping display and waits for it (#4518)',
  { skip: process.platform !== 'darwin' && 'the host is macOS only', timeout: 120_000 },
  () => {
    // Asleep for the first two lookups: woken once, then shown.
    assert.equal(findDisplay(2), 'display 1 3')
    // Awake: shown at once, and nothing wakes a display that is on.
    assert.equal(findDisplay(0), 'display 0 1')
    // A Mac with no display at all gives up after five seconds by the clock, however slow each
    // lookup is: at 750 ms a round that is seven or eight lookups, where counting rounds made 21.
    const [found, wakes, lookups] = findDisplay(1000, 500).split(' ')

    assert.deepEqual([found, wakes], ['none', '1'])
    assert.ok(Number(lookups) >= 5 && Number(lookups) <= 10, `${lookups} lookups`)
  },
)

test(
  'the screen host gives up on a display lookup that never returns (#4568)',
  { skip: process.platform !== 'darwin' && 'the host is macOS only', timeout: 120_000 },
  () => {
    for (const [hangAt, expected] of [
      [1, 'none 0 1'],
      [2, 'none 1 2'],
    ]) {
      assert.equal(findDisplay(1000, 0, hangAt), expected)
    }
  },
)

test(
  'the screen host keeps the display awake while somebody watches a locked Mac, and only then',
  { skip: process.platform !== 'darwin' && 'the host is macOS only', timeout: 120_000 },
  () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mac-screen-host-'))
    const program = path.join(dir, 'main.swift')

    writeFileSync(
      program,
      [
        'import Foundation',
        'import IOKit.pwr_mgt',
        source.slice(source.indexOf('let idle: Double'), source.indexOf('viewerCount(0)')),
        'nonisolated(unsafe) var locked = false',
        'func screenIsLocked() -> Bool { locked }',
        source.slice(
          source.indexOf('nonisolated(unsafe) var displayAwake'),
          source.indexOf('lockWatch.activate()'),
        ),
        'lockWatch.activate()',
        // What macOS itself says this process holds.
        'func held() -> Int {',
        '    var all: Unmanaged<CFDictionary>?',
        '    IOPMCopyAssertionsByProcess(&all)',
        '    let mine = (all?.takeRetainedValue() as? [Int: [[String: Any]]])?[Int(getpid())] ?? []',
        '    return mine.filter { $0[kIOPMAssertionTypeKey] as? String == kIOPMAssertPreventUserIdleDisplaySleep }.count',
        '}',
        'Thread.detachNewThread {',
        '    var seen: [Int] = []',
        // Locked with nobody there; a viewer comes; unlocked; locked again; the viewer goes.
        '    for (change, lock) in [(0, true), (+1, true), (0, false), (0, true), (-1, true)] {',
        '        viewerCount(change)',
        '        DispatchQueue.main.sync { locked = lock }',
        '        sleep(3)',
        '        DispatchQueue.main.sync { seen.append(held()) }',
        '    }',
        '    print(seen)',
        '    exit(0)',
        '}',
        'dispatchMain()',
      ].join('\n'),
    )
    execFileSync('xcrun', ['swiftc', '-o', path.join(dir, 'awake'), program], { stdio: 'inherit' })
    assert.equal(
      execFileSync(path.join(dir, 'awake'), { encoding: 'utf8' }).trim(),
      '[0, 1, 0, 1, 0]',
    )
  },
)

/**
 * What the host's permission checks, as they ship, say on a Mac that has granted only `granted`,
 * for the app's host or, with `ownPermissions`, the CLI's.
 */
function permissionFailure(granted, ownPermissions = false) {
  const dir = mkdtempSync(path.join(tmpdir(), 'mac-screen-host-'))
  const program = path.join(dir, 'main.swift')

  writeFileSync(
    program,
    [
      'import Foundation',
      source.slice(source.indexOf('func fail('), source.indexOf('let arguments')),
      `let ownPermissions = ${String(ownPermissions)}`,
      `func CGPreflightScreenCaptureAccess() -> Bool { ${String(granted.includes('screen'))} }`,
      '@discardableResult func CGRequestScreenCaptureAccess() -> Bool { false }',
      'let kAXTrustedCheckOptionPrompt = Unmanaged.passUnretained("AXTrustedCheckOptionPrompt" as CFString)',
      `func AXIsProcessTrustedWithOptions(_ options: CFDictionary?) -> Bool { ${String(granted.includes('input'))} }`,
      source.slice(source.indexOf('let permissionHolder'), source.indexOf('// MARK: - Socket')),
    ].join('\n'),
  )
  execFileSync('xcrun', ['swiftc', '-o', path.join(dir, 'check'), program], { stdio: 'inherit' })

  return spawnSync(path.join(dir, 'check'), { encoding: 'utf8' }).stderr.trim()
}

test(
  'the screen host says where on this Mac to allow each permission it lacks',
  { skip: process.platform !== 'darwin' && 'the host is macOS only', timeout: 120_000 },
  () => {
    assert.equal(
      permissionFailure([]),
      'mac-screen-host: Screen Recording is not allowed for Nuphos yet. Allow it on this Mac in System Settings > Privacy & Security > Screen & System Audio Recording. If Nuphos is not in the list, click + to add it and turn it on, then quit and reopen Nuphos.',
    )
    assert.equal(
      permissionFailure(['screen']),
      'mac-screen-host: Accessibility is not allowed for Nuphos yet. Allow it on this Mac in System Settings > Privacy & Security > Accessibility.',
    )
    // The CLI's host holds its own grant: + and a Nuphos restart do nothing for it.
    assert.equal(
      permissionFailure([], true),
      'mac-screen-host: Screen Recording is not allowed for mac-screen-host yet. Allow it on this Mac in System Settings > Privacy & Security > Screen & System Audio Recording.',
    )
  },
)

/** Runs `lines` after the host's cursor and round trip helpers, as they ship; what it prints. */
function runViewerHelpers(lines) {
  const dir = mkdtempSync(path.join(tmpdir(), 'mac-screen-host-'))
  const program = path.join(dir, 'main.swift')

  writeFileSync(
    program,
    [
      'import AppKit',
      ...source.split('\n').filter((line) => /^func be(16|32)/u.test(line)),
      source.slice(
        source.indexOf('// MARK: - One viewer'),
        source.indexOf('nonisolated final class Viewer'),
      ),
      ...lines,
    ].join('\n'),
  )
  execFileSync('xcrun', ['swiftc', '-o', path.join(dir, 'helpers'), program], { stdio: 'inherit' })

  return execFileSync(path.join(dir, 'helpers'), { encoding: 'utf8' }).trim()
}

test(
  'the screen host sends the Mac cursor as a Cursor pseudo-encoding update the viewers read',
  { skip: process.platform !== 'darwin' && 'the host is macOS only', timeout: 120_000 },
  () => {
    const update = Buffer.from(
      runViewerHelpers([
        'print((currentCursor() ?? []).map { String(format: "%02x", $0) }.joined())',
      ]),
      'hex',
    )
    // FramebufferUpdate, one rectangle, encoding -239: x and y are the hotspot.
    assert.deepEqual([...update.subarray(0, 4)], [0, 0, 0, 1])
    const [x, y, w, h] = [4, 6, 8, 10].map((at) => update.readUInt16BE(at))

    assert.equal(update.readInt32BE(12), -239)
    assert.ok(w > 0 && h > 0 && x < w && y < h, `${w}×${h} at ${x},${y}`)
    // Four bytes a pixel (blue, green, red, unused), then a mask a bit a pixel, rows whole bytes.
    assert.equal(update.length, 16 + w * h * 4 + Math.ceil(w / 8) * h)
    const mask = update.subarray(16 + w * h * 4)

    assert.ok(
      mask.some((byte) => byte !== 0),
      'some of the cursor is drawn',
    )
    assert.ok(update.subarray(16, 16 + w * h * 4).every((byte, i) => i % 4 !== 3 || byte === 0))
  },
)

test(
  'the shortest round trip forgets a route after 10 to 20 seconds, or after a quiet spell',
  { skip: process.platform !== 'darwin' && 'the host is macOS only', timeout: 120_000 },
  () => {
    const trips = runViewerHelpers([
      'var shortest = Shortest()',
      'var seen: [String] = [shortest.value.map { "\\($0)" } ?? "none"]',
      'for (trip, at) in [(0.2, 1.0), (0.1, 2.0), (0.3, 5.0)] { shortest.add(trip, at: at) }',
      'seen.append("\\(shortest.value!)")',
      // A longer route from 12 s: the old minimum still counts until its window is gone.
      'for at in stride(from: 12.0, through: 30.0, by: 1.0) { shortest.add(0.4, at: at); if [12.0, 30.0].contains(at) { seen.append("\\(shortest.value!)") } }',
      // After a quiet spell longer than both windows, an old minimum no longer counts.
      'var quiet = Shortest(); quiet.add(0.1, at: 1); quiet.add(0.4, at: 40); seen.append("\\(quiet.value!)")',
      'print(seen.joined(separator: " "))',
    ])

    assert.equal(trips, 'none 0.1 0.1 0.4 0.4')
  },
)

/**
 * ScreenCaptureKit's stream and the host's Encoder, in place of the system's. `deliver` captures one frame, on the
 * capture queue. The encoder behaves as VideoToolbox was seen to: one encode at a time, which returns only once its
 * frame's callback, on another thread, has. Another frame is captured while the second is being encoded.
 */
const FAKE_CAPTURE = `
struct SCDisplay { let displayID = CGMainDisplayID(), width = 320, height = 200 }
struct SCContentFilter {
    init(display: SCDisplay, excludingWindows: [SCWindow]) {}
    init(desktopIndependentWindow: SCWindow) {}
}
nonisolated(unsafe) var capture: SCStream!
nonisolated final class SCStream: @unchecked Sendable {
    var viewer: Viewer!, queue: DispatchQueue!, stopped = false
    init(filter: SCContentFilter, configuration: SCStreamConfiguration, delegate: SCStreamDelegate?) {}
    func addStreamOutput(_ output: any SCStreamOutput, type: SCStreamOutputType, sampleHandlerQueue: DispatchQueue?) throws {
        (viewer, queue) = (output as? Viewer, sampleHandlerQueue)
    }
    func startCapture(completionHandler: @escaping @Sendable ((any Error)?) -> Void) { capture = self }
    func stopCapture(completionHandler: @escaping @Sendable ((any Error)?) -> Void) { stopped = true }
    func updateConfiguration(_ config: SCStreamConfiguration, completionHandler: @escaping @Sendable ((any Error)?) -> Void) {}
    func deliver(_ number: Int64) {
        var image: CVPixelBuffer?, format: CMFormatDescription?, sample: CMSampleBuffer?
        CVPixelBufferCreate(nil, 320, 200, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, nil, &image)
        CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: image!, formatDescriptionOut: &format)
        var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: CMTime(value: number, timescale: 30), decodeTimeStamp: .invalid)
        CMSampleBufferCreateReadyWithImageBuffer(allocator: nil, imageBuffer: image!, formatDescription: format!, sampleTiming: &timing, sampleBufferOut: &sample)
        let info = CMSampleBufferGetSampleAttachmentsArray(sample!, createIfNecessary: true) as! [NSMutableDictionary]
        info[0][SCStreamFrameInfo.status.rawValue] = SCFrameStatus.complete.rawValue
        queue.sync { viewer.stream(self, didOutputSampleBuffer: sample!, of: .screen) }
    }
}
nonisolated final class Encoder: @unchecked Sendable {
    static let bitrates = [Int](repeating: 6_000_000, count: 10)
    private let compression = DispatchQueue(label: "compression"), output = DispatchQueue(label: "output")
    init(width: Int, height: Int, bitrate: Int) {}
    func bitrate(_ rate: Int) {}
    func encode(_ image: CVPixelBuffer, at time: CMTime, keyframe: Bool, done: @escaping @Sendable ([UInt8]?) -> Void) {
        compression.sync {
            if time.value == 2 { capture.deliver(3) }
            let returned = DispatchSemaphore(value: 0)
            output.async { done([UInt8(time.value)]); returned.signal() }
            returned.wait()
        }
    }
}
`

test(
  'a frame captured while another is being encoded is sent after it, and the capture stops when the viewer leaves',
  { skip: process.platform !== 'darwin' && 'the host is macOS only', timeout: 120_000 },
  () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mac-screen-host-'))
    const program = path.join(dir, 'main.swift')

    writeFileSync(
      program,
      [
        'import AppKit',
        'import CoreMedia',
        'import ScreenCaptureKit',
        'import os',
        'func leave(_ code: Int32) -> Never { exit(code) }',
        'let parent: pid_t = 1',
        'func screenIsLocked() -> Bool { false }',
        ...source
          .split('\n')
          .filter((line) =>
            /^(let fittedLock|nonisolated\(unsafe\) var fittedWindows)/u.test(line),
          ),
        FAKE_CAPTURE,
        source.slice(source.indexOf('// MARK: - Socket'), source.indexOf('// MARK: - Encoder')),
        source.slice(source.indexOf('// MARK: - Input'), source.indexOf('// MARK: - Display')),
        'var ends: [Int32] = [0, 0]',
        'socketpair(AF_UNIX, SOCK_STREAM, 0, &ends)',
        'var patience = timeval(tv_sec: 5, tv_usec: 0)',
        'setsockopt(ends[1], SOL_SOCKET, SO_RCVTIMEO, &patience, socklen_t(MemoryLayout<timeval>.size))',
        'let viewer = Connection(fd: ends[1])',
        'let host = Viewer(connection: Connection(fd: ends[0]), display: SCDisplay())',
        'let ended = DispatchSemaphore(value: 0)',
        'Thread.detachNewThread { host.run(); ended.signal() }',
        // A viewer that takes pushed frames: it offers Fence and ContinuousUpdates, then enables them.
        'viewer.send(Array("RFB 003.008\\n".utf8) + [1, 1] + [2, 0] + be16(2) + be32(-312) + be32(-313))',
        'guard viewer.read(12 + 2 + 4 + 34 + 1) != nil else { fatalError("no handshake") }',
        'viewer.send([150, 1] + be32(0) + be32(0))',
        'usleep(300_000)',
        // One update and its fence; the encoded frame is its number.
        'func frame() -> String { viewer.read(4 + 12 + 8 + 1 + 9).map { String($0[24]) } ?? "nothing" }',
        'capture.deliver(1)',
        'print(frame())',
        // The second waits for the answer to the first one's fence, so the thread that reads the viewer encodes it.
        'capture.deliver(2)',
        // The slower the link, the longer the third may wait to be pushed: it must not be a busy Mac that stops it.
        'usleep(300_000)',
        'viewer.send([248, 0, 0, 0] + be32(0) + [0])',
        'print(frame())',
        'print(frame())',
        // The thread that reads the viewer must be there to see it leave, and clean up.
        'viewer.close()',
        'print(ended.wait(timeout: .now() + 5) == .success && capture.stopped ? "capture stopped" : "still capturing")',
      ].join('\n'),
    )
    execFileSync('xcrun', ['swiftc', '-o', path.join(dir, 'encodes'), program], {
      stdio: 'inherit',
    })
    assert.deepEqual(
      execFileSync(path.join(dir, 'encodes'), { encoding: 'utf8' }).trim().split('\n'),
      ['1', '2', '3', 'capture stopped'],
    )
  },
)

/** One window of the frontmost app at `at`, in place of the Accessibility calls the host makes. */
const ONE_WINDOW = `
let parent: pid_t = 1
nonisolated(unsafe) var at = CGRect(x: 100, y: 100, width: 900, height: 700)
struct App { let processIdentifier: pid_t }
struct NSWorkspace {
    static let shared = NSWorkspace()
    let frontmostApplication: App? = App(processIdentifier: 4242)
}
func AXIsProcessTrusted() -> Bool { true }
func AXUIElementCopyAttributeValue(_ element: AXUIElement, _ name: CFString, _ value: UnsafeMutablePointer<CFTypeRef?>) -> AXError {
    var origin = at.origin, size = at.size
    switch name as String {
    case kAXPositionAttribute: value.pointee = AXValueCreate(.cgPoint, &origin)
    case kAXSizeAttribute: value.pointee = AXValueCreate(.cgSize, &size)
    default: value.pointee = AXUIElementCreateApplication(4242)
    }
    return .success
}
@discardableResult
func AXUIElementSetAttributeValue(_ element: AXUIElement, _ name: CFString, _ value: CFTypeRef) -> AXError {
    var origin = at.origin, size = at.size
    if name as String == kAXPositionAttribute { AXValueGetValue(value as! AXValue, .cgPoint, &origin) }
    else { AXValueGetValue(value as! AXValue, .cgSize, &size) }
    at = CGRect(origin: origin, size: size)
    return .success
}
`

test(
  'a window two connections fitted goes back to its own frame once the last of them lets go',
  { skip: process.platform !== 'darwin' && 'the host is macOS only', timeout: 120_000 },
  () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mac-screen-host-'))
    const program = path.join(dir, 'main.swift')

    writeFileSync(
      program,
      [
        'import AppKit',
        'import ScreenCaptureKit',
        ONE_WINDOW,
        ...source
          .split('\n')
          .filter((line) =>
            /^(let fittedLock|nonisolated\(unsafe\) var fittedWindows)/u.test(line),
          ),
        source.slice(
          source.indexOf('// MARK: - A fitted window'),
          source.indexOf('// MARK: - One viewer'),
        ),
        'let display = CGRect(x: 0, y: 0, width: 1600, height: 1000)',
        'func fit() -> FittedWindow? { FittedWindow.fit(CGSize(width: 400, height: 300), on: display, keeping: nil) }',
        'func say() { print("\\(Int(at.width))x\\(Int(at.height))") }',
        // The viewer's own connection fits, then the one WebRTC captures; the first goes first.
        'let own = fit(), peer = fit()',
        'say(); own?.restore(); say(); peer?.restore(); say()',
        // WebRTC ends and the viewer's own connection fits again before the other has gone.
        'let before = fit(), after = fit()',
        'before?.restore(); say(); after?.restore(); say()',
      ].join('\n'),
    )
    execFileSync('xcrun', ['swiftc', '-o', path.join(dir, 'fit'), program], { stdio: 'inherit' })
    assert.deepEqual(execFileSync(path.join(dir, 'fit'), { encoding: 'utf8' }).trim().split('\n'), [
      '400x300',
      '400x300',
      '900x700',
      '400x300',
      '900x700',
    ])
  },
)

/** ScreenCaptureKit's stream, in place of the system's: it captures nothing, and says it failed when told to or stopped. */
const FAKE_STREAM = `
struct SCDisplay { let displayID = CGMainDisplayID(), width = 320, height = 200 }
struct SCContentFilter {
    init(display: SCDisplay, excludingWindows: [SCWindow]) {}
    init(desktopIndependentWindow: SCWindow) {}
}
protocol SCStreamDelegate: AnyObject { func stream(_ stream: SCStream, didStopWithError error: any Error) }
nonisolated(unsafe) var streams: [SCStream] = []
nonisolated(unsafe) var startError: (any Error)?
nonisolated final class SCStream: @unchecked Sendable {
    weak var delegate: SCStreamDelegate?
    init(filter: SCContentFilter, configuration: SCStreamConfiguration, delegate: SCStreamDelegate?) {
        self.delegate = delegate
        streams.append(self)
    }
    func addStreamOutput(_ output: any SCStreamOutput, type: SCStreamOutputType, sampleHandlerQueue: DispatchQueue?) throws {}
    func startCapture(completionHandler: @escaping @Sendable ((any Error)?) -> Void) { completionHandler(startError) }
    func stopCapture(completionHandler: @escaping @Sendable ((any Error)?) -> Void) { fail(); completionHandler(nil) }
    func updateConfiguration(_ config: SCStreamConfiguration, completionHandler: @escaping @Sendable ((any Error)?) -> Void) { completionHandler(nil) }
    func fail(_ code: SCStreamError.Code = .systemStoppedStream) { delegate?.stream(self, didStopWithError: error(code)) }
}
func error(_ code: SCStreamError.Code) -> any Error { NSError(domain: SCStreamErrorDomain, code: code.rawValue) }
`

test(
  'the screen host closes a connection whose capture failed or was stopped, so its viewer reconnects (#7873)',
  { skip: process.platform !== 'darwin' && 'the host is macOS only', timeout: 120_000 },
  () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mac-screen-host-'))
    const program = path.join(dir, 'main.swift')

    writeFileSync(
      program,
      [
        'import AppKit',
        'import CoreMedia',
        'import ScreenCaptureKit',
        'import VideoToolbox',
        'import os',
        'func fail(_ message: String) -> Never { fatalError(message) }',
        'func leave(_ code: Int32 = 0) -> Never { print("host exits \\(code)"); exit(0) }',
        'let parent: pid_t = 1',
        'func screenIsLocked() -> Bool { false }',
        ...source
          .split('\n')
          .filter((line) =>
            /^(let fittedLock|nonisolated\(unsafe\) var fittedWindows)/u.test(line),
          ),
        FAKE_STREAM,
        source.slice(source.indexOf('// MARK: - Socket'), source.indexOf('// MARK: - Display')),
        // A viewer past its handshake: what it sends, then whether the host lets go of it within 2 s.
        'func watch(_ name: String, sending bytes: [UInt8] = [], then act: () -> Void = {}) {',
        '    var ends: [Int32] = [0, 0]',
        '    socketpair(AF_UNIX, SOCK_STREAM, 0, &ends)',
        '    streams = []',
        '    let host = Viewer(connection: Connection(fd: ends[0]), display: SCDisplay())',
        '    let finished = DispatchSemaphore(value: 0)',
        '    Thread.detachNewThread { host.run(); finished.signal() }',
        '    let hello = Array("RFB 003.008\\n".utf8) + [1, 1] + bytes',
        '    write(ends[1], hello, hello.count)',
        '    usleep(500_000)',
        '    act()',
        '    print("\\(name): \\(finished.wait(timeout: .now() + 2) == .success ? "closed" : "open") after \\(streams.count)")',
        '    close(ends[1])',
        '}',
        'watch("running")',
        'watch("stopped") { streams[0].fail() }',
        // SetDesktopSize for the whole display starts a second stream: what the first one says no longer matters.
        'watch("replaced", sending: [251, 0, 0, 0, 0, 0, 0, 0]) { streams[0].fail() }',
        'startError = error(.failedToStart)',
        'watch("refused")',
        // Stop Sharing ends the host itself, with the code mac-screen.ts knows it by.
        'startError = nil',
        'watch("stopped by the user") { streams[0].fail(.userStopped) }',
      ].join('\n'),
    )
    execFileSync('xcrun', ['swiftc', '-o', path.join(dir, 'capture'), program], {
      stdio: 'inherit',
    })
    assert.deepEqual(
      execFileSync(path.join(dir, 'capture'), { encoding: 'utf8' }).trim().split('\n'),
      [
        'running: open after 1',
        'stopped: closed after 1',
        'replaced: open after 2',
        'refused: closed after 1',
        'host exits 3',
      ],
    )
  },
)
