// Takes one picture of what the pointer is over, for Point and Ask.
//
//   point-helper snapshot --x <pt> --y <pt> --out <dir> [--dev-fake]
//
// The point is in global display points with the origin at the top left of the
// main display, as Electron's screen module reports it. The helper finds the
// frontmost normal window under the point, captures the display the point is
// on without the cursor, draws a marker at the point and writes a JPEG at most
// MAX_WIDTH pixels wide into <dir>, readable only by this user. It prints one
// JSON line and exits 0:
//
//   {"v":1,"ok":true,"file":…,"width":…,"height":…,"display":{…},"point":{…},"window":{…}|null}
//   {"v":1,"ok":false,"error":"no-screen-access"|"no-display"|"failed"}
//
// It runs under the Screen Recording grant of the app that starts it and checks
// that grant first, so it never asks for it. --dev-fake pictures a fixed gray
// display with one window instead, for tests on a Mac without the grant.

import AppKit
import ScreenCaptureKit
import UniformTypeIdentifiers

setvbuf(stdout, nil, _IOLBF, 0)

let MAX_WIDTH = 1600.0

func reply(_ fields: [String: Any]) -> Never {
    var fields = fields
    fields["v"] = 1
    let line = try! JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])
    FileHandle.standardOutput.write(line + Data("\n".utf8))
    exit(0)
}

func failed(_ message: String) -> Never {
    fputs("point-helper: \(message)\n", stderr)
    reply(["ok": false, "error": "failed"])
}

func json(_ rect: CGRect) -> [String: Double] {
    ["x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height]
}

var options: [String: String] = [:]
var devFake = false
let arguments = Array(CommandLine.arguments.dropFirst())
var index = 1
while arguments.first == "snapshot", index < arguments.count {
    let name = arguments[index]
    if name == "--dev-fake" {
        devFake = true
        index += 1
    } else if ["--x", "--y", "--out"].contains(name), index + 1 < arguments.count, options[name] == nil {
        options[name] = arguments[index + 1]
        index += 2
    } else {
        break
    }
}
guard arguments.first == "snapshot", index == arguments.count,
    let x = options["--x"].flatMap(Double.init), x.isFinite,
    let y = options["--y"].flatMap(Double.init), y.isFinite,
    let outDir = options["--out"]
else {
    fputs("usage: point-helper snapshot --x <pt> --y <pt> --out <dir> [--dev-fake]\n", stderr)
    exit(64)
}
let point = CGPoint(x: x, y: y)

/// The frontmost normal window under the point, skipping the app that started this helper.
func windowUnderPoint() -> [String: Any]? {
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        as? [[String: Any]] ?? []
    for window in windows {
        guard window[kCGWindowLayer as String] as? Int == 0,
            let pid = window[kCGWindowOwnerPID as String] as? pid_t, pid != getppid(),
            let frame = window[kCGWindowBounds as String] as? NSDictionary,
            let bounds = CGRect(dictionaryRepresentation: frame as CFDictionary), bounds.contains(point)
        else { continue }
        let app = NSRunningApplication(processIdentifier: pid)
        return [
            "app": app?.localizedName ?? window[kCGWindowOwnerName as String] as? String ?? "",
            "bundleId": app?.bundleIdentifier ?? NSNull(),
            "title": window[kCGWindowName as String] as? String ?? "",
            "bounds": json(bounds),
        ]
    }
    return nil
}

/// Scales the display's picture to the output size, marks the point and writes the JPEG.
func finish(_ image: CGImage, display: CGRect, window: [String: Any]?) -> Never {
    let width = min(MAX_WIDTH, Double(image.width)).rounded()
    let height = (width * display.height / display.width).rounded()
    guard
        let context = CGContext(
            data: nil, width: Int(width), height: Int(height), bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue)
    else { failed("could not draw the picture") }
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))

    // The marker Point and Ask shows on screen, in display points: a 34pt white halo, a 30pt
    // accent ring with an 18% fill and an 8pt dot. The same in both themes.
    let scale = width / display.width
    let center = CGPoint(x: (point.x - display.minX) * scale, y: height - (point.y - display.minY) * scale)
    func circle(_ diameter: Double) -> CGRect {
        let radius = diameter / 2 * scale
        return CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2)
    }
    let accent = (red: 244.0 / 255, green: 122.0 / 255, blue: 63.0 / 255)
    context.setLineWidth(2 * scale)
    context.setFillColor(red: accent.red, green: accent.green, blue: accent.blue, alpha: 0.18)
    context.fillEllipse(in: circle(30))
    context.setStrokeColor(red: 1, green: 1, blue: 1, alpha: 1)
    context.strokeEllipse(in: circle(32))
    context.setStrokeColor(red: accent.red, green: accent.green, blue: accent.blue, alpha: 1)
    context.strokeEllipse(in: circle(28))
    context.setFillColor(red: accent.red, green: accent.green, blue: accent.blue, alpha: 1)
    context.fillEllipse(in: circle(8))

    let jpeg = NSMutableData()
    guard let marked = context.makeImage(),
        let destination = CGImageDestinationCreateWithData(jpeg, UTType.jpeg.identifier as CFString, 1, nil)
    else { failed("could not encode the picture") }
    CGImageDestinationAddImage(
        destination, marked, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { failed("could not encode the picture") }

    // One picture per shortcut press, so a millisecond name does not repeat; if it ever did,
    // O_EXCL fails this one rather than overwrite the other.
    let file = URL(fileURLWithPath: outDir)
        .appendingPathComponent("point-\(Int(Date().timeIntervalSince1970 * 1000)).jpg").path
    let fd = open(file, O_WRONLY | O_CREAT | O_EXCL, 0o600)
    guard fd >= 0 else { failed("could not create \(file): \(String(cString: strerror(errno)))") }
    let written = write(fd, jpeg.bytes, jpeg.length)
    close(fd)
    guard written == jpeg.length else { failed("could not write \(file)") }

    reply([
        "ok": true, "file": file, "width": width, "height": height,
        "display": json(display), "point": ["x": Double(point.x), "y": Double(point.y)],
        "window": window ?? NSNull(),
    ])
}

