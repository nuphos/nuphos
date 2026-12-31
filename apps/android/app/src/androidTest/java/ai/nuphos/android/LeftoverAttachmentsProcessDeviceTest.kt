package ai.nuphos.android

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.net.Uri
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.AccountApi
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.LaunchChats
import ai.nuphos.android.session.MobileOnboardingSwitch
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The attachment copies of a process that was killed are gone once the app starts again, and its kept chat still
 * opens. Two phases, each its own process on a disposable emulator: `-e leftoverAttachmentsPhase leave` ends by
 * killing the app, so it reports a crash, then `next` is the launch after it. The app's requests are synthetic;
 * the attachment itself is a public image of this repository.
 */
@RunWith(AndroidJUnit4::class)
class LeftoverAttachmentsProcessDeviceTest {
    @get:Rule val compose = createEmptyComposeRule()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val app = inst.targetContext.applicationContext as NuphosApplication
    private val phase = InstrumentationRegistry.getArguments().getString("leftoverAttachmentsPhase")
    private val token = "synthetic-leftover-attachments"
    private val team = "507f1f77bcf86cd799439011"
    private val group = "0123456789abcdef01234567"
    private val image = "https://raw.githubusercontent.com/nuphos/nuphos/main/apps/ios/nuphos-ios/Assets.xcassets/AppIcon-E3.appiconset/icon-1024.png"
    private val never = CountDownLatch(1)

    @Before fun before() {
        assumeTrue("Runs only one phase at a time", phase != null)
        assertNull("Refuse to replace an installed account", app.tokenStore.read())
        inst.uiAutomation.grantRuntimePermission(app.packageName, android.Manifest.permission.POST_NOTIFICATIONS)
        MobileOnboardingSwitch.enabledForTests = false
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val path = chain.request().url.encodedPath
            val body = when {
                path == "/auth/ai-consent" -> """{"version":"${AccountApi.AI_CONSENT_VERSION}","accepted":true}"""
                path == "/auth/me" -> Http.json.encodeToString(NuphosUser.serializer(), NuphosUser.preview)
                path == "/teams" -> """{"teams":[{"id":"$team","name":"Fixture"}]}"""
                path == "/agent/conversations" -> """{"conversations":[],"hasMore":false}"""
                path == "/agent/conversations/fixture-chat" -> {
                    // The next launch only learns what the link names, never the messages, so only the kept chat can show them.
                    if (phase == "next" && chain.request().url.queryParameter("tail") != "1") {
                        never.await(2, TimeUnit.MINUTES); throw IOException("No answer")
                    }
                    if (phase == "next") """{"title":"Fixture chat","isOwner":true,"messages":[]}""" else """{"title":"Fixture chat","isOwner":true,"messages":[{"id":"m1","role":"user","parts":[
                        {"type":"text","text":"Here is the sketch"},
                        {"type":"transfer-upload","groupId":"$group","status":"ready","files":[{"fileName":"sketch.png"}]}]},
                        {"id":"m2","role":"assistant","parts":[{"type":"text","text":"Looks good to me"}]}]}"""
                }
                path == "/teams/$team/file-transfers/$group/download" -> """{"groupId":"$group","expiresAt":"2099-01-01T00:00:00Z",
                    "files":[{"id":"sketch","fileName":"sketch.png","status":"ready","contentType":"image/png","downloadUrl":"$image"}]}"""
                else -> "{}"
            }
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build()
        for (name in listOf("client", "chatClient")) Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client)
        inst.runOnMainSync {
            app.authSession.adoptSynthetic(token, NuphosUser.preview)
            AiAccess.activate(token)
            AiAccess.grant(token)
        }
    }

    @Test fun aKilledProcessLeavesNoCopiesForTheNext() {
        if (phase == "leave") leave() else next()
    }

    private fun leave() {
        val picked = Uri.parse("content://ai.nuphos.content-input-fixture/fixture.txt")
        inst.addMonitor(IntentFilter(Intent.ACTION_GET_CONTENT).apply { addCategory(Intent.CATEGORY_OPENABLE); addDataType("*/*") },
            Instrumentation.ActivityResult(Activity.RESULT_OK, Intent().setData(picked)), true)
        open()
        await("The attachment was not downloaded") { downloads().any { dir -> dir.listFiles().orEmpty().any { it.length() > 0 } } }
        compose.onNodeWithContentDescription("Ask Nuphos anything").performClick()
        await("The composer did not open") { compose.onAllNodesWithContentDescription("Files").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("Files").performClick()
        await("The file was not picked") { compose.onAllNodesWithContentDescription("Remove").fetchSemanticsNodes().isNotEmpty() }
        await("The chat was not kept") { LaunchChats.cache(app).detail(token, "fixture-chat") != null }
        screenshot()
        assertEquals(1, picks().size)
        // As the system ends an app in the background: no screen closes, so none deletes its copies.
        android.os.Process.killProcess(android.os.Process.myPid())
    }

    private fun next() {
        assertEquals("Copies of the killed process", emptyList<String>(), (downloads() + picks()).map { it.name })
        open()
        screenshot()
    }

    private fun downloads() = app.cacheDir.listFiles { file -> file.name.startsWith("transfer-") }.orEmpty().toList()
    private fun picks() = File(app.filesDir, "chat-attachments").listFiles().orEmpty().toList()

    private fun open() {
        inst.startActivitySync(Intent(Intent.ACTION_VIEW, Uri.parse("https://nuphos.ai/teams/$team/agent/fixture-chat"), app, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        await("The chat did not open") { compose.onAllNodesWithText("Looks good to me").fetchSemanticsNodes().isNotEmpty() }
    }

    private fun await(message: String, done: () -> Boolean) = try {
        compose.waitUntil(30_000) { runCatching(done).getOrDefault(false) }
    } catch (e: androidx.compose.ui.test.ComposeTimeoutException) {
        screenshot()
        throw AssertionError(message, e)
    }

    private fun screenshot() {
        Thread.sleep(1_000)
        File(app.filesDir, "leftover-attachments-$phase.png").outputStream().use {
            inst.uiAutomation.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, it)
        }
    }
}
