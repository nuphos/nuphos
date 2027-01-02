package ai.nuphos.android

import ai.nuphos.android.ui.themedDarkMode
import android.content.Intent
import android.os.Bundle
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.currentCoroutineContext
import androidx.activity.ComponentActivity
import ai.nuphos.android.session.AuthSession
import androidx.activity.compose.ReportDrawnWhen
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.core.content.edit
import ai.nuphos.android.ui.NuphosRoot
import ai.nuphos.android.ui.theme.NuphosTheme
import coil3.ImageLoader
import coil3.SingletonImageLoader
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.crossfade
import okhttp3.OkHttpClient

class MainActivity : ComponentActivity() {
    private var handledConversationUrl: String? = null
    private var handledShare = false
    private var notificationPermissionResult: ((Boolean) -> Unit)? = null
    private val notificationPermission = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) { granted ->
        notificationPermissionResult?.invoke(granted)
        notificationPermissionResult = null
    }

    /** Whether the system prompt for notifications was already shown once; it is never shown again. */
    val notificationPermissionAsked: Boolean get() = getPreferences(MODE_PRIVATE).getBoolean("notification_permission_asked", false)

    private fun markNotificationPromptAsked() {
        getPreferences(MODE_PRIVATE).edit { putBoolean("notification_permission_asked", true) }
    }

    /**
     * Shows the system prompt once. [onResult] hears whether notifications are allowed: at once when
     * the prompt is not shown, else when it is answered (not after the Activity is recreated meanwhile).
     */
    fun requestNotificationPermission(onResult: (Boolean) -> Unit = {}) {
        val granted = androidx.core.content.ContextCompat.checkSelfPermission(this, android.Manifest.permission.POST_NOTIFICATIONS) == android.content.pm.PackageManager.PERMISSION_GRANTED
        if (granted || notificationPermissionAsked) return onResult(granted)
        markNotificationPromptAsked()
        notificationPermissionResult = onResult
        notificationPermission.launch(android.Manifest.permission.POST_NOTIFICATIONS)
    }

    private val auth by lazy { (application as NuphosApplication).authSession }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        handledShare = savedInstanceState?.getBoolean("handled_incoming_share") == true
        if (handledShare && ai.nuphos.android.data.IncomingShareIntents.accepts(intent)) setIntent(Intent(this, MainActivity::class.java))
        handledConversationUrl = savedInstanceState?.getString("handled_conversation_url")
        if (handledConversationUrl != null && intent?.data?.toString() == handledConversationUrl) {
            setIntent(Intent(intent).also { it.data = null })
        }
        (application as NuphosApplication).conversationLinks.restore(savedInstanceState?.getString("conversation_link"))
        savedInstanceState?.getString("computers_link")?.let(ai.nuphos.android.session.ComputersLink::parse)?.let {
            (application as NuphosApplication).computersLink.value = it
        }
        SingletonImageLoader.setSafe { context ->
            ImageLoader.Builder(context)
                .components { add(OkHttpNetworkFetcherFactory(OkHttpClient())) }
                .crossfade(true)
                .build()
        }
        captureOnboardingSwitch(intent, fresh = savedInstanceState == null)
        if (!handleShareIntent(intent)) handleAuthIntent(intent)
        setContent {
            val themeMode = (application as NuphosApplication).themeMode
            NuphosTheme(darkTheme = themedDarkMode(themeMode)) {
                NuphosRoot(auth)
                // Time to full display for startup measurement: the first real screen is up once the session has been restored.
                ReportDrawnWhen { auth.state !is AuthSession.State.Restoring }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (!handleShareIntent(intent)) handleAuthIntent(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putBoolean("handled_incoming_share", handledShare)
        outState.putString("handled_conversation_url", handledConversationUrl)
        outState.putString("conversation_link", (application as NuphosApplication).conversationLinks.value.value?.destination?.url)
        outState.putString("computers_link", (application as NuphosApplication).computersLink.value?.url)
        super.onSaveInstanceState(outState)
    }

    override fun onResume() {
        super.onResume()
        handleAuthIntent(intent)
        auth.onHostResumed()
    }

    /** Debug launches only (see [ai.nuphos.android.session.MobileOnboardingSwitch]); a page is opened once, not on recreation. */
    private fun captureOnboardingSwitch(intent: Intent?, fresh: Boolean) {
        val switch = ai.nuphos.android.session.MobileOnboardingSwitch
        val anyServer = intent?.getStringExtra(switch.ANY_SERVER_EXTRA)
            ?: if (intent?.getBooleanExtra(switch.ANY_SERVER_EXTRA, false) == true) "true" else null
        val page = intent?.takeIf { fresh && it.hasExtra(switch.TOUR_PAGE_EXTRA) }?.getIntExtra(switch.TOUR_PAGE_EXTRA, 0)
        val walk = ai.nuphos.android.session.ClaimWalk(
            naming = intent?.getBooleanExtra(switch.NAMING_EXTRA, false) == true,
            type = intent?.getBooleanExtra(switch.TYPE_EXTRA, false) == true,
            create = intent?.getBooleanExtra(switch.CREATE_EXTRA, false) == true,
        )
        switch.capture(anyServer, page, walk)
    }

    private fun handleShareIntent(intent: Intent?): Boolean {
        if (!ai.nuphos.android.data.IncomingShareIntents.accepts(intent)) return false
        handledShare = true
        val app = application as NuphosApplication
        // Capture before clearing the Activity payload; the grant remains tied to the receiving Activity.
        val captured = Intent(requireNotNull(intent))
        setIntent(Intent(this, MainActivity::class.java))
        app.incomingShareScope.launch {
            val id = try { app.incomingShares.begin(app.authSession.user?.id) }
            catch (failure: Exception) {
                if (failure is kotlinx.coroutines.CancellationException) throw failure
                android.widget.Toast.makeText(this@MainActivity, getString(R.string.shell_share_unavailable), android.widget.Toast.LENGTH_LONG).show()
                return@launch
            }
            if (id == null) {
                android.widget.Toast.makeText(this@MainActivity, getString(R.string.shell_share_busy), android.widget.Toast.LENGTH_LONG).show()
                return@launch
            }
            // Shared through a Bot's Direct Share shortcut: its chat opens once the share has loaded (#5751).
            app.incomingShares.suggestBot(id, ai.nuphos.android.session.BotShareShortcuts.botId(
                captured.getStringExtra(androidx.core.content.pm.ShortcutManagerCompat.EXTRA_SHORTCUT_ID)))
            val remaining = try { app.incomingShares.remainingBytes() }
            catch (failure: Exception) {
                if (failure is kotlinx.coroutines.CancellationException) throw failure
                app.incomingShares.failed(id, getString(R.string.shell_share_storage_check_failed))
                return@launch
            }
            var loaded = emptyList<ai.nuphos.android.model.ComposerAttachment>()
            try {
                val payload = ai.nuphos.android.data.IncomingShareIntents.read(captured)
                loaded = withContext(kotlinx.coroutines.Dispatchers.IO) {
                    val work = currentCoroutineContext()
                    fun checkCurrent() {
                        work.ensureActive()
                        if (app.incomingShares.state.value?.id != id) throw kotlinx.coroutines.CancellationException("Share canceled")
                    }
                    val inputs = payload.uris.map { checkCurrent(); ai.nuphos.android.ui.chat.selectionInput(app, it, false) }
                    if (inputs.isEmpty()) emptyList() else {
                        val retained = ai.nuphos.android.data.AttachmentRetention(app.shareDraftStore.assets, maxTotalBytes = remaining)
                            .retain(emptyList(), inputs, check = { checkCurrent() }, prepareImage = { input, bytes -> ai.nuphos.android.ui.chat.loadImage(input, bytes) })
                        try { app.incomingShares.prepare(retained, check = { checkCurrent() }) }
                        catch (failure: Throwable) { retained.forEach { it.releaseOwnedCopy() }; throw failure }
                    }
                }
                app.incomingShares.loaded(id, payload.text, loaded)
            } catch (e: Exception) {
                withContext(kotlinx.coroutines.NonCancellable + kotlinx.coroutines.Dispatchers.IO) { loaded.forEach { it.releaseOwnedCopy() } }
                if (e is kotlinx.coroutines.CancellationException) throw e
                app.incomingShares.failed(id, getString(R.string.shell_share_read_failed))
            } finally {
                java.lang.ref.Reference.reachabilityFence(captured)
            }
        }
        return true
    }

    private fun handleAuthIntent(intent: Intent?) {
        if (intent != null && (application as NuphosApplication).localNotifications.accept(intent)) {
            setIntent(Intent(intent).also { it.action = null; it.data = null; it.replaceExtras(null as Bundle?) })
            return
        }
        val data = intent?.data ?: return
        if (intent.action == Intent.ACTION_VIEW) {
            val destination = ai.nuphos.android.session.InAppLink.parseIncoming(data.toString())
            if (destination != null) {
                handledConversationUrl = data.toString()
                (application as NuphosApplication).conversationLinks.offer(destination)
                setIntent(Intent(intent).also { it.data = null })
                return
            }
            val computers = ai.nuphos.android.session.ComputersLink.parseIncoming(data.toString())
            if (computers != null) {
                handledConversationUrl = data.toString()
                (application as NuphosApplication).computersLink.value = computers
                setIntent(Intent(intent).also { it.data = null })
                return
            }
            if (ai.nuphos.android.session.ComputerPage.matchesIncoming(data.toString())) {
                // Consumed like a conversation link, so a resume or a recreation does not say it again.
                handledConversationUrl = data.toString()
                ai.nuphos.android.ui.chat.showOpenOnComputer(this)
                setIntent(Intent(intent).also { it.data = null })
                return
            }
        }
        if (ai.nuphos.android.session.ConnectorIntents.dispatch(data.toString()) ||
            ai.nuphos.android.session.PersonalCredentialIntents.dispatch(data.toString()) || auth.handleCallback(data)
        ) {
            setIntent(Intent(intent).also { it.data = null })
        }
    }
}
