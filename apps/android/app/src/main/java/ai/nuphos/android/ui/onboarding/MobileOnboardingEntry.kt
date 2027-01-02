package ai.nuphos.android.ui.onboarding

import android.content.Context
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.animation.core.EaseOut
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.unit.dp
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.outlined.MoreVert
import ai.nuphos.android.ui.components.NuphosMenu
import ai.nuphos.android.ui.components.NuphosMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import ai.nuphos.android.BuildConfig
import ai.nuphos.android.R
import ai.nuphos.android.data.BackendOrigin
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.OnboardingBotChat
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.session.LaunchLists
import ai.nuphos.android.session.MobileOnboardingGate
import ai.nuphos.android.session.MobileOnboardingSwitch
import ai.nuphos.android.session.rememberOnboardingEvents
import ai.nuphos.android.ui.login.SplashScreen
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import ai.nuphos.android.ui.components.NuphosMenuDivider

private enum class EntryPhase {
    Checking, Onboarding,
    /** Back at the free computer, already claimed: the last run stopped before the first Bot. */
    Resuming,
    Home,
}

/**
 * What a signed-in account sees once it has agreed to AI data sharing: Home, or first the cloud tour,
 * for a new Nuphos Cloud account ([MobileOnboardingGate]). As iOS `MobileOnboardingEntry`. AI data
 * sharing is asked before this, by NuphosRoot, so the tour never asks again. An account that already
 * has a workspace, or whose check cannot complete, goes straight Home. One that left after claiming
 * the computer but before its first Bot returns to the claim.
 *
 * The tour follows the system language: iOS's in-tour language picker is not ported, since Android
 * already lets each app pick its language in system settings.
 *
 * [home] receives the first Bot's chat when the tour set one up, as iOS `firstBotChat`, so Home opens on it.
 */
@Composable
internal fun MobileOnboardingEntry(
    user: NuphosUser,
    token: String,
    currentToken: () -> String?,
    onSignOut: () -> Unit,
    home: @Composable (OnboardingBotChat?) -> Unit,
) {
    val context = LocalContext.current.applicationContext
    val account = remember(user.id, token) { MobileOnboardingGate.account(BackendOrigin.forToken(token), user.id) }
    // A debug launch can open the tour on a page, without the gate (MobileOnboardingSwitch).
    val forcedPage = remember { MobileOnboardingSwitch.tourPage }
    var phase by rememberSaveable(account) {
        mutableStateOf(if (forcedPage != null) EntryPhase.Onboarding else knownPhase(context, account, token) ?: EntryPhase.Checking)
    }

    var firstBotChat by rememberSaveable(stateSaver = botChatSaver) { mutableStateOf<OnboardingBotChat?>(null) }

    // Finishing the tour settles this account; a tour a debug launch forced open does not.
    fun finish(target: OnboardingBotChat?) {
        if (forcedPage == null) MobileOnboardingGate.Settled.preferences(context).settle(account)
        firstBotChat = target
        phase = EntryPhase.Home
    }

    LaunchedEffect(account) {
        if (phase != EntryPhase.Checking) return@LaunchedEffect
        phase = check(context, account, token, currentToken)
    }

    AnimatedContent(
        targetState = phase,
        transitionSpec = { fadeIn(tween(250, easing = EaseOut)) togetherWith fadeOut(tween(250, easing = EaseOut)) },
        label = "onboarding-entry",
    ) { shown ->
        when (shown) {
            EntryPhase.Checking -> SplashScreen(Modifier.testTag("onboarding.checking"))
            EntryPhase.Onboarding, EntryPhase.Resuming -> CloudOnboardingTour(
                more = { MoreMenu(onSignOut) },
                onFinish = { finish(null) },
                startPage = forcedPage ?: 0,
                token = token.takeIf { it.isNotEmpty() },
                events = rememberOnboardingEvents(account).takeIf { token.isNotEmpty() },
                onOpenBot = { finish(it) },
                resuming = shown == EntryPhase.Resuming,
                onClaim = { if (forcedPage == null) MobileOnboardingGate.Settled.preferences(context).beginClaim(account) },
            )
            EntryPhase.Home -> home(firstBotChat)
        }
    }
}

