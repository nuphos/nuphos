import Foundation

/// Sandboxed HTML document builder, navigation guard, and `window.nuphos.board` bridge host for Team Boards.
/// Mirrors Desktop's `teamBoardSandbox.ts` and `teamBoardHost.ts` (#7138).
enum TeamBoardSandbox {
    /// Strict CSP: inline scripts/styles and data/blob media only; zero network, frames, forms, or base override.
    static let csp = [
        "default-src 'none'",
        "script-src 'unsafe-inline'",
        "style-src 'unsafe-inline'",
        "img-src data: blob:",
        "font-src data:",
        "connect-src 'none'",
        "frame-src 'none'",
        "object-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
    ].joined(separator: "; ")

    static let messageHandlerName = "nuphosBoard"
    static let writesPerMinute = 60

    enum Op: String, Equatable, Sendable {
        case list, get, create, update, remove
    }

    struct Request: Equatable, Sendable {
        let id: Int
        let op: Op
        let args: [JSONValue]
    }

    enum NavigationKind: Equatable, Sendable {
        case other
        case linkActivated
        case blocked
    }

    /// Only allows the initial `about:` main-frame load and in-page `#fragment` links on `about:`.
    /// All external navigations (`http`, `https`, `file`, `javascript`, `data`, subframes, forms) are cancelled.
    static func allowNavigation(kind: NavigationKind, isMainFrame: Bool, url: URL?) -> Bool {
        guard isMainFrame, let url else { return false }
        let scheme = url.scheme?.lowercased()
        if kind == .other, scheme == "about" { return true }
        if kind == .linkActivated, scheme == "about", url.fragment != nil { return true }
        return false
    }

