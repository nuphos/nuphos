package ai.nuphos.android

import android.graphics.Bitmap
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.ui.chat.SecretCard
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * The secure input card for a website form's details: it names the site, lists each detail by its
 * label, masks what is typed until the person reveals it, and sends only once every field is filled.
 * A single secret says where its value went, or that it did not get there.
 * Synthetic requests only, with no account; what a card sends is answered here, not by a server.
 */
@RunWith(AndroidJUnit4::class)
class SecretFormFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()

    /** The text an input shows, after its visual transformation: bullets while masked. */
    private fun draws(text: String) = SemanticsMatcher("draws $text") {
        it.config.getOrNull(SemanticsProperties.EditableText)?.text == text
    }

    private fun ask(input: String) = ChatPart.Tool(
        toolCallId = "ask",
        toolName = "request_user_decision",
        isDynamic = false,
        state = ChatPart.Tool.State.OutputAvailable,
        input = JsonValue.parse(input),
    )

    private val form = ask(
        """{"category":"credential","question":"Looking up your appointment needs these details.","secretName":"CLINIC_LOOKUP",
            "fields":[{"name":"NATIONAL_ID","label":"National ID number"},{"name":"BIRTH_DATE","label":"Date of birth (YYYY-MM-DD)"}],
            "site":"www.clinic.example"}""",
    )
    private val single = ask("""{"category":"credential","question":"Calling the API needs your key.","secretName":"OPENAI_API_KEY"}""")
    private val sealed = ask("""{"category":"credential","question":"Connecting the MCP server needs its API key.","secretName":"MCP_API_KEY","forConnector":true}""")

    private val client = Http.client
    private val chatClient = Http.chatClient

    private var session: ChatSession? = null

    /** A sent card's reply starts a turn; it ends before the app's own clients are back. */
    @After fun endSessionAndRestoreClients() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync { session?.disposeForConsent() }
        Http.client = client
        Http.chatClient = chatClient
    }

    private fun show(part: ChatPart.Tool, reply: String? = null) {
        val session = runBlocking {
            ChatSession("fixture", "team", readBypass = { _, _ -> false }, aiAllowed = { true },
                readDetail = { _, _, _ -> AgentConversationDetail(isOwner = true, messages = listOf(ChatMessage(id = "m", parts = listOf(part)))) })
                .apply { load() }
        }
        this.session = session
        compose.setContent {
            NuphosTheme { Surface(Modifier.fillMaxSize()) {
                Column(Modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = 24.dp)) { SecretCard(part, reply, session) }
            } }
        }
    }

    @Test fun aFormsDetailsAreAskedTogetherAndMaskedUntilRevealed() {
        show(form)
        compose.onNodeWithText("Details needed for www.clinic.example").assertExists()
        compose.onNodeWithText("Send securely").assertIsNotEnabled()
        capture("form-empty")
        compose.onNodeWithTag("secret-value:ask:NATIONAL_ID").performTextInput("A123456789")
        // One field is not the form: nothing is sent until every detail is there.
        compose.onNodeWithText("Send securely").assertIsNotEnabled()
        compose.onNodeWithTag("secret-value:ask:BIRTH_DATE").performTextInput("1990-04-12")
        compose.onNodeWithText("Send securely").assertIsEnabled()
        // Masked: what each input draws is not what was typed.
        compose.onNodeWithTag("secret-value:ask:NATIONAL_ID").assert(!draws("A123456789"))
        compose.onNodeWithTag("secret-value:ask:BIRTH_DATE").assert(!draws("1990-04-12"))
        capture("form-masked")
        compose.onNodeWithTag("secret-reveal:ask").performClick()
        compose.onNodeWithTag("secret-value:ask:NATIONAL_ID").assert(draws("A123456789"))
        compose.onNodeWithTag("secret-value:ask:BIRTH_DATE").assert(draws("1990-04-12"))
        compose.onNodeWithText("Hide values").assertExists()
        capture("form-revealed")
    }

    @Test fun aSingleSecretKeepsItsOneMaskedInput() {
        show(single)
        compose.onNodeWithText("OPENAI_API_KEY").assertExists()
        compose.onNodeWithTag("secret-value:ask").assertExists()
        compose.onNodeWithTag("secret-reveal:ask").assertDoesNotExist()
        compose.onNodeWithText("The value is written to a file on the task's runtime and never appears in this task.").assertExists()
        capture("single")
    }

    // A connector's value is sealed by the backend, so its card never says it is written to a file.
    @Test fun aValueSealedForAConnectorSaysItNeverReachesTheRuntime() {
        show(sealed)
        compose.onNodeWithText("MCP_API_KEY").assertExists()
        compose.onNodeWithText("The value is sealed for the connector and never reaches the runtime or this conversation.").assertExists()
        compose.onNodeWithText("The value is written to a file on the task's runtime and never appears in this task.").assertDoesNotExist()
        capture("sealed")
    }

    @Test fun aValueSealedForAConnectorSaysWhetherItWasSealed() = sendTwice(sealed, "nuphos-sealed:fixture",
        failed = "Could not seal it for the connector: Try again later.", sent = "MCP_API_KEY sealed for the connector.", shot = "sealed")

    @Test fun anOrdinarySecretStillSaysItIsSavedOnTheRuntime() = sendTwice(single, "/tmp/fixture/VALUE",
        failed = "Could not save it on the agent's runtime: Try again later.", sent = "OPENAI_API_KEY saved on the task's runtime.", shot = "single")

    // Opened again, or sent from another device: only the reply says the value is in.
    @Test fun aSealedValuesReplySaysItWasSealed() {
        show(sealed, reply = ChatPart.Tool.SecretRequest.savedReply("MCP_API_KEY") + "nuphos-sealed:fixture")
        compose.onNodeWithText("MCP_API_KEY sealed for the connector.").assertExists()
    }

    @Test fun anOrdinarySecretsReplyStillSaysItIsSavedOnTheRuntime() {
        show(single, reply = ChatPart.Tool.SecretRequest.savedReply("OPENAI_API_KEY") + "/tmp/fixture/VALUE")
        compose.onNodeWithText("OPENAI_API_KEY saved on the task's runtime.").assertExists()
    }

    /** The first send is refused and the second taken, as a backend would answer them. */
    private fun sendTwice(part: ChatPart.Tool, path: String, failed: String, sent: String, shot: String) {
        var refuse = true
        val answers = OkHttpClient.Builder().addInterceptor { chain ->
            val save = chain.request().url.encodedPath.endsWith("/secrets")
            val (code, body) = when {
                save && refuse -> 503 to """{"error":{"message":"Try again later."}}"""
                save -> 200 to """{"ok":true,"path":"$path"}"""
                else -> 200 to "{}"
            }
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(code).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build()
        Http.client = answers
        Http.chatClient = answers
        show(part)
        compose.onNodeWithTag("secret-value:ask").performTextInput("fictional-value")
        compose.onNodeWithText("Send securely").performClick()
        shows(failed)
        capture("$shot-failed")
        refuse = false
        compose.onNodeWithText("Send securely").performClick()
        shows(sent)
        compose.onNodeWithText(failed).assertDoesNotExist()
        capture("$shot-sent")
    }

    /** Waits for the card's answer first, so a wrong text fails as an assertion and not as a timeout. */
    private fun shows(text: String) {
        runCatching { compose.waitUntil(5_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() } }
        compose.onNodeWithText(text).assertExists()
    }

    /** Saved under the app's files, `review-1914/`, for the PR's screenshots. */
    private fun capture(name: String) {
        compose.waitForIdle()
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val directory = File(context.getExternalFilesDir(null), "review-1914").apply { mkdirs() }
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        File(directory, "$name.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }
}