if devFake {
    let display = CGRect(x: 0, y: 0, width: 1440, height: 900)
    let frame = CGRect(x: 200, y: 120, width: 900, height: 600)
    guard display.contains(point) else { reply(["ok": false, "error": "no-display"]) }
    let context = CGContext(
        data: nil, width: Int(display.width), height: Int(display.height), bitsPerComponent: 8,
        bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue)!
    context.setFillColor(gray: 0.5, alpha: 1)
    context.fill(display)
    context.setFillColor(gray: 0.9, alpha: 1)
    context.fill(CGRect(x: frame.minX, y: display.height - frame.maxY, width: frame.width, height: frame.height))
    let window: [String: Any]? =
        frame.contains(point)
        ? ["app": "Fixture", "bundleId": "dev.nuphos.point-fixture", "title": "Point fixture", "bounds": json(frame)]
        : nil
    finish(context.makeImage()!, display: display, window: window)
}

guard CGPreflightScreenCaptureAccess() else { reply(["ok": false, "error": "no-screen-access"]) }
var displayID: CGDirectDisplayID = 0
var displayCount: UInt32 = 0
guard CGGetDisplaysWithPoint(point, 1, &displayID, &displayCount) == .success, displayCount == 1 else {
    reply(["ok": false, "error": "no-display"])
}
let displayBounds = CGDisplayBounds(displayID)

Task {
    do {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first(where: { $0.displayID == displayID }) else {
            reply(["ok": false, "error": "no-display"])
        }
        let pixelWidth = Double(CGDisplayCopyDisplayMode(displayID)?.pixelWidth ?? display.width)
        let configuration = SCStreamConfiguration()
        configuration.width = Int(min(MAX_WIDTH, pixelWidth))
        configuration.height = Int((Double(configuration.width) * displayBounds.height / displayBounds.width).rounded())
        configuration.showsCursor = false
        let image = try await SCScreenshotManager.captureImage(
            contentFilter: SCContentFilter(display: display, excludingWindows: []), configuration: configuration)
        finish(image, display: displayBounds, window: windowUnderPoint())
    } catch {
        failed("capture failed: \(error.localizedDescription)")
    }
}
dispatchMain()
