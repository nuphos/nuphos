import Foundation

/// Stands in for the app's transport, which needs its Vault: these checks use a team that does not encrypt.
enum TeamTextTransport {
    static func data(
        for request: URLRequest, send: @MainActor (URLRequest) async throws -> (Data, URLResponse)
    ) async throws -> (Data, URLResponse) { try await send(request) }
}
