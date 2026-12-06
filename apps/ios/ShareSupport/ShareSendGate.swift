/// Whether the share sheet may send: not while the Bot list is open, since the
/// chosen Bot's name is off screen then (#6037).
enum ShareSendGate {
    static func allows(hasBot: Bool, picking: Bool, sending: Bool, sent: Bool) -> Bool {
        hasBot && !picking && !sending && !sent
    }
}
