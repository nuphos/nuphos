package ai.nuphos.android

import android.graphics.Bitmap
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.*
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.agent.RuntimeChoiceList
import ai.nuphos.android.ui.agent.RuntimeInventory
import kotlinx.coroutines.runBlocking
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** #8830: an agent that is not available on a connected computer says so, never "offline". Synthetic data only. */
@RunWith(AndroidJUnit4::class)
class UnavailableAgentFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val reason = "Codex is not installed on this computer."

    /** The catalog as the backend answers it, served without a network. */
    private val runtimes = runBlocking {
        AgentRuntimeApi("synthetic", "507f1f77bcf86cd799439011", OkHttpClient.Builder().addInterceptor {
            val body = """{"runtimes":[{"id":"local_u_studio_codex","provider":"codex","label":"Codex","status":"active","kind":"local",
                "local":{"deviceId":"studio","deviceLabel":"Studio Mac","online":false,"probeError":"$reason"}}]}"""
            Response.Builder().request(it.request()).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build()).catalog()
    }

    @Test fun theInventorySaysUnavailableAndWhy() {
        lateinit var store: RuntimesStore
        compose.setContent {
            val scope = rememberCoroutineScope()
            store = remember { RuntimesStore(scope, { true }, { runtimes }, { emptyMap() },
                { listOf(RuntimeDevice("studio", "Studio Mac", true, null, "offline", null, null, null, "owner")) }, {}) }
            LaunchedEffect(store) { store.refresh() }
            RuntimeFixtureTheme { Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                RuntimeInventory(store, {}, {}, deleteBox = {})
            } }
        }
        compose.waitUntil(5_000) { store.loaded }
        shot("unavailable-runtimes")
        compose.onNodeWithText("Unavailable · $reason", substring = true, useUnmergedTree = true).assertIsDisplayed()
    }

    @Test fun theRuntimeMenuSaysUnavailableAndWhy() {
        compose.setContent {
            RuntimeFixtureTheme { Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                Box(Modifier.padding(16.dp)) { RuntimeChoiceList(runtimes, runtimes.single().id, emptyMap(), enabled = true) {} }
            } }
        }
        shot("unavailable-menu")
        compose.onNodeWithText("Unavailable · $reason", useUnmergedTree = true).assertIsDisplayed()
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        Thread.sleep(500) // Platform window/compositor settling, not product loading.
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val shot = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        listOfNotNull(context.getExternalFilesDir(null), InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let(::File))
            .forEach { dir -> File(dir, "$name.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) } }
    }
}
