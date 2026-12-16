import Foundation

// What the watch shows for the wire's identifiers. The wire carries ids, not words, so a
// message is worded in the watch's own language, whichever language the phone uses.

extension PickerSection {
    var title: String {
        switch self {
        case .inbox: String(localized: "Inbox")
        case .bots: String(localized: "Bots")
        case .groups: String(localized: "Group chats")
        }
    }
}

extension WristPost.Hint {
    var label: String {
        switch self {
        case .attachment: String(localized: "Attachment")
        case .inbox: String(localized: "Waiting question")
        case .unsupported: String(localized: "Other content")
        }
    }
}

extension LiveProblem {
    var text: String {
        switch self {
        case .outdated: String(localized: "This question changed or has ended. Please refresh.")
        case .uncertain: String(localized: "The answer wasn't confirmed. Check your phone's inbox.")
        case .usePhone: String(localized: "Handle this in the Nuphos inbox on your iPhone.")
        case .offline: String(localized: "Check your iPhone connection.")
        case .changed: String(localized: "The chat changed. Choose it again on the watch.")
        case .stopped: String(localized: "On your phone, go to Account → Apple Watch and turn on sync.")
        case .login: String(localized: "Sign in again on your iPhone.")
        case .consent: String(localized: "Accept the AI terms of use in Nuphos first.")
        case .denied: String(localized: "Check your permissions in Nuphos.")
        case .readOnly: String(localized: "Read-only for now.")
        case .large: String(localized: "Too long. View it on your phone.")
        case .delivery: String(localized: "Delivery wasn't confirmed. Check the chat first.")
        case .service: String(localized: "Can't update right now.")
        case .storage: String(localized: "Unlock your iPhone first.")
        case .identity: String(localized: "Confirm the current account on your iPhone.")
        case .configuration: String(localized: "Check the Nuphos connection settings on your iPhone.")
        case .invalid: String(localized: "Sign-in was interrupted or timed out. Start again.")
        }
    }
}

extension WristInputError {
    var text: String {
        switch self {
        case .empty: String(localized: "Type some text first.")
        case .tooLong: String(localized: "Keep it under 400 characters.")
        }
    }
}
