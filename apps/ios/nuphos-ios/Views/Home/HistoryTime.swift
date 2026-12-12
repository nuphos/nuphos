import Foundation

/// How long ago a date was, in the app's language: `just now`, then the largest
/// whole unit from minutes to years (`5 min`, `2 hr`, `3 days` in English).
enum HistoryTime {
    /// The language the rest of the screen is shown in, as `String(localized:)` picks it.
    static var appLanguage: Locale { Locale(identifier: Bundle.main.preferredLocalizations.first ?? "en") }

    static func format(_ date: Date, now: Date = .now, locale: Locale = appLanguage) -> String {
        var calendar = Calendar.current
        calendar.locale = locale
        let formatter = DateComponentsFormatter()
        formatter.calendar = calendar
        formatter.unitsStyle = .short
        formatter.allowedUnits = [.year, .month, .day, .hour, .minute]
        for unit: Calendar.Component in [.year, .month, .day, .hour, .minute] {
            let count = calendar.dateComponents([unit], from: date, to: max(date, now)).value(for: unit) ?? 0
            if count > 0 {
                var one = DateComponents()
                one.setValue(count, for: unit)
                return formatter.string(from: one) ?? "\(count)"
            }
        }
        return String(localized: "just now")
    }

    /// `format` as a sentence: `just now`, or `2 hr ago`.
    static func ago(_ date: Date, now: Date = .now, locale: Locale = appLanguage) -> String {
        let time = format(date, now: now, locale: locale)
        return now.timeIntervalSince(date) < 60 ? time : String(localized: "\(time) ago")
    }

    /// A list row's stamp, as Messages dates a chat: the time today, then Yesterday,
    /// the weekday within the week, and the date after that.
    static func stamp(_ date: Date, now: Date = .now, calendar: Calendar = .current) -> String {
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)).day ?? 0
        switch days {
        case ...0: return date.formatted(date: .omitted, time: .shortened)
        case 1: return String(localized: "Yesterday")
        case ..<7: return date.formatted(.dateTime.weekday(.wide))
        default: return date.formatted(.dateTime.month(.defaultDigits).day().year(.twoDigits))
        }
    }
}