    /// Wraps a Board's HTML behind our fixed `<head>` (no-DNS-prefetch, strict CSP, viewport, responsive defaults,
    /// WebRTC/popup lockdown, and `window.nuphos.board` bridge) with resource hints stripped.
    static func document(_ html: String, boardId: String, nonce: String, dark: Bool) -> String {
        let theme = dark ? "dark" : "light"
        let hasViewport = html.range(of: #"<meta\b[^>]*\bname\s*=\s*["']?viewport\b"#, options: [.regularExpression, .caseInsensitive]) != nil
        let viewport = hasViewport ? "" : "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover\">"
        let responsive = "<style>"
            + ":root{color-scheme:\(theme);\(cssVars(Visualize.vars(dark: dark)))}"
            + ":where(html){-webkit-text-size-adjust:100%;text-size-adjust:100%}"
            + ":where(body){margin:0;background:transparent;color:var(--nuphos-text);font:15px/1.5 var(--nuphos-font)}"
            + ":where(img,video,canvas){max-width:100%;height:auto}"
            + ":where(svg,iframe,embed,object,table){max-width:100%}"
            + ":where(pre){overflow-x:auto}"
            + "</style>"

        return "<!doctype html><html><head>"
            + "<meta http-equiv=\"x-dns-prefetch-control\" content=\"off\">"
            + "<meta http-equiv=\"Content-Security-Policy\" content=\"\(csp)\">"
            + "<meta charset=\"utf-8\">"
            + viewport
            + responsive
            + "<script>\(bridgeScript(boardId: boardId, nonce: nonce, theme: theme))</script>"
            + "</head>"
            + Visualize.stripResourceHints(html)
    }

    static func parseRequest(_ raw: Any, expectedNonce: String) -> Request? {
        guard let body = raw as? [String: Any],
              let nonce = body["nonce"] as? String, nonce == expectedNonce,
              let opRaw = body["op"] as? String, let op = Op(rawValue: opRaw),
              let idNum = body["id"] as? NSNumber, !isBoolNumber(idNum) else {
            return nil
        }
        let idDouble = idNum.doubleValue
        guard idDouble.isFinite, idDouble == floor(idDouble), idDouble >= 1, idDouble <= Double(Int.max) else {
            return nil
        }
        let argsArray = (body["args"] as? [Any]) ?? []
        let args: [JSONValue]
        if let jsonData = try? JSONSerialization.data(withJSONObject: argsArray),
           let decoded = try? JSONDecoder().decode([JSONValue].self, from: jsonData) {
            args = decoded
        } else {
            args = []
        }
        return Request(id: Int(idDouble), op: op, args: args)
    }

    /// Encodes a host payload to deliver safely to `window.__nuphosBoardReceive(nonce, payload)`.
    static func dispatchScript(nonce: String, payload: JSONValue) -> String? {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        guard let nonceData = try? encoder.encode(nonce),
              let payloadData = try? encoder.encode(payload),
              let nonceJSON = String(data: nonceData, encoding: .utf8),
              let payloadJSON = String(data: payloadData, encoding: .utf8) else {
            return nil
        }
        let safePayload = payloadJSON
            .replacingOccurrences(of: "\u{2028}", with: "\\u2028")
            .replacingOccurrences(of: "\u{2029}", with: "\\u2029")
        return "window.__nuphosBoardReceive&&window.__nuphosBoardReceive(\(nonceJSON),\(safePayload));"
    }

    static func themePayload(dark: Bool) -> JSONValue {
        let vars = Visualize.vars(dark: dark).mapValues(JSONValue.string)
        return .object(["type": .string("theme"), "theme": .string(dark ? "dark" : "light"), "vars": .object(vars)])
    }

    static func changePayload(items: [TeamBoardItem]) -> JSONValue {
        let encoded: [JSONValue] = items.map { item in
            .object(["id": .string(item.id), "version": .number(Double(item.version)), "data": item.data])
        }
        return .object(["type": .string("change"), "items": .array(encoded)])
    }

    private static func isBoolNumber(_ number: NSNumber) -> Bool {
        CFGetTypeID(number) == CFBooleanGetTypeID()
    }

    private static let cssName = try! NSRegularExpression(pattern: #"^--[\w-]+$"#)

    private static func cssVars(_ vars: [String: String]) -> String {
        vars.sorted { $0.key < $1.key }
            .filter { name, value in
                cssName.firstMatch(in: name, range: NSRange(name.startIndex..., in: name)) != nil
                    && !value.contains { ";{}<>".contains($0) }
            }
            .map { "\($0.key):\($0.value)" }
            .joined(separator: ";")
    }

    private static func jsString(_ value: String) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        let raw = (try? encoder.encode(value)).flatMap { String(data: $0, encoding: .utf8) } ?? "\"\""
        return raw
            .replacingOccurrences(of: "</", with: "<\\/")
            .replacingOccurrences(of: "\u{2028}", with: "\\u2028")
            .replacingOccurrences(of: "\u{2029}", with: "\\u2029")
    }

    /// ES5 self-contained bridge matching Desktop's `window.nuphos.board` contract.
    private static func bridgeScript(boardId: String, nonce: String, theme: String) -> String {
        """
        (function(){
        ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel'].forEach(function(k){try{delete window[k];window[k]=undefined}catch(e){}});
        window.open=function(){return null};
        var nonce=\(jsString(nonce)),seq=0,pending={},listeners=[];
        var board={id:\(jsString(boardId)),theme:\(jsString(theme))};
        document.documentElement.dataset.theme=board.theme;
        document.documentElement.style.colorScheme=board.theme;
        function notify(type,value){for(var i=0;i<listeners.length;i++){if(listeners[i].type!==type)continue;try{listeners[i].cb(value)}catch(e){setTimeout(function(){throw e})}}}
        function on(type,cb){if(typeof cb!=='function')return function(){};var l={type:type,cb:cb};listeners.push(l);return function(){var i=listeners.indexOf(l);if(i>=0)listeners.splice(i,1)}}
        function call(op,args){return new Promise(function(resolve,reject){var id=++seq;pending[id]={resolve:resolve,reject:reject};try{window.webkit.messageHandlers.\(messageHandlerName).postMessage({nonce:nonce,id:id,op:op,args:args})}catch(e){delete pending[id];var err=new Error('Bridge unavailable');err.code='bridge_unavailable';reject(err)}})}
        window.__nuphosBoardReceive=function(n,d){if(n!==nonce||!d)return;
        if(d.type==='result'){var p=pending[d.id];if(!p)return;delete pending[d.id];
        if(d.ok)p.resolve(d.value);else{var err=new Error(d.error&&d.error.message||'error');err.code=d.error&&d.error.code||'error';p.reject(err)}}
        else if(d.type==='change'){notify('change',d.items)}
        else if(d.type==='theme'){board.theme=d.theme;var root=document.documentElement;root.dataset.theme=d.theme;root.style.colorScheme=d.theme;
        if(d.vars){for(var k in d.vars){if(/^--[\\w-]+$/.test(k))root.style.setProperty(k,String(d.vars[k]))}}
        notify('theme',d.theme)}};
        board.items={
        list:function(){return call('list',[])},
        get:function(id){return call('get',[id])},
        create:function(data){return call('create',[data])},
        update:function(id,version,data){return call('update',[id,version,data])},
        remove:function(id,version){return call('remove',[id,version])}};
        board.onChange=function(cb){return on('change',cb)};
        board.onTheme=function(cb){return on('theme',cb)};
        window.nuphos=window.nuphos||{};window.nuphos.board=board;
        })();
        """
    }
}

/// Items backend contract injected into `TeamBoardHost` so unit tests run without network I/O.
protocol TeamBoardItemsClient: Sendable {
    func list(teamId: String, boardId: String) async throws -> [TeamBoardItem]
    func create(teamId: String, boardId: String, data: JSONValue) async throws -> TeamBoardItem
    func update(teamId: String, boardId: String, itemId: String, version: Int, data: JSONValue) async throws -> TeamBoardItem
    func delete(teamId: String, boardId: String, itemId: String, version: Int) async throws
}

struct LiveTeamBoardItemsClient: TeamBoardItemsClient {
    let token: String

    func list(teamId: String, boardId: String) async throws -> [TeamBoardItem] {
        try await TeamBoardsAPI.items(token: token, teamId: teamId, boardId: boardId)
    }

    func create(teamId: String, boardId: String, data: JSONValue) async throws -> TeamBoardItem {
        try await TeamBoardsAPI.createItem(token: token, teamId: teamId, boardId: boardId, data: data)
    }

