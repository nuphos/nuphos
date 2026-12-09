package ai.nuphos.android.vault

import ai.nuphos.android.R
import ai.nuphos.android.data.VaultApi
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.theme.NuphosTheme
import ai.nuphos.android.ui.vault.VaultPage
import android.app.KeyguardManager
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Assume.assumeFalse
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.security.KeyStore

/**
 * The Vault page on a real device against an in-memory backend. The screen lock decides which tests run:
 * with none set only [noLockScreenRefusesSetUp] does, with a PIN of 1234 the rest do (the secure window
 * blocks screenshots, so this is the evidence). Run it once in each state.
 */
@RunWith(AndroidJUnit4::class)
class VaultFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context: Context = instrumentation.targetContext
    private val user = NuphosUser.preview
    private val secure get() = context.getSystemService(KeyguardManager::class.java).isDeviceSecure
    private val ownPackage = context.packageName

    private class Dev(val id: String, val name: String, val publicKey: String, var state: String, val computer: Boolean = false)
    private class Item(var ciphertext: String, var keys: List<Pair<String, String>>, var updatedAt: String)

    private val devices = mutableListOf<Dev>()
    private val items = linkedMapOf<String, Item>()
    @Volatile private var computerKey = true
    private var clock = 0
    private var nextId = 0
    private fun tick() = "2026-12-0${1 + clock++ / 10}T00:00:%02dZ".format(clock % 60)

    private fun json(code: Int, body: String, request: okhttp3.Request) =
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture")
            .body(body.toResponseBody(ai.nuphos.android.data.Http.jsonMedia)).build()

    private fun dev(d: Dev) = JSONObject().put("id", d.id).put("name", d.name).put("publicKey", d.publicKey).put("state", d.state).also { if (computerKey) it.put("computer", d.computer) }

    private val client = OkHttpClient.Builder().addInterceptor { chain ->
        val request = chain.request()
        val path = request.url.encodedPath.removePrefix("/vault/")
        val method = request.method
        val body = request.body?.let { okio.Buffer().also { b -> it.writeTo(b) }.readUtf8() }?.let { JSONObject(it) }
        synchronized(this) {
            when {
                method == "GET" && path == "devices" ->
                    json(200, JSONObject().put("devices", JSONArray(devices.map(::dev))).toString(), request)
                method == "POST" && path == "devices" -> {
                    val d = Dev("d${nextId++}", body!!.getString("name"), body.getString("publicKey"),
                        if (devices.none { it.state == "enrolled" }) "enrolled" else "pending")
                    devices += d
                    json(200, JSONObject().put("device", dev(d)).toString(), request)
                }
                method == "POST" && path.endsWith("/approve") -> {
                    devices.first { it.id == path.removePrefix("devices/").removeSuffix("/approve") }.state = "enrolled"
                    json(200, "{}", request)
                }
                method == "DELETE" && path.startsWith("devices/") -> {
                    val id = path.removePrefix("devices/")
                    devices.removeAll { it.id == id }
                    items.values.forEach { i -> i.keys = i.keys.filter { it.first != id } }
                    json(200, "{}", request)
                }
                method == "GET" && path == "items" -> json(200, JSONObject().put("items", JSONArray(items.map { (name, i) ->
                    JSONObject().put("name", name).put("updatedAt", i.updatedAt).put("deviceIds", JSONArray(i.keys.map { it.first }))
                })).toString(), request)
                method == "GET" && path.startsWith("items/") -> {
                    val i = items[path.removePrefix("items/")] ?: return@addInterceptor json(404, "{}", request)
                    json(200, JSONObject().put("item", JSONObject().put("ciphertext", i.ciphertext).put("updatedAt", i.updatedAt)
                        .put("keys", JSONArray(i.keys.map { JSONObject().put("deviceId", it.first).put("wrapped", it.second) }))).toString(), request)
                }
                method == "PUT" && path.startsWith("items/") -> {
                    val name = path.removePrefix("items/")
                    val seen = if (body!!.isNull("updatedAt")) null else body.getString("updatedAt")
                    if (items[name]?.updatedAt != seen) return@addInterceptor json(409, """{"error":{"message":"stale"}}""", request)
                    val keys = body.getJSONArray("keys")
                    items[name] = Item(body.getString("ciphertext"),
                        (0 until keys.length()).map { keys.getJSONObject(it).let { k -> k.getString("deviceId") to k.getString("wrapped") } }, tick())
                    json(200, "{}", request)
                }
                method == "DELETE" && path.startsWith("items/") -> { items.remove(path.removePrefix("items/")); json(200, "{}", request) }
                else -> json(404, "{}", request)
            }
        }
    }.build()

    private fun alias() = "nuphos.vault.${user.id}"
    private fun wipeKeys() {
        VaultKeys(context, user.id).forget()
        runCatching { KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(alias()) }
    }

    @Before fun before() { wipeKeys() }
    @After fun after() { wipeKeys() }

    private fun str(id: Int, vararg args: Any) = context.getString(id, *args)
    private fun enter(text: String) = android.os.ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(text)).use { it.readBytes() }

    /** Waits for [text], typing the PIN whenever the system's confirm-credential screen has taken the foreground. */
    private fun await(text: String, timeoutMs: Long = 30_000) {
        val end = System.currentTimeMillis() + timeoutMs
        var typedAt = 0L
        while (System.currentTimeMillis() < end) {
            if (compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()) return
            val root = instrumentation.uiAutomation.rootInActiveWindow
            // One try per prompt: a second PIN typed while it closes counts as a wrong attempt and locks the screen out.
            if (root != null && root.packageName?.toString() != ownPackage && System.currentTimeMillis() - typedAt > 10_000) {
                Thread.sleep(1_500)
                enter("input text 1234"); enter("input keyevent 66")
                typedAt = System.currentTimeMillis()
            }
            Thread.sleep(400)
        }
        val seen = runCatching { compose.onRoot().printToString(60) }.getOrDefault("?")
        val front = instrumentation.uiAutomation.rootInActiveWindow?.packageName
        fun dump(n: android.view.accessibility.AccessibilityNodeInfo?): String = n?.let {
            "[${it.viewIdResourceName} ${it.text ?: ""}]" + (0 until it.childCount).joinToString("") { i -> dump(it.getChild(i)) }
        }.orEmpty()
        val front2 = dump(instrumentation.uiAutomation.rootInActiveWindow)
        fail("never showed: front=$front2 $text; front=$front; devices=${devices.size}; $seen")
    }

    private fun gone(text: String) = compose.waitUntil(10_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isEmpty() }
    private fun click(text: String, last: Boolean = false) {
        val nodes = compose.onAllNodesWithText(text)
        (if (last) nodes.onLast() else nodes[0]).performClick()
    }
    private fun fill(name: String, value: String) {
        val fields = compose.onAllNodes(hasSetTextAction())
        fields[0].performTextInput(name); fields[1].performTextInput(value)
    }

    private fun open() {
        val app = context.applicationContext as ai.nuphos.android.NuphosApplication
        val auth = AuthSession(app, app.tokenStore)
        fun set(name: String, value: Any?) = AuthSession::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(auth, value)
        set("token", "synthetic-vault-token")
        set("state\$delegate", androidx.compose.runtime.mutableStateOf<AuthSession.State>(AuthSession.State.SignedIn(user)))
        compose.setContent {
            NuphosTheme { CompositionLocalProvider(LocalAuthSession provides auth) { VaultPage(onDismiss = {}, newApi = { VaultApi(it, client) }) } }
        }
    }

    private fun setUp() {
        open()
        await(str(R.string.vault_set_up))
        click(str(R.string.vault_set_up))
        await(str(R.string.vault_this_device, Build.MODEL.take(60) + " (Android)"))
        await(str(R.string.vault_empty))
    }

    private fun addItem(name: String, value: String) {
        click(str(R.string.vault_add))
        fill(name, value)
        click(str(R.string.vault_save))
        await(name)
    }

    private fun show(name: String) { click(str(R.string.vault_show)); await(str(R.string.vault_copy)) }

    @Test fun noLockScreenRefusesSetUp() {
        assumeFalse("needs a device without a screen lock", secure)
        open()
        await(str(R.string.vault_needs_lock))
        compose.onNodeWithText(str(R.string.vault_set_up)).assertIsNotEnabled()
        assertTrue("nothing may reach the backend", devices.isEmpty())
        assertNull(VaultKeys(context, user.id).device())
    }

    @Test fun setUpRegistersThisPhoneAndNewItemsAreForItAlone() {
        assumeTrue(secure)
        setUp()
        assertEquals(1, devices.size)
        val me = devices.single()
        assertEquals("enrolled", me.state)
        assertEquals(me.publicKey, VaultKeys(context, user.id).device()?.publicKey)

        addItem("api-token", "s3cret-value")
        assertEquals(listOf(me.id), items.getValue("api-token").keys.map { it.first })
        assertFalse("plaintext on the wire", items.getValue("api-token").ciphertext.contains("s3cret"))
        compose.onNodeWithText("s3cret-value").assertDoesNotExist()

        show("api-token")
        compose.onNodeWithText("s3cret-value").assertExists()
        click(str(R.string.vault_hide))
        compose.onNodeWithText("s3cret-value").assertDoesNotExist()
    }

    @Test fun newItemsSkipComputersAndAnOldBackendRefuses() {
        assumeTrue(secure)
        setUp()
        // Two more devices appear on the server; the next save reads them afresh.
        val other = VaultCrypto.generateDeviceKey()
        devices += Dev("d-mac", "Mac", VaultCrypto.b64(other.publicKey), "enrolled", computer = true)
        devices += Dev("d-tablet", "Tablet", VaultCrypto.b64(other.publicKey), "enrolled")
        addItem("personal", "v")
        assertEquals(setOf("d-tablet", devices.first().id), items.getValue("personal").keys.map { it.first }.toSet())
        computerKey = false
        click(str(R.string.vault_add))
        fill("blocked", "v")
        click(str(R.string.vault_save))
        await(str(R.string.vault_backend_old))
        assertNull(items["blocked"])
    }

    @Test fun copyIsSensitiveAndClears() {
        assumeTrue(secure)
        setUp(); addItem("copy-me", "clipboard-secret")
        show("copy-me")
        click(str(R.string.vault_copy))
        val board = context.getSystemService(ClipboardManager::class.java)
        var clip = checkNotNull(board.primaryClip)
        assertEquals("clipboard-secret", clip.getItemAt(0).text.toString())
        assertEquals("nuphos-vault", clip.description.label)
        if (Build.VERSION.SDK_INT >= 33) assertTrue(clip.description.extras?.getBoolean(ClipDescription.EXTRA_IS_SENSITIVE) == true)
        Thread.sleep(47_000)
        clip = board.primaryClip ?: return
        assertNotEquals("clipboard-secret", clip.getItemAt(0)?.text?.toString())
    }

    @Test fun editRefusesAStaleItemThenSaves() {
        assumeTrue(secure)
        setUp(); addItem("shared", "v1")
        show("shared")
        click(str(R.string.vault_edit))
        // Another device changed it meanwhile.
        synchronized(this) { items.getValue("shared").updatedAt = "2026-12-09T09:09:09Z" }
        val before = items.getValue("shared").ciphertext
        compose.onAllNodes(hasSetTextAction()).onLast().performTextClearance()
        compose.onAllNodes(hasSetTextAction()).onLast().performTextInput("v2")
        click(str(R.string.vault_save))
        await(str(R.string.vault_changed))
        assertEquals("stale write must not land", before, items.getValue("shared").ciphertext)
    }

    @Test fun editKeepsWhoHadItAndChangesTheValue() {
        assumeTrue(secure)
        setUp(); addItem("edited", "v1")
        val before = items.getValue("edited").ciphertext
        show("edited")
        click(str(R.string.vault_edit))
        compose.onAllNodes(hasSetTextAction()).onLast().performTextClearance()
        compose.onAllNodes(hasSetTextAction()).onLast().performTextInput("v2")
        click(str(R.string.vault_save))
        compose.waitUntil(10_000) { items.getValue("edited").ciphertext != before }
        assertEquals(listOf(devices.single().id), items.getValue("edited").keys.map { it.first })
        await(str(R.string.vault_show))
        show("edited")
        compose.onNodeWithText("v2").assertExists()
    }

    @Test fun approveShowsTheFingerprintToConfirm() {
        assumeTrue(secure)
        val other = VaultCrypto.generateDeviceKey()
        devices += Dev("d-other", "Desktop", VaultCrypto.b64(other.publicKey), "pending")
        setUp()
        await("Desktop")
        click(str(R.string.vault_approve))
        await(VaultCrypto.fingerprint(other.publicKey).take(9))
        click(str(R.string.vault_approve), last = true)
        compose.waitUntil(10_000) { devices.first { it.id == "d-other" }.state == "enrolled" }
    }

    @Test fun removeDeletesThePhoneAndOffersSetUpAgain() {
        assumeTrue(secure)
        setUp()
        click(str(R.string.vault_remove))
        click(str(R.string.vault_remove), last = true)
        await(str(R.string.vault_set_up))
        assertTrue(devices.isEmpty())
        assertNull("local key forgotten", VaultKeys(context, user.id).device())
    }

    @Test fun aLostKeyPointsToRemoveAndSetUpAgain() {
        assumeTrue(secure)
        setUp(); addItem("kept", "v")
        KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(alias())
        click(str(R.string.vault_show))
        await(str(R.string.vault_key_lost))
        click(str(R.string.vault_remove), last = true)
        await(str(R.string.vault_set_up))
        assertTrue(devices.isEmpty())
    }
}
