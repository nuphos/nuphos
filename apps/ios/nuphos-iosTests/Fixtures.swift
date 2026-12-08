import Foundation

/// A file from apps/ios/tests/fixtures, found from this source file rather than
/// the working directory, which the test host does not set.
func fixture(_ name: String, file: StaticString = #filePath) -> URL {
    URL(fileURLWithPath: "\(file)")
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .appendingPathComponent("tests/fixtures/\(name)")
}
