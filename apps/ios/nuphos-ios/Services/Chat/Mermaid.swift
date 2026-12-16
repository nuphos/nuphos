import Foundation

/// Offline, network-isolated Mermaid rendering rules shared by the inline card
/// and fullscreen viewer. Diagram source is JSON-encoded (never interpolated raw
/// into HTML) and rendered with a locally bundled `mermaid.min.js`.
enum Mermaid {
    static let languages: Set<String> = ["mermaid"]
    static let sourceMax = 100_000
    static let minHeight = 80.0
    static let maxHeight = 360.0
    static let placeholderHeight = 140.0

    static let csp = [
        "default-src 'none'",
        "script-src 'unsafe-inline'",
        "style-src 'unsafe-inline'",
        "img-src data:",
        "connect-src 'none'",
        "frame-src 'none'",
        "object-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
    ].joined(separator: "; ")

    /// Whether a code fence should render as a Mermaid diagram.
    static func runs(language: String?, code: String) -> Bool {
        guard let token = language?.trimmingCharacters(in: .whitespaces).split(separator: " ").first?.lowercased() else {
            return false
        }
        return languages.contains(token)
            && !code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && code.count <= sourceMax
    }

    static func clampHeight(_ height: Double) -> Double {
        height.isFinite ? min(max(height, minHeight), maxHeight) : minHeight
    }

    /// Encodes `value` as a safe JavaScript string literal that cannot close a `<script>` tag.
    static func jsonString(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [value]),
              let array = String(data: data, encoding: .utf8),
              array.count >= 2 else {
            return "\"\""
        }
        return String(array.dropFirst().dropLast())
            .replacingOccurrences(of: "<", with: "\\u003c")
            .replacingOccurrences(of: "\u{2028}", with: "\\u2028")
            .replacingOccurrences(of: "\u{2029}", with: "\\u2029")
    }

    /// Bundled `mermaid.min.js` loaded once from the app bundle.
    static let bundledScript: String? = {
        guard let url = Bundle.main.url(forResource: "mermaid.min", withExtension: "js") else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
    }()

    /// Self-contained HTML shell with CSP first and a dynamic theme bridge.
    static func document(_ source: String, dark: Bool, fullscreen: Bool = false) -> String {
        let scheme = dark ? "dark" : "light"
        let viewport = fullscreen
            ? "width=device-width,initial-scale=1,minimum-scale=1,maximum-scale=4,user-scalable=yes"
            : "width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"
        let bodyStyle = fullscreen
            ? "margin:0;padding:16px;min-height:100vh;box-sizing:border-box;display:flex;align-items:center;justify-content:center;background:transparent;"
            : "margin:0;padding:12px;overflow:hidden;background:transparent;"
        let svgRule = fullscreen
            ? "#root{width:100%;display:flex;align-items:center;justify-content:center;}#root svg{display:block;max-width:100%;height:auto;}"
            : "#root{width:100%;display:flex;align-items:center;justify-content:center;}#root svg{display:block;max-width:100%;max-height:336px;width:auto;height:auto;}"
        let literal = jsonString(source)
        return """
        <!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="\(csp)"><meta name="viewport" content="\(viewport)"><style>:root{color-scheme:\(scheme);}html,body{\(bodyStyle)}\(svgRule)</style></head><body><div id="root"></div><script>(function(){var SOURCE=\(literal);var seq=0;var post=function(m){try{window.webkit.messageHandlers.nuphos.postMessage(m);}catch(e){}};var render=function(isDark){if(typeof mermaid==='undefined'){post({t:'e'});return;}document.documentElement.style.colorScheme=isDark?'dark':'light';try{mermaid.initialize({startOnLoad:false,securityLevel:'strict',suppressErrorRendering:true,theme:isDark?'dark':'default',fontFamily:'-apple-system,system-ui,sans-serif'});var id='nuphos-m-'+(++seq);mermaid.render(id,SOURCE).then(function(res){var root=document.getElementById('root');root.innerHTML=res.svg;var svg=root.querySelector('svg');if(!svg){post({t:'e'});return;}requestAnimationFrame(function(){var r=svg.getBoundingClientRect();post({t:'r',h:Math.ceil(r.height+24)});});}).catch(function(){post({t:'e'});});}catch(e){post({t:'e'});}};window.__nuphosMermaidTheme=function(isDark){render(!!isDark);};render(\(dark ? "true" : "false"));})();</script></body></html>
        """
    }
}