    func update(teamId: String, boardId: String, itemId: String, version: Int, data: JSONValue) async throws -> TeamBoardItem {
        try await TeamBoardsAPI.updateItem(token: token, teamId: teamId, boardId: boardId, itemId: itemId, version: version, data: data)
    }

    func delete(teamId: String, boardId: String, itemId: String, version: Int) async throws {
        try await TeamBoardsAPI.deleteItem(token: token, teamId: teamId, boardId: boardId, itemId: itemId, version: version)
    }
}

/// Answers one Board's `window.nuphos.board.items.*` calls, scoped strictly to `(teamId, boardId)`,
/// validating arguments and enforcing a 60 writes/minute sliding-window limit.
@MainActor
final class TeamBoardHost {
    private struct HostError: Error {
        let code: String
        let message: String
    }

    private let teamId: String
    private let boardId: String
    private let client: any TeamBoardItemsClient
    private let now: @Sendable () -> TimeInterval
    private var writes: [TimeInterval] = []

    init(
        teamId: String,
        boardId: String,
        client: any TeamBoardItemsClient,
        now: @escaping @Sendable () -> TimeInterval = { Date().timeIntervalSince1970 }
    ) {
        self.teamId = teamId
        self.boardId = boardId
        self.client = client
        self.now = now
    }

    func handle(_ request: TeamBoardSandbox.Request) async -> JSONValue {
        do {
            let value = try await run(request)
            return .object([
                "type": .string("result"),
                "id": .number(Double(request.id)),
                "ok": .bool(true),
                "value": value,
            ])
        } catch let error as HostError {
            return failure(id: request.id, code: error.code, message: error.message)
        } catch let error as AgentChatAPI.Conflict {
            if case let .other(code, message, _) = error {
                return failure(id: request.id, code: code ?? "error", message: message)
            }
            return failure(id: request.id, code: "error", message: error.localizedDescription)
        } catch {
            return failure(id: request.id, code: "error", message: error.localizedDescription)
        }
    }

    private func run(_ request: TeamBoardSandbox.Request) async throws -> JSONValue {
        switch request.op {
        case .list:
            let items = try await client.list(teamId: teamId, boardId: boardId)
            return .array(items.map(encodeItem))
        case .get:
            let id = try requireItemId(request.args.first)
            let items = try await client.list(teamId: teamId, boardId: boardId)
            guard let found = items.first(where: { $0.id == id }) else {
                throw HostError(code: "not_found", message: "Item not found")
            }
            return encodeItem(found)
        case .create:
            let payload = try requireDataObject(request.args.first)
            try recordWrite()
            let created = try await client.create(teamId: teamId, boardId: boardId, data: payload)
            return encodeItem(created)
        case .update:
            let id = try requireItemId(request.args.count > 0 ? request.args[0] : nil)
            let version = try requireVersion(request.args.count > 1 ? request.args[1] : nil)
            let payload = try requireDataObject(request.args.count > 2 ? request.args[2] : nil)
            try recordWrite()
            let updated = try await client.update(teamId: teamId, boardId: boardId, itemId: id, version: version, data: payload)
            return encodeItem(updated)
        case .remove:
            let id = try requireItemId(request.args.count > 0 ? request.args[0] : nil)
            let version = try requireVersion(request.args.count > 1 ? request.args[1] : nil)
            try recordWrite()
            try await client.delete(teamId: teamId, boardId: boardId, itemId: id, version: version)
            return .null
        }
    }

    private func recordWrite() throws {
        let at = now()
        writes.removeAll { $0 <= at - 60 }
        if writes.count >= TeamBoardSandbox.writesPerMinute {
            throw HostError(code: "rate_limited", message: "Too many writes; try again in a minute.")
        }
        writes.append(at)
    }

    private func requireItemId(_ value: JSONValue?) throws -> String {
        // Item ids come from Board HTML and end up in a request path, so only plain id characters pass.
        guard let id = value?.stringValue, !id.isEmpty, id.count <= 128,
              id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") })
        else {
            throw HostError(code: "invalid_request", message: "id")
        }
        return id
    }

    private func requireVersion(_ value: JSONValue?) throws -> Int {
        guard let raw = value?.numberValue, raw.isFinite, raw == floor(raw), raw >= 1, raw <= Double(Int.max) else {
            throw HostError(code: "invalid_request", message: "version")
        }
        return Int(raw)
    }

    private func requireDataObject(_ value: JSONValue?) throws -> JSONValue {
        guard case .object = value else {
            throw HostError(code: "invalid_request", message: "data")
        }
        return value!
    }

    private func encodeItem(_ item: TeamBoardItem) -> JSONValue {
        .object(["id": .string(item.id), "version": .number(Double(item.version)), "data": item.data])
    }

    private func failure(id: Int, code: String, message: String) -> JSONValue {
        .object([
            "type": .string("result"),
            "id": .number(Double(id)),
            "ok": .bool(false),
            "error": .object(["code": .string(code), "message": .string(message)]),
        ])
    }
}
