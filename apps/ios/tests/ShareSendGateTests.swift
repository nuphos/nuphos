import Foundation

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); exit(1) }
}

@main struct ShareSendGateTests {
    static func main() {
        check(ShareSendGate.allows(hasBot: true, picking: false, sending: false, sent: false), "a chosen Bot sends")
        check(!ShareSendGate.allows(hasBot: true, picking: true, sending: false, sent: false), "Send stays off while the Bot list is open (#6037)")
        check(!ShareSendGate.allows(hasBot: false, picking: false, sending: false, sent: false), "no Bot, no send")
        check(!ShareSendGate.allows(hasBot: true, picking: false, sending: true, sent: false), "no second send while one is in flight")
        check(!ShareSendGate.allows(hasBot: true, picking: false, sending: false, sent: true), "no send after it was sent")
        print("share send gate ok")
    }
}
