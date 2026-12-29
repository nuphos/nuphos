package ai.nuphos.android

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.ConversationLink
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.chats.ConversationLinkLead
import ai.nuphos.android.ui.components.MarkdownText
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.After
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test

/**
 * #6530: a web address in inline code opens on a tap, in the link colour. The renderer already links a
 * web address wherever it sits, code included; this keeps it so. Synthetic Markdown and a fictional address.
 */
class MessageLinkFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val url = "https://example.com/docs/setup"
    private val opened = mutableListOf<String>()
    private lateinit var store: AgentStore

    @After fun cleanup() { if (::store.isInitialized) store.disposeForConsent() }

    private fun show(vararg texts: Pair<String, String>) {
        compose.setContent {
            NuphosTheme(darkTheme = false) {
                Column(Modifier.testTag("links").width(360.dp).background(MaterialTheme.colorScheme.background).padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    texts.forEach { (kind, text) ->
                        when (kind) {
                            "bubble" -> MarkdownText(text, compact = true, onLink = { opened += it })
                            // A body with its own colour, as a question card sets one.
                            "tinted" -> MarkdownText(text, onLink = { opened += it }, bodyStyle = IosText.subheadline.copy(color = MaterialTheme.colorScheme.onSurfaceVariant))
                            else -> MarkdownText(text, onLink = { opened += it })
                        }
                    }
                }
            }
        }
    }

    private fun await(ending: String) =
        compose.waitUntil(5_000) { compose.onAllNodesWithText(ending, substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }

    /** Taps the first character of [literal] in the text that ends with [ending]. */
    private fun tap(ending: String, literal: String) {
        await(ending)
        val node = compose.onAllNodesWithText(ending, substring = true, useUnmergedTree = true).onFirst()
        val layouts = mutableListOf<TextLayoutResult>()
        node.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layouts)) }
        val text = layouts.single().layoutInput.text.text
        val glyph = layouts.single().getBoundingBox(text.indexOf(literal).also { assertTrue("$literal not in $text", it >= 0) })
        node.performTouchInput { click(Offset(glyph.center.x, glyph.center.y)) }
        compose.waitForIdle()
    }

    /** The colour the link over [literal] is drawn in, in the text that ends with [ending]. */
    private fun linkColor(ending: String, literal: String): Color {
        await(ending)
        val layouts = mutableListOf<TextLayoutResult>()
        compose.onAllNodesWithText(ending, substring = true, useUnmergedTree = true).onFirst()
            .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layouts)) }
        val text = layouts.single().layoutInput.text
        val at = text.text.indexOf(literal).also { assertTrue("$literal not in ${text.text}", it >= 0) }
        val link = text.getLinkAnnotations(at, at + 1).single().item as LinkAnnotation.Url
        return link.styles?.style?.color ?: Color.Unspecified
    }

    private fun snapshot(name: String) {
        if (InstrumentationRegistry.getArguments().getString("captureSynthetic") != "true") return
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        java.io.File(context.getExternalFilesDir(null), "$name.png").outputStream().use {
            compose.onNodeWithTag("links").captureToImage().asAndroidBitmap().compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
    }

    @Test fun aWebAddressInInlineCodeOpensInEveryBody() {
        show("chat" to "`$url` has the commands.", "bubble" to "`$url` lists every step.", "tinted" to "`$url` explains the first run.")
        val endings = listOf("has the commands.", "lists every step.", "explains the first run.")
        endings.forEach(::await)
        snapshot("code-link")
        for (ending in endings) {
            opened.clear()
            tap(ending, url)
            assertEquals("Tapping the code in \"$ending\"", listOf(url), opened)
        }
    }

    @Test fun plainCodeAndALinkLabelledWithCodeAreUnchanged() {
        show("chat" to "Run `npm install` first.", "bubble" to "Read [`the guide`](https://example.com/docs/guide) next.")
        tap("first.", "npm install")
        assertEquals(emptyList<String>(), opened)
        tap("next.", "the guide")
        assertEquals(listOf("https://example.com/docs/guide"), opened)
        snapshot("code-unchanged")
    }

    /** #7586, #8634: links and @mentions read in the link colour; in your own bubble links take the words' colour, as on iOS. */
    @Test fun linksReadInTheLinkColourExceptInYourOwnBubble() {
        val bot = ConversationLink("507f1f77bcf86cd799439011", "synthetic-release-bot").url
        val notes = ConversationLink("507f1f77bcf86cd799439011", "synthetic-notes").url
        var dark by mutableStateOf(false)
        var link = Color.Unspecified
        var words = Color.Unspecified
        // The channel message's conversation mark reads the store, as in the other fixtures; no credentials.
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as NuphosApplication
        assertNull("Fixture must not have credentials", app.tokenStore.read())
        store = AgentStore("synthetic-no-credentials", InstrumentationRegistry.getInstrumentation().targetContext)
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                link = NuphosTheme.colors.textLink
                words = MaterialTheme.colorScheme.onSurface
                CompositionLocalProvider(LocalAgentStore provides store) { Column(Modifier.testTag("links").width(360.dp).background(MaterialTheme.colorScheme.background).padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    MarkdownText("Ask [@Release Bot]($bot) to cut it.", onLink = { opened += it })
                    MarkdownText("Then [@Release Bot]($bot) posts it.", compact = true, onLink = { opened += it })
                    // A channel message, as ChannelScreen shows one: a mark before each conversation link.
                    MarkdownText("Ping [@Release Bot]($bot), see [the notes]($notes) and [guide](https://example.com/docs/guide) or $url today.",
                        compact = true, onLink = { opened += it }, linkLead = ConversationLinkLead)
                    MarkdownText("Mine asks [@Release Bot]($bot) to read [the guide](https://example.com/docs/guide) soon.",
                        compact = true, onLink = { opened += it }, ownBubble = true)
                } }
            }
        }
        for (theme in listOf("light", "dark")) {
            compose.runOnIdle { dark = theme == "dark" }
            compose.waitForIdle()
            assertEquals(if (theme == "dark") Color(0xFF7C9CCB) else Color(0xFF2F4F7F), link)
            assertEquals("Mention in a reply, $theme", link, linkColor("to cut it.", "@Release Bot"))
            assertEquals("Mention in a bubble, $theme", link, linkColor("posts it.", "@Release Bot"))
            assertEquals("Mention in a channel, $theme", link, linkColor("today.", "@Release Bot"))
            assertEquals("Plain link, $theme", link, linkColor("today.", "guide"))
            assertEquals("Bare address, $theme", link, linkColor("today.", url))
            assertEquals("Conversation link, $theme", link, linkColor("today.", "the notes"))
            assertEquals("Link in your own bubble, $theme", words, linkColor("soon.", "the guide"))
            assertEquals("Mention in your own bubble, $theme", link, linkColor("soon.", "@Release Bot"))
            snapshot("mention-link-$theme")
            opened.clear()
            tap("posts it.", "@Release Bot")
            assertEquals("The mention still opens its conversation", listOf(bot), opened)
        }
    }
}
