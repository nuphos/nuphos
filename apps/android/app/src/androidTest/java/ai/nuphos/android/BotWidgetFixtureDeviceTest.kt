package ai.nuphos.android

import android.app.Activity
import android.appwidget.AppWidgetHost
import android.appwidget.AppWidgetHostView
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.res.Configuration
import android.os.Bundle
import android.util.SizeF
import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.ChatFace
import ai.nuphos.android.widget.BotWidgetEntry
import ai.nuphos.android.widget.BotWidgetFiles
import ai.nuphos.android.widget.BotWidgetPicks
import ai.nuphos.android.widget.BotWidgetReceiver
import ai.nuphos.android.widget.BotWidgetSnapshot
import ai.nuphos.android.widget.BotWidgetSnapshot.State
import ai.nuphos.android.widget.BotWidgets
import ai.nuphos.android.widget.BotsWidgetReceiver
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.time.Instant

/**
 * The home screen Bot widgets (#5803), hosted as a launcher hosts them: the real receivers, Glance
 * and RemoteViews, fed only by a fictional snapshot.
 */
@RunWith(AndroidJUnit4::class)
class BotWidgetFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val instrument = InstrumentationRegistry.getInstrumentation()
    private val context = instrument.targetContext
    private val app = context.applicationContext as NuphosApplication
    private val manager = AppWidgetManager.getInstance(context)
    private lateinit var host: AppWidgetHost
    private val placed = mutableListOf<Int>()

    private val now = System.currentTimeMillis()
    private val team = "aaaaaaaaaaaaaaaaaaaaaaaa"
    private val captain = BotWidgetSnapshot.Bot(team, "bbbbbbbbbbbbbbbbbbbbbb01", "cccccccccccccccccccccc01", "Release Captain",
        "29-amelia-earhart", "sky", null, now - 3_600_000, "Ship 2.4 to the App Store today, or hold for the Acme Inc. sign-off?",
        State.Waiting)
    private val research = BotWidgetSnapshot.Bot(team, "bbbbbbbbbbbbbbbbbbbbbb02", "cccccccccccccccccccccc02", "Research Desk",
        "16-athena", "lilac", null, now - 60_000, "Q4 pricing brief is ready. Three rivals raised prices.", State.Unread)
    private val scout = BotWidgetSnapshot.Bot(team, "bbbbbbbbbbbbbbbbbbbbbb03", "cccccccccccccccccccccc03", "Lead Scout",
        "09-frida", "peach", null, now - 120_000, "Found 14 new leads at Acme Inc. accounts.", State.Running)
    private val docs = BotWidgetSnapshot.Bot(team, "bbbbbbbbbbbbbbbbbbbbbb04", "cccccccccccccccccccccc04", "Docs Keeper",
        "07-ada", "mint", null, now - 7_200_000, "The 0.26 release notes are ready for review.", State.Read)
    private val ops = BotWidgetSnapshot.Bot(team, "bbbbbbbbbbbbbbbbbbbbbb05", "cccccccccccccccccccccc05", "Ops Sage",
        "08-socrates", "sand", null, now - 10_800_000, "Nightly backups finished without errors.", State.Read)
    private val ship = captain.lastMessage!!

    @Before fun setUp() {
        BotWidgetsFiles.reset(context)
        app.conversationLinks.clear()
        // The appwidget command takes a numeric user; "current" kills it on API 34.
        val user = android.os.Process.myUid() / 100_000
        instrument.uiAutomation.executeShellCommand("appwidget grantbind --package ${context.packageName} --user $user")
            .use { java.io.FileInputStream(it.fileDescriptor).readBytes() }
        host = AppWidgetHost(context, 5803).apply { startListening() }
    }

    @After fun tearDown() {
        placed.forEach(host::deleteAppWidgetId)
        host.stopListening()
        BotWidgetsFiles.reset(context)
        app.conversationLinks.clear()
    }

    @Test fun smallShowsTheBotThatNeedsYouAndATapOpensItsChat() {
        BotWidgets.publish(context, listOf(research, captain, scout)) { true }
        val small = place(BotWidgetReceiver::class.java, 170, 170)
        show(listOf(small to (170 to 170)))
        awaitText(small, ship)
        assertTrue("Automatic showed another Bot", small.texts().none { it.startsWith("Q4 pricing") })

        val monitor = instrument.addMonitor(MainActivity::class.java.name, null, false)
        try {
            val target = small.described("Release Captain") ?: error("No tappable Bot in ${small.descriptions()}")
            instrument.runOnMainSync { assertTrue(target.performClick()) }
            val opened: Activity = instrument.waitForMonitorWithTimeout(monitor, 10_000) ?: error("The tap opened nothing")
            // MainActivity takes the link off its intent and hands it to the pending conversation link.
            val deadline = System.currentTimeMillis() + 10_000
            while (app.conversationLinks.value.value == null && System.currentTimeMillis() < deadline) Thread.sleep(100)
            assertEquals("https://nuphos.ai/teams/$team/agent/${captain.sessionId}", app.conversationLinks.value.value?.destination?.url)
            opened.finish()
        } finally {
            instrument.removeMonitor(monitor)
        }
    }

    @Test fun mediumShowsPicksFirstThenTheBotsThatNeedYou() {
        BotWidgets.publish(context, listOf(research, captain, scout, docs)) { true }
        val small = place(BotWidgetReceiver::class.java, 170, 170)
        val medium = place(BotsWidgetReceiver::class.java, 300, 170)
        show(listOf(small to (170 to 170), medium to (300 to 170)))
        // Automatic: waiting, then running, then unread, as on iOS. A running Bot shows that it works.
        awaitText(medium, context.getString(R.string.widget_working))
        assertEquals(listOf("Release Captain", "Lead Scout", "Research Desk"),
            medium.descriptions().map { it.substringBefore(",") })
        assertTrue("A running Bot showed its post", medium.texts().none { it.startsWith("Found 14") })
        screenshot("bots")

        BotWidgetPicks.set(context, placed.last(), listOf(docs.id))
        BotWidgets.changed(context)
        awaitText(medium, "The 0.26 release notes are ready for review.")
        assertEquals(listOf("Docs Keeper", "Release Captain", "Lead Scout"),
            medium.descriptions().map { it.substringBefore(",") })
    }

    @Test fun signOutShowsSignInAndAPushDoesNotBringPostsBack() {
        BotWidgets.publish(context, listOf(research, captain, scout)) { true }
        val small = place(BotWidgetReceiver::class.java, 170, 170)
        val medium = place(BotsWidgetReceiver::class.java, 300, 170)
        show(listOf(small to (170 to 170), medium to (300 to 170)))
        awaitText(small, ship)

        instrument.runOnMainSync { app.authSession.onIdentityReset() }
        assertFalse(BotWidgets.file(context).exists())
        BotWidgets.received(context, team, research.sessionId, "A post after sign-out")
        assertFalse(BotWidgets.file(context).exists())
        awaitText(small, context.getString(R.string.widget_sign_in))
        awaitText(medium, context.getString(R.string.widget_signed_out_message))
        assertTrue(small.texts().none { it.contains("Ship 2.4") || it.contains("after sign-out") })
        screenshot("signed-out")
    }

    @Test fun aPushPatchesTheBotAndOtherStatesRead() {
        val read = listOf(research, scout, captain, docs, ops).map { it.copy(state = State.Read) }
        BotWidgets.publish(context, read) { true }
        val small = place(BotWidgetReceiver::class.java, 170, 170)
        val missing = place(BotWidgetReceiver::class.java, 170, 170)
        BotWidgetPicks.set(context, placed.last(), listOf("$team/gone"))
        BotWidgets.changed(context)
        show(listOf(small to (170 to 170), missing to (170 to 170)))
        awaitText(small, context.getString(R.string.widget_caught_up))
        awaitText(missing, context.getString(R.string.widget_bot_not_found))
        // The five most recent faces, which the widget scatters three over two as iOS does.
        val shown = BotWidgetEntry.small(BotWidgetFiles.load(BotWidgets.file(context)), null)
        assertEquals(read.map { it.name }, (shown as BotWidgetEntry.CaughtUp).bots.map { it.name })
        screenshot("caught-up")

        BotWidgets.received(context, team, scout.botId, "**Three** demos booked for Friday.")
        awaitText(small, "Three demos booked for Friday.")
    }

    /**
     * The viewer wrote last in a Bot's chat: the Bot's bubble says how the Bot is, not the viewer's words,
     * until the Bot replies (#6570).
     */
    @Test fun theViewersOwnMessageStaysOutOfTheBotsBubble() {
        val bot = AgentConversation(docs.botId, title = docs.name, avatar = docs.avatar, avatarBackground = docs.avatarBackground)
        fun publish(lastMessage: String) {
            val chat = AgentConversation(docs.sessionId, teamId = team, kind = "channel", lastActiveAt = Instant.ofEpochMilli(now),
                faces = listOf(ChatFace(docs.botId, docs.name, agent = ChatFace.Agent(docs.avatar!!))), unread = JsonValue.Bool(true),
                lastMessage = JsonValue.parse(lastMessage))
            BotWidgets.publish(context, BotWidgetSnapshot.bots(team, listOf(chat), listOf(bot), listOf(bot))) { true }
        }
        publish("""{"text":"Thanks, ship the release notes.","mine":true}""")
        val small = place(BotWidgetReceiver::class.java, 170, 170)
        show(listOf(small to (170 to 170)))
        awaitText(small, context.getString(R.string.widget_new_post))
        assertTrue("The Bot's bubble shows the viewer's message: ${small.texts()}", small.texts().none { it.contains("ship the release notes") })
        screenshot("viewer-wrote-last")

        publish("""{"text":"**Shipped.** The 0.26 release notes are live."}""")
        awaitText(small, "Shipped. The 0.26 release notes are live.")
        screenshot("bot-replied")
    }

    private fun place(receiver: Class<*>, width: Int, height: Int): AppWidgetHostView {
        val id = host.allocateAppWidgetId().also(placed::add)
        assertTrue("Binding was not granted", manager.bindAppWidgetIdIfAllowed(id, ComponentName(context, receiver)))
        val view = host.createView(compose.activity, id, manager.getAppWidgetInfo(id))
        instrument.runOnMainSync { view.updateAppWidgetSize(Bundle(), listOf(SizeF(width.toFloat(), height.toFloat()))) }
        return view
    }

    private fun show(views: List<Pair<AppWidgetHostView, Pair<Int, Int>>>) {
        compose.setContent {
            Column(Modifier.fillMaxSize().background(Color(0xFF5B7A99)).padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                views.forEach { (view, size) -> AndroidView({ view }, Modifier.size(size.first.dp, size.second.dp)) }
            }
        }
        BotWidgets.changed(context)
    }

    private fun awaitText(view: AppWidgetHostView, text: String) {
        val deadline = System.currentTimeMillis() + 15_000
        while (System.currentTimeMillis() < deadline) {
            var found = false
            instrument.runOnMainSync { found = view.texts().any { it == text } }
            if (found) return
            Thread.sleep(200)
        }
        fail("\"$text\" never showed; the widget had ${view.texts()}")
    }

    private fun View.all(): List<View> = listOf(this) + ((this as? android.view.ViewGroup)?.let { group ->
        (0 until group.childCount).flatMap { group.getChildAt(it).all() } } ?: emptyList())
    private fun View.texts() = all().mapNotNull { (it as? android.widget.TextView)?.text?.toString() }
    // Glance puts the click on a wrapper and the description on the view inside it.
    private fun View.label() = all().firstNotNullOfOrNull { it.contentDescription?.toString() }
    private fun View.descriptions() = all().filter { it.hasOnClickListeners() }.mapNotNull { it.label() }
    private fun View.described(name: String) = all().firstOrNull { it.hasOnClickListeners() && it.label()?.startsWith("$name,") == true }

    private fun screenshot(name: String) {
        compose.waitForIdle()
        Thread.sleep(500)
        val dark = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        val image = instrument.uiAutomation.takeScreenshot() ?: error("No screenshot")
        val dir = java.io.File(context.getExternalFilesDir(null), "review-bot-widgets").apply { mkdirs() }
        java.io.File(dir, "$name-${if (dark) "dark" else "light"}.png").outputStream().use {
            image.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
    }
}

/** Every test starts and ends signed out of the widgets, with no picks left over. */
private object BotWidgetsFiles {
    fun reset(context: android.content.Context) {
        BotWidgets.clear(context)
        context.getSharedPreferences("nuphos.widgets", android.content.Context.MODE_PRIVATE).edit().clear().commit()
    }
}