private val botChatSaver = Saver<OnboardingBotChat?, List<String>>(
    save = { chat -> chat?.let { listOf(it.teamId, it.sessionId, it.title, it.botId) + it.connectorKeys } ?: emptyList() },
    restore = { values -> if (values.size < 4) null else OnboardingBotChat(values[0], values[1], values[2], values[3], values.drop(4)) },
)

/** Home without a network read: the entry off, a server with no free computer, a settled account, or one with a workspace last launch. */
private fun knownPhase(context: Context, account: String, token: String): EntryPhase? {
    if (token.isEmpty()) return EntryPhase.Home
    val switch = MobileOnboardingSwitch
    val settled = MobileOnboardingGate.Settled.preferences(context)
    val known = MobileOnboardingGate.known(
        enabled = switch.enabled,
        origin = BackendOrigin.forToken(token),
        anyServer = switch.anyServer,
        settled = settled.contains(account),
        claiming = settled.isClaiming(account),
        launchCached = switch.enabled && LaunchLists.preferences(context).read(token) != null,
    ) ?: return null
    if (known.settle) settled.settle(account)
    return EntryPhase.Home
}

/** Short timeouts: an existing account waits on this once, and a slow answer goes Home. */
private suspend fun check(context: Context, account: String, token: String, currentToken: () -> String?): EntryPhase {
    val decision = coroutineScope {
        val teams = async { orNull { NuphosApi.onboardingTeams(token, timeoutSeconds = 10) } }
        val invitations = async { orNull { NuphosApi.pendingInvitations(token, timeoutSeconds = 10) } }
        val claiming = MobileOnboardingGate.Settled.preferences(context).isClaiming(account)
        val claimed = if (claiming) teams.await()?.let(MobileOnboardingGate::claimedTeam) else null
        val hasBot = claimed?.let { team ->
            orNull { NuphosApi.conversations(token, team.id, limit = 1, bots = true, timeoutSeconds = 10).conversations.isNotEmpty() }
        }
        MobileOnboardingGate.decide(teams.await(), invitations.await(), claiming, hasBot)
    }
    if (currentToken() != token) return EntryPhase.Home
    return when (decision) {
        MobileOnboardingGate.Decision.Onboard -> EntryPhase.Onboarding
        MobileOnboardingGate.Decision.Resume -> EntryPhase.Resuming
        is MobileOnboardingGate.Decision.Home -> {
            if (decision.settle) MobileOnboardingGate.Settled.preferences(context).settle(account)
            EntryPhase.Home
        }
    }
}

private suspend fun <T> orNull(read: suspend () -> T): T? = try {
    read()
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (_: Exception) {
    null
}

@Composable
private fun MoreMenu(onSignOut: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        ai.nuphos.android.ui.components.NuphosMoreButton(onClick = { open = true }, contentDescription = stringResource(R.string.onboarding_more),
            modifier = Modifier.testTag("onboarding.more"))
        NuphosMenu(expanded = open, onDismissRequest = { open = false }) {
            // Back to sign-in, where another account can be used: not destructive, so not red.
            NuphosMenuItem(
                text = stringResource(R.string.onboarding_switch_account),
                leadingIcon = { Icon(Icons.AutoMirrored.Outlined.Logout, contentDescription = null, tint = it) },
                onClick = { open = false; onSignOut() },
            )
            NuphosMenuDivider()
            // The menu's quiet footer, for support.
            Text(stringResource(R.string.onboarding_version, "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})"),
                style = ai.nuphos.android.ui.theme.IosText.caption, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
        }
    }
}
