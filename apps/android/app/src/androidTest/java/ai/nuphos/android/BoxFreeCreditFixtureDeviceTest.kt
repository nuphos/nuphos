package ai.nuphos.android

import android.graphics.Bitmap
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.*
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.agent.RuntimeInventory
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * #5637: a Box's OpenCode that moved to a model of its own no longer spends the free credit,
 * so its used-up `free_credit` window must not read as "Limit reached". Synthetic data only.
 */
@RunWith(AndroidJUnit4::class)
class BoxFreeCreditFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val team = "507f1f77bcf86cd799439011"
    private val box = AgentRuntime("local_u_box_opencode", "opencode", "OpenCode", "active", "local",
        local = RuntimeHost("box", "Synthetic Box", true))

    /** The backend's quota and model-config answers for that Box, served without a network. */
    private fun api(model: String) = AgentRuntimeApi("synthetic", team, OkHttpClient.Builder().addInterceptor {
        val body = when (it.request().url.encodedPath) {
            "/teams/$team/agent-runtimes/quota" -> """{"quotas":[{"runtimeId":"${box.id}","provider":"opencode","fetchedAt":"2026-12-02T00:00:00Z",
                "available":true,"windows":[{"id":"free_credit","label":"Free credit","usedPercent":100,"resetsAt":null,"remainingUsd":0,"limitUsd":1}]}]}"""
            "/teams/$team/agent-runtimes/${box.id}/model-config" ->
                """{"status":"dormant","options":[{"id":"model","name":"Model","kind":"model","type":"select","currentValue":"$model","options":[]}]}"""
            else -> error("unexpected ${it.request().url}")
        }
        Response.Builder().request(it.request()).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
            .body(body.toResponseBody(Http.jsonMedia)).build()
    }.build())

    @Test fun aBoxOnItsOwnModelDoesNotShowItsUsedUpFreeCredit() {
        show("anthropic/claude-sonnet-5", "box-own-model-runtimes.png")
        compose.onNodeWithText("Limit reached", substring = true).assertDoesNotExist()
    }

    @Test fun aBoxOnTheGiftModelStillShowsItsUsedUpFreeCredit() {
        show("openrouter/deepseek/deepseek-v4.1-flash", "box-gift-model-runtimes.png")
        compose.onNodeWithText("Limit reached", substring = true).assertExists()
    }

    private fun show(model: String, name: String) {
        lateinit var store: RuntimesStore
        val api = api(model)
        compose.setContent {
            val scope = rememberCoroutineScope()
            store = remember { RuntimesStore(scope, { true }, { listOf(box) }, api::quotas,
                { listOf(RuntimeDevice("box", "Synthetic Box", true, RuntimeDevice.Box("running"), "offline", null, null, null, "owner")) }, {}) }
            LaunchedEffect(store) { store.refresh() }
            RuntimeFixtureTheme { Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                RuntimeInventory(store, {}, {}, deleteBox = {})
            } }
        }
        compose.waitUntil(5_000) { store.loaded }
        compose.onAllNodesWithText("OpenCode").onFirst().assertExists()
        shot(name)
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        Thread.sleep(500) // Platform window/compositor settling, not product loading.
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val shot = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        listOfNotNull(context.getExternalFilesDir(null), InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let(::File))
            .forEach { dir -> File(dir, name).outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) } }
    }
}
