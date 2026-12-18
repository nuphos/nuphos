import Foundation

private var failures = 0

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); failures += 1 }
}

private func expect(_ actual: String, _ expected: String, _ message: String) {
    check(actual == expected, "\(message)\n  expected: \(expected.debugDescription)\n  actual:   \(actual.debugDescription)")
}

/// Read aloud's text and language rules (#6007).
@main struct ReadAloudTextTests {
    static func main() {
        dropsMarkdownMarks()
        readsLinksAsTheirText()
        readsLongInlineCodeAsACue()
        replacesCodeAndTables()
        removesEmoji()
        detectsLanguage()
        picksChineseScriptAndEnglishRegion()
        speaksCuesInTheReplyLanguage()
        cutsLongReplies()
        splitsIntoChunks()
        if failures > 0 { print("read aloud text: \(failures) failed"); exit(1) }
        print("read aloud text ok")
    }

    static func dropsMarkdownMarks() {
        let text = """
        # Deploy plan

        **Step one** is to *check* the ~~old~~ `kubectl` context.
        - first item
        1. numbered item
        > quoted line
        - [x] done task

        ---
        keep snake_case_names and 2 * 3 = 6
        """
        expect(ReadAloudText.speakable(text), """
        Deploy plan
        Step one is to check the old kubectl context.
        first item
        numbered item
        quoted line
        done task
        keep snake_case_names and 2 * 3 = 6
        """, "Markdown marks are dropped, words stay")
        expect(ReadAloudText.speakable("line one\nline two"), "line one line two", "a soft break joins one paragraph")
    }

    static func readsLinksAsTheirText() {
        expect(ReadAloudText.speakable("See [the docs](https://example.com/a) now."), "See the docs now.", "a link reads as its text")
        let m = ReadAloudText.Marker.self
        expect(ReadAloudText.speakable("Open https://example.com/x?y=1 or <https://example.com>."), "Open \(m.link) or \(m.link) .",
               "a URL becomes one link cue")
        expect(ReadAloudText.speech(from: "Open https://example.com/x now", preferredLanguages: ["en-US"]).chunks.joined(), "Open link now",
               "the link cue is spoken")
        expect(ReadAloudText.speech(from: "請看 https://example.com/x 的說明", preferredLanguages: ["zh-Hant-TW"]).chunks.joined(), "請看 連結 的說明",
               "the link cue is spoken in the reply's language")
        expect(ReadAloudText.speakable("![chart](https://example.com/c.png) Done"), "Done", "images are left out")
        expect(ReadAloudText.speakable("Hi <b>there</b>"), "Hi there", "HTML tags are dropped")
    }

    static func readsLongInlineCodeAsACue() {
        expect(ReadAloudText.speakable("Run `kubectl get pods` now"), "Run kubectl get pods now", "short inline code keeps its words")
        let long = "`" + String(repeating: "a", count: 41) + "`"
        expect(ReadAloudText.speakable("Set \(long) here"), "Set \(ReadAloudText.Marker.inlineCode) here", "long inline code becomes a cue")
        expect(ReadAloudText.speech(from: "Set \(long) here", preferredLanguages: ["en-US"]).chunks.joined(), "Set code here", "spoken as code")
        let forty = "`" + String(repeating: "b", count: 40) + "`"
        expect(ReadAloudText.speakable("Set \(forty) here"), "Set \(String(repeating: "b", count: 40)) here", "forty characters stay")
        expect(ReadAloudText.speakable("Open `https://example.com/a`"), "Open \(ReadAloudText.Marker.link)",
               "a URL in inline code is still a link")
    }

    static func replacesCodeAndTables() {
        let text = """
        Run this:
        ```bash
        echo hi
        ```
        ```mermaid
        graph TD
        ```
        | a | b |
        |---|---|
        | 1 | 2 |
        After.
        """
        let m = ReadAloudText.Marker.self
        expect(ReadAloudText.speakable(text), "Run this:\n\(m.code)\n\(m.table)\nAfter.",
               "each code block and table becomes one cue; repeated code cues merge")
        let speech = ReadAloudText.speech(from: text, preferredLanguages: ["en-US"])
        expect(speech.chunks.joined(separator: "\n"), "Run this:\nCode omitted.\nTable omitted.\nAfter.", "cues are spoken in English")
        let open = ReadAloudText.speech(from: "Start\n```\nno closing fence", preferredLanguages: ["en-US"])
        expect(open.chunks.joined(separator: "\n"), "Start\nCode omitted.", "an unclosed fence hides the rest")
    }

    static func removesEmoji() {
        expect(ReadAloudText.removingEmoji("Done ✅ 🎉 👍🏽 👨‍👩‍👧 ❤️"), "Done     ", "emoji, skin tones and joiners go")
        expect(ReadAloudText.removingEmoji("Room #3, 42 items"), "Room #3, 42 items", "digits and # stay")
        expect(ReadAloudText.speakable("完成了 🎉！"), "完成了 ！", "emoji in Chinese text go")
    }

