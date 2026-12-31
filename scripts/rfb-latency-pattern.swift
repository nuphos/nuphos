// A test picture for scripts/rfb-latency-probe.mjs on a Mac, in a borderless window over
// everything at the top-left of the main display, closed after SECONDS.
//
//   swiftc -O scripts/rfb-latency-pattern.swift -o rfb-latency-pattern
//   ./rfb-latency-pattern animate WIDTH HEIGHT SECONDS   # stripes and a square moving every display frame
//   ./rfb-latency-pattern follow SECONDS                 # still, but for a square under the pointer
//
// `follow` changes the picture only when the pointer moves, so the probe's input-to-frame is
// input-to-pixel: the time from a pointer event leaving the viewer to a frame that shows it.

import AppKit

let arguments = CommandLine.arguments
guard arguments.count >= 3, ["animate", "follow"].contains(arguments[1]) else {
    fputs("usage: rfb-latency-pattern animate WIDTH HEIGHT SECONDS | follow SECONDS\n", stderr)
    exit(64)
}
let follow = arguments[1] == "follow"
let screen = NSScreen.main!.frame
let size = follow ? screen.size : CGSize(width: Double(arguments[2])!, height: Double(arguments[3])!)
let seconds = Double(arguments.last!)!

final class Picture: NSView {
    var tick = 0.0
    var pointer = NSPoint.zero

    override func draw(_ rect: NSRect) {
        if follow {
            NSColor.white.setFill()
            bounds.fill()
            NSColor.black.setFill()
            NSRect(x: pointer.x - 40, y: pointer.y - 40, width: 80, height: 80).fill()
            return
        }
        tick += 1
        for i in 0..<40 {
            let hue = (Double(i) * 0.025 + tick * 0.01).truncatingRemainder(dividingBy: 1)
            NSColor(hue: hue, saturation: 0.8, brightness: 0.9, alpha: 1).setFill()
            NSRect(x: 0, y: Double(i) * size.height / 40, width: size.width, height: size.height / 40 + 1).fill()
        }
        NSColor.black.setFill()
        NSRect(x: (tick * 13).truncatingRemainder(dividingBy: size.width - 60), y: size.height / 2 - 30, width: 60, height: 60).fill()
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let window = NSWindow(contentRect: NSRect(x: screen.minX, y: screen.maxY - size.height, width: size.width, height: size.height),
                      styleMask: .borderless, backing: .buffered, defer: false)
window.level = .floating
let picture = Picture()
window.contentView = picture
window.orderFrontRegardless()
Timer.scheduledTimer(withTimeInterval: 1.0 / 120, repeats: true) { _ in
    guard follow else { return picture.needsDisplay = true }
    let at = window.convertPoint(fromScreen: NSEvent.mouseLocation)
    if at != picture.pointer {
        picture.pointer = at
        picture.needsDisplay = true
    }
}
Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { _ in exit(0) }
app.run()
