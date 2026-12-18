package ai.nuphos.android.readaloud

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Read aloud's text and language rules (#6007), the same cases as iOS `ReadAloudTextTests.swift`. */
class ReadAloudTextTest {
    private val en = listOf("en-US")

    @Test fun dropsMarkdownMarks() {
        val text = """
            # Deploy plan

            **Step one** is to *check* the ~~old~~ `kubectl` context.
            - first item
            1. numbered item
            > quoted line
            - [x] done task

            ---
            keep snake_case_names and 2 * 3 = 6
        """.trimIndent()
        assertEquals("""
            Deploy plan
            Step one is to check the old kubectl context.
            first item
            numbered item
            quoted line
            done task
            keep snake_case_names and 2 * 3 = 6
        """.trimIndent(), ReadAloudText.speakable(text))
        assertEquals("a soft break joins one paragraph", "line one line two", ReadAloudText.speakable("line one\nline two"))
        // Han letters are word characters, as on iOS, so underscores between them stay.
        assertEquals("這是_重點_", ReadAloudText.speakable("這是_重點_"))
    }

    @Test fun readsLinksAsTheirText() {
        assertEquals("See the docs now.", ReadAloudText.speakable("See [the docs](https://example.com/a) now."))
        assertEquals("Open or .", ReadAloudText.speakable("Open https://example.com/x?y=1 or <https://example.com>."))
        assertEquals("Done", ReadAloudText.speakable("![chart](https://example.com/c.png) Done"))
        assertEquals("Hi there", ReadAloudText.speakable("Hi <b>there</b>"))
    }

    @Test fun replacesCodeAndTables() {
        val text = """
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
        """.trimIndent()
        val m = ReadAloudText.Marker
        assertEquals("each code block and table becomes one cue; repeated code cues merge",
            "Run this:\n${m.CODE}\n${m.TABLE}\nAfter.", ReadAloudText.speakable(text))
        val speech = ReadAloudText.speech(text, en)
        assertEquals("Run this:\nCode omitted.\nTable omitted.\nAfter.", speech.chunks.joinToString("\n"))
        val open = ReadAloudText.speech("Start\n```\nno closing fence", en)
        assertEquals("an unclosed fence hides the rest", "Start\nCode omitted.", open.chunks.joinToString("\n"))
    }

    @Test fun removesEmoji() {
        assertEquals("Done     ", ReadAloudText.removingEmoji("Done ✅ 🎉 👍🏽 👨‍👩‍👧 ❤️"))
        assertEquals("Room #3, 42 items", ReadAloudText.removingEmoji("Room #3, 42 items"))
        assertEquals("Flag  gone", ReadAloudText.removingEmoji("Flag 🇹🇼 gone"))
        assertEquals("完成了 ！", ReadAloudText.speakable("完成了 🎉！"))
    }

    @Test fun detectsLanguage() {
        val none = emptyList<String>()
        assertEquals("en-US", ReadAloudText.language("The deploy finished.", none))
        assertEquals("Chinese defaults to Traditional", "zh-TW", ReadAloudText.language("部署已經完成。", none))
        assertEquals("kana means Japanese", "ja-JP", ReadAloudText.language("デプロイが完了しました。", none))
        assertEquals("kana wins over Han and Latin", "ja-JP", ReadAloudText.language("東京で kubectl を実行", none))
        assertEquals("Han counted against Latin words, not letters", "zh-TW", ReadAloudText.language("使用 kubectl get pods 檢查狀態", none))
        assertEquals("mostly English stays English", "en-US", ReadAloudText.language("Run kubectl get pods in the prod cluster 一下", none))
        assertEquals("Hangul means Korean", "ko-KR", ReadAloudText.language("배포가 완료되었습니다.", none))
        assertEquals("empty falls back to English", "en-US", ReadAloudText.language("", none))
    }

    @Test fun picksChineseScriptAndEnglishRegion() {
        assertEquals("zh-CN", ReadAloudText.language("部署完成", listOf("en-US", "zh-Hans-CN")))
        assertEquals("zh-CN", ReadAloudText.language("部署完成", listOf("zh-CN")))
        assertEquals("zh-TW", ReadAloudText.language("部署完成", listOf("zh-Hant-TW")))
        assertEquals("Hong Kong reads Mandarin Traditional", "zh-TW", ReadAloudText.language("部署完成", listOf("zh-Hant-HK")))
        assertEquals("en-GB", ReadAloudText.language("Done", listOf("ja-JP", "en-GB")))
        assertEquals("en-US", ReadAloudText.language("Done", listOf("en")))
    }

    @Test fun speaksCuesInTheReplyLanguage() {
        val ja = ReadAloudText.speech("結果です：\n```\nx\n```", en)
        assertEquals("ja-JP", ja.language)
        assertEquals("結果です：\nコードは省略します。", ja.chunks.joinToString("\n"))
        val zh = ReadAloudText.speech("結果如下\n| a |\n|---|", listOf("zh-Hant-TW"))
        assertEquals("結果如下\n此處省略表格。", zh.chunks.joinToString("\n"))
    }

    @Test fun cutsLongReplies() {
        val sentence = "This sentence has some words in it. "
        val speech = ReadAloudText.speech(sentence.repeat(400), en)
        assertTrue("a long reply is cut", speech.truncated)
        val spoken = speech.chunks.joinToString("\n")
        assertTrue("the listener is told", spoken.endsWith("The rest of this reply is on screen."))
        assertTrue("cut near the limit, got ${spoken.length}", spoken.length <= ReadAloudText.MAX_CHARACTERS + 60)
        assertTrue("cut after a sentence", spoken.contains("in it.\nThe rest"))
        assertFalse("a short reply is whole", ReadAloudText.speech(sentence, en).truncated)
    }

    @Test fun splitsIntoChunks() {
        val paragraph = "word ".repeat(150) // 750 characters
        val chunks = ReadAloudText.chunks(listOf(paragraph, paragraph, "short").joinToString("\n"))
        assertEquals("two long paragraphs do not share a chunk", 2, chunks.size)
        assertTrue("no chunk passes the limit", chunks.all { it.length <= ReadAloudText.CHUNK_CHARACTERS })
        val giant = "這是一個很長的句子，".repeat(300) + "。"
        val pieces = ReadAloudText.chunks(giant)
        assertTrue("one giant sentence is split, got ${pieces.size}", pieces.size >= 3)
        assertTrue("split pieces stay within the limit", pieces.all { it.length <= ReadAloudText.CHUNK_CHARACTERS })
        assertEquals("splitting keeps every character", giant.trim(), pieces.joinToString(""))
        assertTrue("nothing to say", ReadAloudText.chunks("").isEmpty())
        val emoji = "😀".repeat(700)
        assertTrue("a cut never splits a surrogate pair", ReadAloudText.chunks(emoji).all { !Character.isHighSurrogate(it.last()) })
    }
}
