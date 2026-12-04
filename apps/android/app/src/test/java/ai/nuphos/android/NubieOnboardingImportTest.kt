package ai.nuphos.android

import ai.nuphos.android.data.NubieOnboardingImport
import ai.nuphos.android.data.OnboardingLanguage
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.util.Locale
import java.util.zip.CRC32
import java.util.zip.ZipInputStream

/** The first Bot's bundle the claim page imports (#5679), as iOS `NubieOnboardingImport`. */
class NubieOnboardingImportTest {
    private val template = File("src/main/assets/NubieOnboarding.json").readText()

    private fun bot(manifest: String) = Json.parseToJsonElement(manifest).jsonObject["bots"]!!.jsonArray[0].jsonObject

    @Test fun theZipHoldsOneStoredManifestAnyUnzipperReads() {
        val manifest = NubieOnboardingImport.bundle(template, "en", emptyList())
        val zip = NubieOnboardingImport.zip(manifest)
        ZipInputStream(ByteArrayInputStream(zip)).use { input ->
            val entry = input.nextEntry!!
            assertEquals("manifest.json", entry.name)
            assertArrayEquals(manifest.toByteArray(), input.readBytes())
            assertEquals(null, input.nextEntry)
        }
        val crc = CRC32().apply { update(manifest.toByteArray()) }.value
        assertEquals(crc, NubieOnboardingImport.crc32(manifest.toByteArray()))
        // Local header, then the name and data, then the central directory and its end record.
        assertEquals(30 + 13 + manifest.toByteArray().size + 46 + 13 + 22, zip.size)
    }

    @Test fun theManifestKeepsTheTemplateWithKeysSortedAndAddsTheGreeting() {
        val manifest = NubieOnboardingImport.bundle(template, "en", emptyList())
        val root = Json.parseToJsonElement(manifest).jsonObject
        assertEquals(root.keys.sorted(), root.keys.toList())
        assertEquals("nuphos-bot-bundle", root["format"]!!.jsonPrimitive.content)
        val bot = bot(manifest)
        assertEquals("Nubie the First", bot["name"]!!.jsonPrimitive.content)
        assertEquals(
            "Welcome! This is your first Box, a cloud computer from Nuphos. It comes with free AI trial credit, so you can give me a small task and see what a Bot can do.\n\n" +
                "This Box is for a limited trial. When you’re ready to keep going, I can help you connect your own AI subscription or computer.\n\n" +
                "What would you like to try first?",
            bot["greeting"]!!.jsonPrimitive.content,
        )
        val instructions = bot["instructions"]!!.jsonPrimitive.content
        assertTrue(instructions.startsWith("The user selected English during onboarding. Reply in that language every turn."))
        assertTrue(instructions.contains("Connector interests: none selected."))
    }

    @Test fun picksShapeTheInvitation() {
        val linear = bot(NubieOnboardingImport.bundle(template, "en", listOf("linear" to "Linear")))
        assertTrue(linear["greeting"]!!.jsonPrimitive.content.endsWith(
            "You picked Linear. Tap Connect Linear below to try using your trial credit to see what’s on your to-do list."))
        val two = bot(NubieOnboardingImport.bundle(template, "ja", listOf("linear" to "Linear", "github" to "GitHub")))
        assertTrue(two["greeting"]!!.jsonPrimitive.content.endsWith(
            "You picked Linear, GitHub. Pick a tool below to connect it and try a small task with your trial credit."))
        assertTrue(two["instructions"]!!.jsonPrimitive.content.startsWith("The user selected Japanese during onboarding."))
        assertTrue(two["instructions"]!!.jsonPrimitive.content.contains("Connector interests: Linear (linear), GitHub (github)."))
        val hant = bot(NubieOnboardingImport.bundle(template, "zh-Hant", listOf("linear" to "Linear", "github" to "GitHub")))
        assertTrue(hant["greeting"]!!.jsonPrimitive.content.endsWith("你剛才選了Linear、GitHub。選下方想連接的工具，就能用試用額度跑一個小任務。"))
        assertTrue(hant["instructions"]!!.jsonPrimitive.content.startsWith("使用者在 onboarding 選擇了繁體中文（台灣）。"))
    }

    @Test fun onlyConnectorsAPhoneCanSignInToAreKept() {
        val kept = NubieOnboardingImport.connectable(listOf("gmail" to "Gmail", "linear" to "Linear", "github" to "GitHub", "slack" to "Slack", "sentry" to "Sentry"))
        assertTrue(kept.contains("linear" to "Linear"))
        assertTrue(kept.contains("github" to "GitHub"))
        assertTrue(kept.none { it.first == "gmail" || it.first == "slack" })
    }

    @Test fun theAppLanguageMapsToTheOnboardingCodes() {
        assertEquals("zh-Hant", OnboardingLanguage.code(Locale.forLanguageTag("zh-TW")))
        assertEquals("zh-Hant", OnboardingLanguage.code(Locale.forLanguageTag("zh-Hant-HK")))
        assertEquals("zh-Hans", OnboardingLanguage.code(Locale.forLanguageTag("zh-CN")))
        assertEquals("id", OnboardingLanguage.code(Locale("in", "ID")))
        assertEquals("ja", OnboardingLanguage.code(Locale.JAPAN))
        assertEquals("en", OnboardingLanguage.code(Locale.GERMANY))
        assertEquals("Chinese, Traditional", OnboardingLanguage.englishName("zh-Hant"))
    }
}
