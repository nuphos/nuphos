#if DEBUG
import Foundation
import OSLog

/// Opt-in simulator fixtures; never compiled into a release build.
nonisolated final class PreviewTransport: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { PreviewIsolation.route(request.url) != .local }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard PreviewIsolation.route(request.url) == .fixture, let url = request.url else {
            PreviewIsolation.report(request.url)
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet, userInfo: [
                NSLocalizedDescriptionKey: "Preview mode blocked this request",
            ]))
            return
        }
        let env = ProcessInfo.processInfo.environment
        let file = env["NUPHOS_PREVIEW_RESPONSES"] ?? UserDefaults.standard.string(forKey: "previewResponses") ?? ""
        let responses = (try? Data(contentsOf: URL(fileURLWithPath: file))).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        let key = "\(request.httpMethod ?? "GET") \(url.path)"
        // Simulator regression scripts read this to see which requests ran.
        Logger(subsystem: "ai.nuphos.ios", category: "preview").notice("preview_request \(key, privacy: .public)")
        // UI tests read this to see what a request sent: one JSON line per request with a JSON body.
        if let log = env["NUPHOS_PREVIEW_REQUESTS"], let sent = Self.body(of: request),
           let line = try? JSONSerialization.data(withJSONObject: ["request": key, "body": sent]) {
            Self.append(line + Data("\n".utf8), to: log)
        }
        // `GET /path?name=value` answers only requests with that query item; the last items are the
        // narrowest filters (a chats listing's `kind=channel`), so they are tried first.
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let entry = items.reversed().lazy.compactMap { responses["\(key)?\($0.name)=\($0.value ?? "")"] as? [String: Any] }.first
            ?? responses[key] as? [String: Any]
        // Every send first asks whether its team encrypts; a fixture that does not say has none that does.
        let team = request.httpMethod == "GET" && url.pathComponents.dropLast().last == "teams"
        let status = entry?["status"] as? Int ?? (team ? 200 : 404)
        let missing: [String: Any] = team ? [:] : ["error": ["message": "No preview response for \(key)"]]
        let body = entry?["body"] ?? missing
        // `$FIXTURE_DIR` in a body is the fixture's folder, so a transfer link can name a local image:
        // image views load with their own session, which this transport never sees.
        let json = (try? JSONSerialization.data(withJSONObject: body, options: [.fragmentsAllowed, .withoutEscapingSlashes])) ?? Data()
        let folder = URL(fileURLWithPath: file).deletingLastPathComponent().path
        let data = (entry?["bodyBase64"] as? String).flatMap { Data(base64Encoded: $0) }
            ?? Data((String(data: json, encoding: .utf8) ?? "").replacingOccurrences(of: "$FIXTURE_DIR", with: folder).utf8)
        let respond = { [self] in
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: (entry?["headers"] as? [String: String]) ?? ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        }
        // `delayMs` holds this response only, to look at what is on screen while it is on its way;
        // the others answer meanwhile, as a slow server would. It lands on the thread that asked.
        guard let delay = entry?["delayMs"] as? Int else { return respond() }
        let loop = CFRunLoopGetCurrent()
        DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(delay)) {
            CFRunLoopPerformBlock(loop, CFRunLoopMode.commonModes.rawValue, respond)
            CFRunLoopWakeUp(loop)
        }
    }
    override func stopLoading() {}

    /// A URL protocol sees an upload's body as a stream.
    private static func body(of request: URLRequest) -> Any? {
        var data = request.httpBody
        if data == nil, let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var read = Data()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { read.append(buffer, count: count) }
            data = read
        }
        return data.flatMap { try? JSONSerialization.jsonObject(with: $0) }
    }

    private static func append(_ line: Data, to path: String) {
        if !FileManager.default.fileExists(atPath: path) { FileManager.default.createFile(atPath: path, contents: nil) }
        guard let file = FileHandle(forWritingAtPath: path) else { return }
        defer { try? file.close() }
        _ = try? file.seekToEnd()
        try? file.write(contentsOf: line)
    }
}
#endif
