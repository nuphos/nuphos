package ai.nuphos.android

import ai.nuphos.android.data.AppLanguage
import ai.nuphos.android.data.NubieOnboardingImport
import ai.nuphos.android.data.OnboardingLanguage
import ai.nuphos.android.model.OnboardingConnectors
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
        val manifest = NubieOnboardingImport.bundle(template, "Nubie", "en", emptyList())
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
        val manifest = NubieOnboardingImport.bundle(template, "Nubie", "en", emptyList())
        val root = Json.parseToJsonElement(manifest).jsonObject
        assertEquals(root.keys.sorted(), root.keys.toList())
        assertEquals("nuphos-bot-bundle", root["format"]!!.jsonPrimitive.content)
        val bot = bot(manifest)
        assertEquals("Nubie", bot["name"]!!.jsonPrimitive.content)
        assertEquals(
            "Welcome! This is your first computer from Nuphos, running in the cloud. It comes with free AI trial credit, so you can give me a small task and see what a Bot can do.\n\n" +
                "This computer is for a limited trial. When you’re ready to keep going, I can help you connect your own AI subscription or computer.\n\n" +
                "What would you like to try first?",
            bot["greeting"]!!.jsonPrimitive.content,
        )
        val instructions = bot["instructions"]!!.jsonPrimitive.content
        assertTrue(instructions.startsWith("The user selected English during onboarding. Reply in that language every turn."))
        assertTrue(instructions.contains("Connector interests: none selected."))
    }

    // Apply starts the Bot's first turn, which introduces it by the manifest's name (#7009).
    @Test fun theBotIsImportedUnderThePickedNameAndTheTemplateNamesNoOne() {
        val bot = bot(NubieOnboardingImport.bundle(template, "Ada", "en", emptyList()))
        assertEquals("Ada", bot["name"]!!.jsonPrimitive.content)
        assertFalse(bot["instructions"]!!.jsonPrimitive.content.contains("Nubie the First"))
    }

    private fun tools(vararg keys: String) = OnboardingConnectors.connectable(keys.toList())

    @Test fun picksShapeTheInvitation() {
        val linear = bot(NubieOnboardingImport.bundle(template, "Nubie", "en", tools("linear")))
        assertTrue(linear["greeting"]!!.jsonPrimitive.content.endsWith(
            "You picked Linear. Tap Connect Linear below to try using your trial credit to see what’s on your to-do list."))
        // One pick that is not Linear gets its own task too (#5757).
        val sentry = bot(NubieOnboardingImport.bundle(template, "Nubie", "en", tools("sentry")))
        assertTrue(sentry["greeting"]!!.jsonPrimitive.content.endsWith(
            "You picked Sentry. Tap Connect Sentry below to try using your trial credit to see which errors happened recently."))
        val two = bot(NubieOnboardingImport.bundle(template, "Nubie", "ja", tools("github", "linear")))
        assertTrue(two["greeting"]!!.jsonPrimitive.content.endsWith(
            "You picked Linear and GitHub. Tap any Connect button below and we can try a small task with your trial credit, like having me see what’s on your to-do list."))
        val instructions = two["instructions"]!!.jsonPrimitive.content
        assertTrue(instructions.startsWith("The user selected Japanese during onboarding."))
        assertTrue(instructions.contains("Android onboarding:"))
        assertTrue(instructions.contains("Connector interests: Linear (linear), GitHub (github)."))
        assertTrue(instructions.contains("Small read-only first tasks for what they picked: Linear: list up to three of their open issues; " +
            "GitHub: list up to three recent pull requests or issues that need their attention."))
        val hant = bot(NubieOnboardingImport.bundle(template, "Nubie", "zh-Hant", tools("linear", "github", "sentry")))
        assertTrue(hant["greeting"]!!.jsonPrimitive.content.endsWith(
            "你剛才選了 Linear、GitHub 和 Sentry。點下方任一個「連接」按鈕，就能用試用額度一起跑一個小任務，例如看看手上有哪些待辦。"))
        assertTrue(hant["instructions"]!!.jsonPrimitive.content.startsWith("使用者在 onboarding 選擇了繁體中文（台灣）。"))
    }

    @Test fun theAppLanguageMapsToTheOnboardingCodes() {
        assertEquals("zh-Hant", OnboardingLanguage.code(Locale.forLanguageTag("zh-TW")))
        assertEquals("zh-Hant", OnboardingLanguage.code(Locale.forLanguageTag("zh-Hant-HK")))
        assertEquals("zh-Hans", OnboardingLanguage.code(Locale.forLanguageTag("zh-CN")))
        assertEquals("id", OnboardingLanguage.code(Locale("in", "ID")))
        assertEquals("ja", OnboardingLanguage.code(Locale.JAPAN))
        assertEquals("fr", OnboardingLanguage.code(Locale.CANADA_FRENCH))
        assertEquals("en", OnboardingLanguage.code(Locale.GERMANY))
        assertEquals("Chinese, Traditional", OnboardingLanguage.englishName("zh-Hant"))
    }

    @Test fun everyListedLanguageIsAnOnboardingCodeAndItsTagMapsBack() {
        assertEquals(OnboardingLanguage.codes, AppLanguage.options.map { it.code })
        for (option in AppLanguage.options) assertEquals(option, AppLanguage.option(Locale.forLanguageTag(option.tag)))
    }
}
