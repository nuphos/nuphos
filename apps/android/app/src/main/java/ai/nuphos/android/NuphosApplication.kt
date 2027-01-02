package ai.nuphos.android

import android.app.Application
import ai.nuphos.android.data.BackendOrigin
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.session.Analytics
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.PostHogClient
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.launch

class NuphosApplication : Application() {
    lateinit var incomingShares: ai.nuphos.android.session.IncomingShares
        private set
    lateinit var shareDraftStore: ai.nuphos.android.data.ShareDraftStore
        private set
    val incomingShareScope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.Main.immediate)

    val whatsNew by lazy {
        ai.nuphos.android.session.WhatsNew(getSharedPreferences("nuphos.whats-new", MODE_PRIVATE),
            sitePrefix = { ai.nuphos.android.data.ChangelogFeed.sitePrefix(resources.configuration.locales) })
    }

    /** The system's assist gesture, answered by the signed-in home screen. */
    val assistRequests = ai.nuphos.android.session.AssistRequests()

    val conversationLinks = ai.nuphos.android.session.PendingConversationLink()
    val computersLink = kotlinx.coroutines.flow.MutableStateFlow<ai.nuphos.android.session.ComputersLink?>(null)
    lateinit var localNotifications: ai.nuphos.android.notifications.LocalNotifications
        private set
    lateinit var tokenStore: TokenStore
        private set
    lateinit var authSession: AuthSession
        private set

    lateinit var pushNotifications: ai.nuphos.android.notifications.PushNotifications
        private set

    private val appearancePreferences by lazy { getSharedPreferences("nuphos.appearance", MODE_PRIVATE) }
    var botAvatarsEnabled by mutableStateOf(true)
        private set

    fun updateBotAvatars(enabled: Boolean) {
        botAvatarsEnabled = enabled
        appearancePreferences.edit().putBoolean("botAvatars", enabled).apply()
        ai.nuphos.android.widget.BotWidgets.changed(this)
    }

    /** Account › Appearance › Theme, as iOS: follow the system unless the person picks Light or Dark. */
    var themeMode by mutableStateOf(ThemeMode.System)
        private set

    fun updateThemeMode(mode: ThemeMode) {
        themeMode = mode
        appearancePreferences.edit().putString("theme", mode.name).apply()
    }

    private val privacyPreferences by lazy { getSharedPreferences("nuphos.privacy", MODE_PRIVATE) }

    /** Account › Privacy › Send usage data, as iOS: on unless turned off, stored on this device. */
    var sendUsageData by mutableStateOf(true)
        private set

    fun updateSendUsageData(enabled: Boolean) {
        sendUsageData = enabled
        privacyPreferences.edit().putBoolean("sendUsageData", enabled).apply()
        if (!enabled) analytics.turnedOff()
        authSession.token?.let(::reportUsageData)
    }

    val analytics by lazy {
        Analytics(
            enabled = { Analytics.allowed(sendUsageData, BuildConfig.BUILD_TYPE, BackendOrigin.current) },
            userId = { authSession.user?.id },
            client = PostHogClient(this),
        )
    }

    /**
     * Server-side usage analytics follows the choice too. Sent again on sign-in and resume, so a choice made
     * earlier or offline arrives; nothing is sent while the person never touched it.
     */
    fun reportUsageData(token: String) {
        if (!privacyPreferences.contains("sendUsageData")) return
        val id = privacyPreferences.getString("installationId", null) ?: java.util.UUID.randomUUID().toString()
            .also { privacyPreferences.edit().putString("installationId", it).apply() }
        // One at a time, each reading the choice as it is sent, so the newest one lands last.
        val previous = usageReport
        usageReport = incomingShareScope.launch {
            previous?.join()
            runCatching { ai.nuphos.android.data.AccountApi(token).setUsageData(id, sendUsageData) }
        }
    }

    private var usageReport: kotlinx.coroutines.Job? = null

    override fun onCreate() {
        super.onCreate()
        // Debug builds log main-thread disk and network work and leaked closeables; nothing is penalised beyond logcat.
        if (BuildConfig.DEBUG) ai.nuphos.android.debug.StrictModePolicy.install()
        sendUsageData = privacyPreferences.getBoolean("sendUsageData", true)
        botAvatarsEnabled = appearancePreferences.getBoolean("botAvatars", true)
        themeMode = runCatching { ThemeMode.valueOf(appearancePreferences.getString("theme", null) ?: "System") }.getOrDefault(ThemeMode.System)
        ai.nuphos.android.model.Words.context = this
        getSharedPreferences("nuphos.backend", MODE_PRIVATE).getString("origin", null)?.let {
            runCatching { ai.nuphos.android.data.BackendOrigin.select(it) }
        }
        ai.nuphos.android.data.dropAttachmentCopies(cacheDir, filesDir)
        // Text drafts live in memory only, like iOS; delete the file earlier versions saved them in.
        deleteSharedPreferences(ai.nuphos.android.session.ComposerDrafts.LEGACY_PREFERENCES)
        ai.nuphos.android.session.LaunchChats.cache(this).dropPartialWaiting()
        shareDraftStore = ai.nuphos.android.data.ShareDraftStore(java.io.File(noBackupFilesDir, "share-drafts-v1"))
        incomingShares = ai.nuphos.android.session.IncomingShares(shareDraftStore,
            beforeLoad = { java.io.File(filesDir, "incoming-share-attachments").deleteRecursively() },
            onLegacyErased = { keys -> if (::authSession.isInitialized) authSession.composerDrafts.eraseMemory(keys) })
        tokenStore = TokenStore(this)
        authSession = AuthSession(this, tokenStore)
        localNotifications = ai.nuphos.android.notifications.LocalNotifications(this, { authSession.user?.id }, { authSession.aiAllowed })
        pushNotifications = ai.nuphos.android.notifications.PushNotifications(this)
        ai.nuphos.android.session.AiAccess.onRevoked = { pushNotifications.reset(clearPending = false); incomingShares.identityReset() }
        ai.nuphos.android.vault.TeamKeys.install(this)
        authSession.onIdentityReset = {
            ai.nuphos.android.vault.TeamKeys.lock()
            // The phone's own runtime never keeps serving the previous account (#6328).
            ai.nuphos.android.phone.PhoneRuntime.identityReset()
            pushNotifications.reset()
            // A link waiting to open belongs to the account that received it.
            // Signing in starts an identity too; a link waiting for that sign-in is kept.
            if (authSession.user != null) computersLink.value = null
            // An unfinished Archive Bot is the account's own business.
            ai.nuphos.android.session.BotArchiveIssues.clearAll()
            incomingShares.identityReset()
            // The share sheet stops suggesting the last account's Bots (#5751).
            ai.nuphos.android.session.BotShareShortcuts.forgetAll(this)
            // The Bot widgets show Sign in to Nuphos, never the last account's posts (#5803).
            ai.nuphos.android.widget.BotWidgets.clear(this)
            // Downloaded attachments must not outlive the account that could read them.
            ai.nuphos.android.data.dropAttachmentCopies(cacheDir, filesDir)
        }
        authSession.awaitIdentityCleanup = { incomingShares.awaitIdle() }
        authSession.beforeSessionEnd = { pushNotifications.awaitUnregistered() }
        registerActivityLifecycleCallbacks(pushNotifications)
        ai.nuphos.android.phone.PhoneRuntime.install(this)
    }
}

/** The app theme choice: follow the system, or force Light or Dark. */
enum class ThemeMode { System, Light, Dark }
