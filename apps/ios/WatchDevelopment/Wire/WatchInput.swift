import Foundation

enum WristInputError: Error {
    case empty, tooLong
}

func clean(_ value: String) throws -> String {
    let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { throw WristInputError.empty }
    guard text.count <= 400, text.utf8.count <= 4096 else { throw WristInputError.tooLong }
    return text
}
