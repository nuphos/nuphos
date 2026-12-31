package ai.nuphos.android.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import ai.nuphos.android.ui.profile.ConsentScreen
import ai.nuphos.android.ui.profile.ConsentRecoveryScreen
import ai.nuphos.android.data.AccountApi
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.flowOn
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import ai.nuphos.android.data.ConnectorApi
import ai.nuphos.android.data.ConnectorPendingPreferences
import ai.nuphos.android.data.PersonalPendingPreferences
import ai.nuphos.android.session.ConnectorsStore
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.PlansStore
import ai.nuphos.android.ui.home.HomeRoute
import ai.nuphos.android.ui.login.LoginScreen
import ai.nuphos.android.ui.login.SignedOutEntry
import ai.nuphos.android.ui.login.SplashScreen
import ai.nuphos.android.ui.onboarding.MobileOnboardingEntry

@Composable
fun NuphosRoot(auth: AuthSession) {
    LaunchedEffect(Unit) { auth.restore() }
    val app = LocalContext.current.applicationContext as ai.nuphos.android.NuphosApplication
    val notifications = app.localNotifications
    val host = androidx.activity.compose.LocalActivity.current as? ai.nuphos.android.MainActivity
    LaunchedEffect(auth.state, auth.aiAllowed) {
        if (auth.state !is AuthSession.State.Restoring)
            app.pushNotifications.sync(auth.user?.id, auth.token, auth.aiAllowed)
        notifications.onIdentity(auth.user?.id, auth.state is AuthSession.State.SignedOut)
        auth.user?.id?.let { app.incomingShares.bindAccount(it) }
    }
    CompositionLocalProvider(LocalAuthSession provides auth) {
        // A request that needs a recent code waits on this dialog (data/StepUp.kt).
        StepUpDialogHost()
        ai.nuphos.android.ui.vault.TeamKeyHost()
        Surface(Modifier.fillMaxSize()) {
            val destination = when (auth.state) {
                AuthSession.State.Restoring -> "restoring"
                is AuthSession.State.SignedOut, AuthSession.State.SigningIn -> "login"
                is AuthSession.State.SignedIn -> when {
                    auth.aiAllowed -> "home"
                    auth.consentBusy && auth.consentVersion == null -> "restoring"
                    auth.consentVersion == AccountApi.AI_CONSENT_VERSION -> "consent"
                    else -> "consent-recovery"
                }
            }
            AnimatedContent(
                targetState = destination,
                transitionSpec = { fadeIn() togetherWith fadeOut() },
                label = "auth",
            ) { key ->
                if (key != destination) SplashScreen() else when (key) {
                    "restoring" -> SplashScreen()
                    "login" -> SignedOutEntry()
                    else -> {
                        val user = (auth.state as? AuthSession.State.SignedIn)?.user
                        if (user != null && key == "home" && auth.aiAllowed) {
                            val token = auth.token.orEmpty()
                            // A new Nuphos Cloud account takes the cloud tour first (#5679).
                            // A switch can finish before a frame is drawn; nothing of one account's Home
                            // may carry into the next one's.
                            key(user.id) {
                                MobileOnboardingEntry(user, token, currentToken = { auth.token }, onSignOut = { auth.signOut() }) { firstBotChat ->
                                    // Asked once Home shows, so the system prompt never covers the cloud tour.
                                    LaunchedEffect(Unit) { host?.requestNotificationPermission() }
                                    SignedInHost(user, token, firstBotChat = firstBotChat)
                                }
                            }
                        }
                        // Outgoing Home must never turn into a consent form during the fade.
                        else if (user != null && key == "consent" && auth.consentVersion == AccountApi.AI_CONSENT_VERSION) ConsentScreen(user)
                        else if (user != null && key == "consent-recovery") ConsentRecoveryScreen(user)
                        else if (user != null) SplashScreen()
                        else LoginScreen()
                    }
                }
            }
        }
    }
}

@Composable
internal fun SignedInHost(
    user: NuphosUser,
    token: String,
    firstBotChat: ai.nuphos.android.data.OnboardingBotChat? = null,
    agentFactory: (String, android.content.Context) -> AgentStore = { key, context -> AgentStore(key, context, accountId = user.id) },
) {
    val context = LocalContext.current.applicationContext
    val agent = remember(token, AiAccess.revision) { agentFactory(token, context) }
    LaunchedEffect(agent.teamsPhase, agent.teams) {
        if (agent.teamsPhase == AgentStore.Phase.Loaded && AiAccess.bind(token)()) kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main.immediate) {
            (context as ai.nuphos.android.NuphosApplication).incomingShares.pruneTeams(user.id, agent.teams.map { it.id }.toSet())
        }
    }
    // The home screen widgets show what the Bots page shows, written whenever it changes (#5803).
    // Read in a snapshotFlow, not the composition, so a list change never recomposes this host, and
    // the rows are mapped off the main thread.
    LaunchedEffect(agent) {
        val current = AiAccess.bind(token)
        snapshotFlow { if (agent.channelsLoaded) agent.widgetBots else null }
            .filterNotNull().distinctUntilChanged()
            .flowOn(kotlinx.coroutines.Dispatchers.Default)
            .collectLatest { bots ->
                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                    ai.nuphos.android.widget.BotWidgets.publish(context, bots) { current() }
                }
            }
    }
    val plans = remember(token) { PlansStore(token) }
    val connectors = remember(token, user.id) { ConnectorsStore(
        ConnectorApi(token), ConnectorPendingPreferences(context, user.id),
        personalStorage = PersonalPendingPreferences(context, user.id),
    ) }
    HomeRoute(user, agent, plans, connectors, firstBotChat)
}