    static func detectsLanguage() {
        expect(ReadAloudText.language(of: "The deploy finished.", preferredLanguages: []), "en-US", "English")
        expect(ReadAloudText.language(of: "部署已經完成。", preferredLanguages: []), "zh-TW", "Chinese defaults to Traditional")
        expect(ReadAloudText.language(of: "デプロイが完了しました。", preferredLanguages: []), "ja-JP", "kana means Japanese")
        expect(ReadAloudText.language(of: "東京で kubectl を実行", preferredLanguages: []), "ja-JP", "kana wins over Han and Latin")
        expect(ReadAloudText.language(of: "使用 kubectl get pods 檢查狀態", preferredLanguages: []), "zh-TW",
               "Han counted against Latin words, not letters")
        expect(ReadAloudText.language(of: "Run kubectl get pods in the prod cluster 一下", preferredLanguages: []), "en-US",
               "mostly English stays English")
        expect(ReadAloudText.language(of: "배포가 완료되었습니다.", preferredLanguages: []), "ko-KR", "Hangul means Korean")
        expect(ReadAloudText.language(of: "การปรับใช้เสร็จสมบูรณ์แล้ว", preferredLanguages: []), "th-TH", "Thai script means Thai")
        expect(ReadAloudText.language(of: "Run kubectl in the prod cluster ครับ", preferredLanguages: []), "en-US",
               "mostly English with a Thai particle stays English")
        expect(ReadAloudText.language(of: "", preferredLanguages: []), "en-US", "empty falls back to English")
    }

    static func picksChineseScriptAndEnglishRegion() {
        expect(ReadAloudText.language(of: "部署完成", preferredLanguages: ["en-US", "zh-Hans-CN"]), "zh-CN", "Simplified first")
        expect(ReadAloudText.language(of: "部署完成", preferredLanguages: ["zh-Hant-TW"]), "zh-TW", "Traditional")
        expect(ReadAloudText.language(of: "部署完成", preferredLanguages: ["zh-Hant-HK"]), "zh-TW", "Hong Kong reads Mandarin Traditional")
        expect(ReadAloudText.language(of: "Done", preferredLanguages: ["ja-JP", "en-GB"]), "en-GB", "English keeps its region")
        expect(ReadAloudText.language(of: "Done", preferredLanguages: ["en"]), "en-US", "bare en")
    }

    static func speaksCuesInTheReplyLanguage() {
        let ja = ReadAloudText.speech(from: "結果です：\n```\nx\n```", preferredLanguages: ["en-US"])
        check(ja.language == "ja-JP", "Japanese reply")
        expect(ja.chunks.joined(separator: "\n"), "結果です：\nコードは省略します。", "Japanese cue")
        let zh = ReadAloudText.speech(from: "結果如下\n| a |\n|---|", preferredLanguages: ["zh-Hant-TW"])
        expect(zh.chunks.joined(separator: "\n"), "結果如下\n此處省略表格。", "Traditional Chinese cue")
        let th = ReadAloudText.speech(from: "ผลลัพธ์\n```\nx\n```", preferredLanguages: ["en-US"])
        check(th.language == "th-TH", "Thai reply")
        expect(th.chunks.joined(separator: "\n"), "ผลลัพธ์\nข้ามโค้ด", "Thai cue")
    }

    static func cutsLongReplies() {
        let sentence = "This sentence has some words in it. "
        let long = String(repeating: sentence, count: 400)
        let speech = ReadAloudText.speech(from: long, preferredLanguages: ["en-US"])
        check(speech.truncated, "a long reply is cut")
        let spoken = speech.chunks.joined(separator: "\n")
        check(spoken.hasSuffix("The rest of this reply is on screen."), "the listener is told")
        check(spoken.count <= ReadAloudText.maxCharacters + 60, "cut near the limit, got \(spoken.count)")
        check(spoken.contains("in it.\nThe rest"), "cut after a sentence")
        let short = ReadAloudText.speech(from: sentence, preferredLanguages: ["en-US"])
        check(!short.truncated, "a short reply is whole")
    }

    static func splitsIntoChunks() {
        let paragraph = String(repeating: "word ", count: 150) // 750 characters
        let chunks = ReadAloudText.chunks(of: [paragraph, paragraph, "short"].joined(separator: "\n"))
        check(chunks.count == 2, "two long paragraphs do not share a chunk, got \(chunks.count)")
        check(chunks.allSatisfy { $0.count <= ReadAloudText.chunkCharacters }, "no chunk passes the limit")
        let giant = String(repeating: "這是一個很長的句子，", count: 300) + "。"
        let pieces = ReadAloudText.chunks(of: giant)
        check(pieces.count >= 3, "one giant sentence is split, got \(pieces.count)")
        check(pieces.allSatisfy { $0.count <= ReadAloudText.chunkCharacters }, "split pieces stay within the limit")
        check(pieces.joined() == giant.trimmingCharacters(in: .whitespaces), "splitting keeps every character")
        check(ReadAloudText.chunks(of: "").isEmpty, "nothing to say")
    }
}
