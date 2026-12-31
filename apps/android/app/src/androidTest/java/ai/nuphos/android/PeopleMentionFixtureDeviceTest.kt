package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.toSize
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chats.ChannelScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** Synthetic group chat only: `@` offers the chat's other people first, and a post carries whom it mentions (#8656). Never touches a live API. */
@RunWith(AndroidJUnit4::class)
class PeopleMentionFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-people-mention"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Northwind Labs")
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private data class Person(val id: String, val name: String, val username: String, val email: String = "$username@acme.example", val removed: Boolean = false)
    private val me = Person("jordan", "Jordan Lee", "jordan")
    private val riley = Person("riley", "Riley Chen", "rchen", "r.c@acme.example")
    private val sam = Person("sam", "Sam Park", "spark")
    private val unnamed = Person("casey", "", "cc", "casey@acme.example")
    private val gone = Person("quinn", "Quinn Diaz", "quinn", removed = true)
    private val outside = Person("noah", "Noah Outside", "noah")

    /** Who is in the chat; the team also has [outside]. */
    @Volatile private var people = listOf(me, riley, sam, unnamed, gone)
    @Volatile private var failPosts = false
    @Volatile private var failMembers = false
    @Volatile private var heldMembers: CountDownLatch? = null
    private val memberReads = AtomicInteger()
    private val haptics = AtomicInteger()
    /** Counts instead of vibrating, so [send] can tell when an accepted send is over. */
    private val haptic = object : HapticFeedback {
        override fun performHapticFeedback(hapticFeedbackType: HapticFeedbackType) { haptics.incrementAndGet() }
    }
    private val posts = CopyOnWriteArrayList<JSONObject>()

    private fun json(person: Person, more: String = "") =
        """{"id":"${person.id}","name":"${person.name}","username":"${person.username}","email":"${person.email}"$more}"""
    private val detail = """{"sessionId":"chat-launch","kind":"channel","title":"Launch review","isOwner":true,"group":true,"transcriptUpdatedAt":"t","messageCount":1,
        "activitySeq":1,"readSeq":1,"faces":[{"id":"bot-planner","name":"Launch planner","agent":{"avatar":"01-vermeer-girl"}}],
        "messages":[{"id":"p1","role":"user","metadata":{"version":1,"sender":{"type":"user","id":"riley","displayName":"Riley Chen"},
        "sentAt":"2026-11-03T17:50:00Z"},"parts":[{"type":"text","text":"$FIRST"}]}]}"""

    @Before fun before() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("people-mention-fixture", mode)
        }
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            var code = 200
            val body = when {
                path.endsWith("/chat-launch/channel-messages") -> {
                    posts += JSONObject(okio.Buffer().also { requireNotNull(request.body).writeTo(it) }.readUtf8())
                    if (failPosts) code = 500
                    "{}"
                }
                path.endsWith("/chat-launch/participants") -> people.joinToString(",", """{"generalAccess":"none","participants":[""", "]}") {
                    json(it, ""","isOwner":${it == me},"role":"${if (it == me) "owner" else "reply"}"""")
                }
                path.endsWith("/teams/${team.id}/members") -> {
                    memberReads.incrementAndGet()
                    heldMembers?.await(20, TimeUnit.SECONDS)
                    if (failMembers) code = 500
                    (people + outside).distinct().joinToString(",", """{"members":[""", "]}") { json(it, if (it.removed) ""","removedAt":"2026-11-01T00:00:00Z"""" else "") }
                }
                path.endsWith("/chat-launch/agents") -> """{"agents":[{"sessionId":"bot-planner","title":"Launch planner","ownerId":"jordan","avatar":"01-vermeer-girl"}]}"""
                path.endsWith("/agent/conversations/chat-launch") -> detail
                path.endsWith("/ai-consent") -> """{"version":"${ai.nuphos.android.data.AccountApi.AI_CONSENT_VERSION}","accepted":true}"""
                path.endsWith("/auth/me") -> json(me)
                path.endsWith("/agent/conversations") && request.url.queryParameter("kind") != "channel" ->
                    """{"conversations":[{"sessionId":"bot-critic","teamId":"${team.id}","title":"Design critic","isOwner":true}],"hasMore":false}"""
                path.endsWith("/agent/conversations") -> """{"conversations":[],"hasMore":false}"""
                path.endsWith("/read") -> """{"activitySeq":1,"readSeq":1,"unread":false}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture").body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())
        val app = target.applicationContext as NuphosApplication
        val authContext = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("people_mention_fixture_$name", mode)
        }
        tokens = TokenStore(authContext)
        tokens.write(token)
        inst.runOnMainSync {
            savedAccess = access().value
            // Signed in through the app's own restore, since the viewer needs an id.
            auth = AuthSession(app, tokens); auth.restore()
        }
        var ready = false
        repeat(100) { if (!ready) { inst.runOnMainSync { ready = auth.user != null && auth.aiAllowed }; Thread.sleep(50) } }
        assertTrue("The synthetic sign-in did not finish", ready)
        inst.runOnMainSync {
            store = AgentStore(token, context)
            store.acceptMemberships(listOf(team), team.id)
        }
    }

    @After fun after() {
        inst.runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            if (::auth.isInitialized) auth.signOut()
            access().value = savedAccess
        }
        if (::tokens.isInitialized) tokens.clear()
        if (::original.isInitialized) Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    private fun argument(name: String) = InstrumentationRegistry.getArguments().getString(name) == "true"
    private val composer get() = compose.onNodeWithContentDescription("Message Launch review")

    private fun open() {
        // The root binds shares to the signed-in account; until then a chat's composer takes no text.
        kotlinx.coroutines.runBlocking { (inst.targetContext.applicationContext as NuphosApplication).incomingShares.bindAccount(requireNotNull(auth.user).id) }
        compose.setContent {
            val density = LocalDensity.current
            NuphosTheme(darkTheme = argument("fixtureDark")) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth, LocalHapticFeedback provides haptic,
                    LocalDensity provides Density(density.density, if (argument("fixtureLarge")) 2f else density.fontScale)) {
                    ChannelScreen("chat-launch", onBack = { fail("The chat closed itself") }, onLink = {})
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithText(FIRST).fetchSemanticsNodes().isNotEmpty() }
        composer.performClick()
    }

    /** What each row of the `@` menu says, from the top; those scrolled out of view too. */
    private fun offered(): List<String> = compose.onAllNodes(hasClickAction() and hasAnyAncestor(hasTestTag("composer-mentions"))).fetchSemanticsNodes()
        .sortedBy { it.positionInRoot.y }
        .map { row -> row.config.getOrElseNullable(androidx.compose.ui.semantics.SemanticsProperties.Text) { null }.orEmpty().joinToString(", ") { it.text } }

    /** Waits for the menu to be [rows]; what it says instead is the failure. */
    private fun assertOffered(vararg rows: String) {
        runCatching { compose.waitUntil(5_000) { offered() == rows.toList() } }
        assertEquals("The @ menu", rows.toList(), offered())
    }
    private fun SemanticsNodeInteraction.box() = fetchSemanticsNode().let { Rect(it.positionInRoot, it.size.toSize()) }
    /** The name and the email in the one row [person] has, and that row's bounds. */
    private fun columns(person: Person): Pair<List<SemanticsNodeInteraction>, Rect> {
        composer.performTextReplacement("@${person.username}")
        assertOffered("${person.name}, ${person.email}")
        val menu = hasAnyAncestor(hasTestTag("composer-mentions"))
        return listOf(person.name, person.email).map { compose.onNode(hasText(it) and menu, useUnmergedTree = true) } to
            compose.onNode(hasClickAction() and menu).box()
    }
    private fun pick(row: String) = compose.onNode(hasText(row) and hasClickAction() and hasAnyAncestor(hasTestTag("composer-mentions")))
        .performScrollTo().performClick()
    private fun send(): JSONObject {
        val before = posts.size
        val felt = haptics.get()
        compose.onNodeWithTag("composer-send").performClick()
        compose.waitUntil(10_000) { posts.size > before }
        // The send is still running after its POST. Left to finish after the test, it vibrates off the main thread as the activity closes.
        if (!failPosts) compose.waitUntil(10_000) { haptics.get() > felt }
        return posts.last()
    }
    private fun JSONObject.ids() = optJSONArray("mentions")?.let { list -> List(list.length()) { list.getString(it) } }

    @Test fun peopleComeFirstWithoutTheViewerOrAnyoneRemoved() {
        val held = CountDownLatch(1)
        heldMembers = held
        open()
        composer.performTextInput("Hi @")
        // The Bots are read by now; they wait for the people, so no row moves once the menu is open.
        Thread.sleep(1_500)
        compose.waitForIdle()
        val early = offered()
        held.countDown()
        assertEquals("The @ menu before its people are read", emptyList<String>(), early)
        assertOffered("Riley Chen, r.c@acme.example", "Sam Park, spark@acme.example", "casey@acme.example", "Launch planner", "Design critic")
        capture("menu")
    }

    @Test fun peopleAreFoundByNameUsernameOrEmail() {
        val short = Person("dana", "Dana", "dwu", "dana.wu.product.design@acme.example")
        val long = Person("max", "Maximiliana Featherstonehaugh-Worthington", "maxi", "maximiliana.featherstonehaugh-worthington@acme.example")
        people = people + short + long
        open()
        for (query in listOf("riley", "RCHEN", "r.c")) {
            composer.performTextReplacement("@$query")
            assertOffered("Riley Chen, r.c@acme.example")
        }
        composer.performTextReplacement("@outside")
        assertOffered()
        // A short name leaves its width to the email: read whole, or cut only at the end of the row.
        val (dana, danaRow) = columns(short)
        assertFalse("The short name is cut", dana[0].textLayout().isLineEllipsized(0))
        val end = danaRow.right - with(compose.density) { 16.dp.toPx() }
        assertTrue("The email is cut with room left: ${dana[1].box()} in $danaRow",
            !dana[1].textLayout().isLineEllipsized(0) || dana[1].box().right >= end - 2f)
        // When both are long, both can be read.
        val (max, maxRow) = columns(long)
        max.forEach { assertTrue("Squeezed out: ${it.box()} in $maxRow", it.box().width > maxRow.width / 4) }
        assertTrue("Past the row: ${max[1].box()} in $maxRow", max[1].box().right <= maxRow.right)
    }

    @Test fun aPickedPersonIsSentAsTheirId() {
        open()
        composer.performTextInput("Hi @ril")
        assertOffered("Riley Chen, r.c@acme.example")
        pick("Riley Chen")
        composer.assertTextEquals("Hi @Riley Chen ")
        capture("picked")
        composer.performTextInput("and @cas")
        assertOffered("casey@acme.example")
        pick("casey@acme.example")
        val post = send()
        assertEquals("Hi @Riley Chen and @casey@acme.example", post.getString("text"))
        assertEquals(listOf("riley", "casey"), post.ids())
    }

    @Test fun aRowTappedInTheSameFrameAsTypingNeverDropsWhatWasTyped() {
        open()
        composer.performTextInput("Hi @ril")
        assertOffered("Riley Chen, r.c@acme.example")
        val type = composer.fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsActions.InsertTextAtCursor].action!!
        val tap = compose.onNode(hasText("Riley Chen") and hasClickAction() and hasAnyAncestor(hasTestTag("composer-mentions")))
            .fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsActions.OnClick].action!!
        // Both before the composer can recompose, as an IME commit and a tap in one frame do.
        compose.runOnUiThread { type(androidx.compose.ui.text.AnnotatedString("x")); tap() }
        compose.waitForIdle()
        // The query is no longer the one the row answered, so the pick is refused.
        composer.assertTextEquals("Hi @rilx")
    }

    @Test fun someoneDeletedFromTheDraftIsNotSent() {
        open()
        composer.performTextInput("@ril")
        assertOffered("Riley Chen, r.c@acme.example")
        pick("Riley Chen")
        composer.performTextInput("@sam")
        assertOffered("Sam Park, spark@acme.example")
        pick("Sam Park")
        composer.performTextReplacement("Hi @Sam Park ")
        assertEquals(listOf("sam"), send().ids())
        compose.waitUntil(10_000) { composer.fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsProperties.EditableText].text.isEmpty() }
        composer.performTextInput("Hi all")
        assertNull("Nobody is mentioned", send().ids())
    }

    @Test fun aFailedPostComesBackWithItsMention() {
        failPosts = true
        open()
        composer.performTextInput("@ril")
        assertOffered("Riley Chen, r.c@acme.example")
        pick("Riley Chen")
        composer.performTextInput("look")
        assertEquals(listOf("riley"), send().ids())
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Couldn't send the message").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("OK").performClick()
        fun held() = composer.fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsProperties.EditableText].text
        // A timeout alone does not say what the composer held instead (#9135); the assertion below does.
        runCatching { compose.waitUntil(10_000) { held() == "@Riley Chen look" } }
        assertEquals("@Riley Chen look", held())
        failPosts = false
        assertEquals(listOf("riley"), send().ids())
    }

    @Test fun manyPeopleLeaveTheBotsTheirPlacesAndTypingReachesTheRest() {
        people = listOf(me) + (1..8).map { Person("p$it", "Person $it", "user$it") }
        open()
        composer.performTextInput("@")
        assertOffered(*(1..6).map { "Person $it, user$it@acme.example" }.toTypedArray(), "Launch planner", "Design critic")
        composer.performTextReplacement("@user8")
        assertOffered("Person 8, user8@acme.example")
    }

    /** Holds on the parent too: with nobody else in the chat the menu stays as it was, and the team is not read. */
    @Test fun aChatWithOnlyBotsIsUnchanged() {
        people = listOf(me)
        open()
        composer.performTextInput("@")
        assertOffered("Launch planner", "Design critic")
        pick("Launch planner")
        composer.assertTextEquals("@Launch planner ")
        assertNull(send().ids())
        assertEquals(0, memberReads.get())
    }

    /** Holds on the parent too. */
    @Test fun aChatWhosePeopleCannotBeReadStillOffersItsBots() {
        failMembers = true
        open()
        composer.performTextInput("@")
        assertOffered("Launch planner", "Design critic")
    }

    /** Screenshots for review, only with `-e peopleMentionShots true`. */
    private fun capture(name: String) {
        if (!argument("peopleMentionShots")) return
        compose.waitForIdle()
        Thread.sleep(800)
        val directory = File(inst.targetContext.getExternalFilesDir(null), "people-mention").apply { mkdirs() }
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        File(directory, "$name.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
        bitmap.recycle()
    }

    private companion object {
        const val FIRST = "Can we ship the pricing page on Thursday?"
    }
}
