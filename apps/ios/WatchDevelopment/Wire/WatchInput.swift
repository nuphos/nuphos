import Foundation

enum WristInputError: String, Error {
    case empty = "請先輸入文字。"
    case tooLong = "請縮短到 400 字以內。"
}

func clean(_ value: String) throws -> String {
    let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { throw WristInputError.empty }
    guard text.count <= 400, text.utf8.count <= 4096 else { throw WristInputError.tooLong }
    return text
}
