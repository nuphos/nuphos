package ai.nuphos.android.ui.onboarding

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosTonalButton
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.R
import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.AgentRuntimeApi
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.RuntimeDevice
import ai.nuphos.android.data.RuntimeTransport
import ai.nuphos.android.model.RuntimeIdentity
import ai.nuphos.android.session.NewRuntime
import ai.nuphos.android.session.NewRuntimeStore
import ai.nuphos.android.session.OnboardingEvents.Reason
import ai.nuphos.android.session.RuntimeSelections
import ai.nuphos.android.session.RuntimeSetupStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.agent.RuntimeSetupSheet
import ai.nuphos.android.ui.components.RuntimeMark
import ai.nuphos.android.ui.theme.IosColor
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The providers whose sign-in works on a phone, in the order of the supported-runtimes docs (#7651).
 * Claude leads. The same list and order as iOS.
 */
internal object OnboardingAi {
    /**
     * Hidden from the list until their sign-in works from a phone. Their renderers, strings and tests stay;
     * removing a provider from this set is all it takes to list it again.
     */
    val hiddenOnMobile = setOf("hermes", "pi", "cursor", "dsh", "minimax", "copilot", "omp")

    val providers = NewRuntime.providers - "opencode" - hiddenOnMobile

    /** What a ChatGPT workspace admin needs to be told, and the page a user turns the switch on. */
    const val CHATGPT_SETTINGS_URL = "https://chatgpt.com/#settings/Security"

    /**
     * A runtime of a listed provider already signed in on the Box. OpenCode is not listed: the free one
     * that ships on every Box signs in without a subscription, so it could never be a connection.
     */
    fun connected(runtimes: List<AgentRuntime>, deviceId: String): AgentRuntime? =
        runtimes.firstOrNull { it.isConnectionOn(deviceId) }

    /** Every listed provider with a signed-in runtime on the Box, for the list's Connected marker. */
    fun connectedProviders(runtimes: List<AgentRuntime>, deviceId: String): Set<String> =
        runtimes.filter { it.isConnectionOn(deviceId) }.map { it.provider }.toSet()

    private fun AgentRuntime.isConnectionOn(deviceId: String) = provider in providers && local?.deviceId == deviceId &&
        signedIn == true && status == "active" && !deleting

    /** The vendor plan each provider needs, as the string the row shows. */
    fun plan(provider: String): Int = when (provider) {
        "codex" -> R.string.onboarding_ai_plan_codex
        "claude-code" -> R.string.onboarding_ai_plan_claude
        "grok" -> R.string.onboarding_ai_plan_grok
        "antigravity" -> R.string.onboarding_ai_plan_antigravity
        "hermes" -> R.string.onboarding_ai_plan_hermes
        "dsh" -> R.string.onboarding_ai_plan_dsh
        "pi" -> R.string.onboarding_ai_plan_pi
        "cursor" -> R.string.onboarding_ai_plan_cursor
        "codebuddy" -> R.string.onboarding_ai_plan_codebuddy
        "copilot" -> R.string.onboarding_ai_plan_copilot
        "omp" -> R.string.onboarding_ai_plan_omp
        else -> R.string.onboarding_ai_plan_minimax
    }
}

private enum class AiStage { List, NoSubscription, ChatGptGuide }

/**
 * Connects an AI subscription on the claimed Box, as iOS: required, with no skip. Someone without a
 * subscription completes the step with the free computer itself, whose OpenCode ([box]) needs no sign-in.
 * A provider's sign-in is the one Runtimes already has ([RuntimeSetupSheet]) on a new runtime added to
 * the Box. [onConnected] receives the runtime that completed the step, which the first Bot then uses.
 * [onFailure] hears why the Box could not take a subscription, when the page says so, and why a provider's
 * sign-in failed: [Reason.Other] when the provider ended it.
 */
@Composable
internal fun ConnectAiPage(
    token: String,
    teamId: String,
    box: AgentRuntime,
    onLeave: () -> Unit,
    onFailure: (Reason) -> Unit = {},
    onConnected: (AgentRuntime) -> Unit,
) {
    val auth = LocalAuthSession.current
    val account = auth.user?.id ?: return
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val uri = LocalUriHandler.current
    val api = remember(token, teamId) { AgentRuntimeApi(token, teamId) }
    val deviceId = box.local?.deviceId
    var stage by rememberSaveable { mutableStateOf(AiStage.List) }
    var runtimes by remember { mutableStateOf<List<AgentRuntime>>(emptyList()) }
    var device by remember { mutableStateOf<RuntimeDevice?>(null) }
    var loaded by remember { mutableStateOf(false) }
    var provider by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableStateOf(0) }
    var already by remember { mutableStateOf<AgentRuntime?>(null) }
    // Why the Box cannot take a runtime after a bounded wait; null while it is still loading or fine.
    var problem by remember { mutableStateOf<Int?>(null) }
    var retry by remember { mutableStateOf(0) }
    var chatGptGuideSeen by rememberSaveable { mutableStateOf(false) }
    val expired = remember { { auth.signOut(NuphosApi.Failure.Unauthorized.message) } }

    suspend fun reload() {
        runtimes = api.catalog()
        device = api.devices(metrics = false).firstOrNull { it.id == deviceId }
    }
    LaunchedEffect(api, retry) {
        var misses = 0
        while (true) {
            var why = R.string.onboarding_ai_error_not_ready
            var reason = Reason.NoComputer
            try {
                reload()
                if (device?.canAddRuntime == true) break
            } catch (e: CancellationException) {
                throw e
            } catch (e: NuphosApi.Failure.Unauthorized) {
                onFailure(Reason.Unauthorized)
                expired(); return@LaunchedEffect
            } catch (e: Exception) {
                why = R.string.onboarding_ai_error_unreachable
                reason = Reason.of(e)
            }
            // About 15 seconds of trying, then say why instead of spinning; keep trying quietly.
            if (++misses >= 5) {
                if (problem == null) onFailure(reason)
                problem = why
            }
            delay(3000)
        }
        problem = null
        loaded = true
        // Came back after connecting before: show it once, as the design's "already connected" page.
        if (deviceId != null) already = OnboardingAi.connected(runtimes, deviceId)
    }

    BackHandler(enabled = true) {
        if (stage != AiStage.List && provider == null) stage = AiStage.List
        else if (!loaded && problem != null) onLeave()
    }

    Column(Modifier.fillMaxSize().background(TourColors.canvas).testTag("onboarding.ai")) {
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
            Column(Modifier.widthIn(max = 480.dp).fillMaxWidth().padding(horizontal = 24.dp, vertical = 16.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp)) {
                val current = already
                val adminNote = stringResource(R.string.onboarding_ai_gpt_admin_note)
                when {
                    current != null && stage == AiStage.List -> Connected(current,
                        onContinue = { onConnected(current) },
                        onAnother = { already = null })
                    stage == AiStage.NoSubscription -> NoSubscription(
                        onFree = { onConnected(box) },
                        onBack = { stage = AiStage.List })
                    stage == AiStage.ChatGptGuide -> ChatGptGuide(
                        onOpen = { uri.openUri(OnboardingAi.CHATGPT_SETTINGS_URL) },
                        onCopyNote = {
                            (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager)
                                .setPrimaryClip(ClipData.newPlainText("note", adminNote))
                        },
                        onReady = { chatGptGuideSeen = true; stage = AiStage.List; attempt++; provider = "codex" },
                        onBack = { stage = AiStage.List })
                    else -> {
                        TourHeader(stringResource(R.string.onboarding_ai_title), stringResource(R.string.onboarding_ai_detail))
                        Spacer(Modifier.size(4.dp))
                        val why = problem
                        if (!loaded && why != null) Problem(why, onRetry = { problem = null; retry++ }, onLeave = onLeave)
                        else if (!loaded) Row(Modifier.fillMaxWidth().padding(vertical = 16.dp), horizontalArrangement = Arrangement.Center) {
                            NuphosSpinner(Modifier.size(22.dp))
                        }
                        val signedInHere = if (deviceId != null) OnboardingAi.connectedProviders(runtimes, deviceId) else emptySet()
                        OnboardingAi.providers.forEach { id ->
                            ProviderRow(id, enabled = loaded && provider == null, connected = id in signedInHere) {
                                if (id == "codex" && !chatGptGuideSeen) stage = AiStage.ChatGptGuide
                                else { attempt++; provider = id }
                            }
                        }
                        NuphosTextButton(onClick = { stage = AiStage.NoSubscription }, modifier = Modifier.fillMaxWidth().testTag("onboarding.ai.none")) {
                            Text(stringResource(R.string.onboarding_ai_none), color = TourColors.muted, fontSize = 15.sp)
                        }
                    }
                }
            }
        }
    }

    val dev = device
    val chosen = provider
    if (chosen != null && dev != null) key(chosen, attempt) {
        val holder = remember { arrayOfNulls<NewRuntimeStore>(1) }
        val creation = remember {
            NewRuntimeStore(api, scope, dev, { runtimes.filter { it.local?.deviceId == dev.id } }, { true }, expired, finished = {
                // `complete` is only reached once the sheet confirmed the sign-in, so keep that result as is.
                val made = holder[0]?.runtime
                provider = null
                if (made != null) onConnected(made.copy(signedIn = true))
            }, createFailed = { onFailure(Reason.of(it)) }).also { holder[0] = it }
        }
        LaunchedEffect(creation) {
            creation.choose(chosen)
            if (creation.runtime == null) creation.create()
        }
        val runtime = creation.runtime
        if (runtime == null) PreparingOverlay(error = creation.error, busy = creation.busy,
            onRetry = { creation.create() }, onBack = { creation.cancel(); if (creation.error != null) provider = null })
        else key(runtime.id) {
            val selection = remember { RuntimeSelections.Selection(account, teamId).also { s ->
                s.saveCatalog(runtimes.filter { it.local?.deviceId == dev.id }.let { rows -> if (rows.none { it.id == runtime.id }) rows + runtime else rows })
            } }
            val transport = remember { object : RuntimeTransport by api {
                override suspend fun catalog(): List<AgentRuntime> {
                    val rows = api.catalog()
                    return if (rows.none { it.id == runtime.id }) rows + runtime else rows
                }
            } }
            val setup = remember { RuntimeSetupStore(transport, scope, { true }, { false }, selection, expired,
                loginAllowed = { row -> row.local?.deviceId == dev.id && dev.canAddRuntime }, useSelectedRuntime = false,
                signInFailed = { error -> onFailure(if (error == null) Reason.Other else Reason.of(error)) }) }
            DisposableEffect(setup) { onDispose { setup.close(); selection.invalidate() } }
            RuntimeSetupSheet(setup, onDismiss = creation::cancel, initialManaging = true, initialSignInRuntimeId = runtime.id,
                inventoryMode = true, devices = listOf(dev), dismissEnabled = !creation.busy, externalError = creation.error,
                onConnected = creation::complete, computer = api)
        }
    }
}

@Composable
private fun Problem(message: Int, onRetry: () -> Unit, onLeave: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(vertical = 12.dp).testTag("onboarding.ai.problem"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(message), color = TourColors.heading, fontSize = 15.sp)
        NuphosTextButton(onClick = onRetry, modifier = Modifier.fillMaxWidth().testTag("onboarding.ai.retry")) { Text(stringResource(R.string.onboarding_ai_retry)) }
        NuphosTextButton(onClick = onLeave, modifier = Modifier.fillMaxWidth().testTag("onboarding.ai.leave")) {
            Text(stringResource(R.string.onboarding_ai_leave), color = TourColors.muted)
        }
    }
}

@Composable
private fun ProviderRow(provider: String, enabled: Boolean, connected: Boolean = false, onClick: () -> Unit) {
    val base = if (provider == "codex") stringResource(R.string.onboarding_ai_name_codex) else RuntimeIdentity.name(provider)
    val name = if (provider in NewRuntime.previews) stringResource(R.string.new_runtime_preview, base) else base
    Surface(onClick = onClick, enabled = enabled, shape = RoundedCornerShape(14.dp), color = TourColors.surface,
        modifier = Modifier.fillMaxWidth().heightIn(min = 64.dp).testTag("onboarding.ai.provider.$provider")) {
        Row(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            RuntimeMark(provider, 32.dp)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(name, color = TourColors.heading, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                Text(stringResource(OnboardingAi.plan(provider)), color = TourColors.muted, fontSize = 13.sp)
            }
            val green = IosColor.success
            if (connected) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp),
                modifier = Modifier.testTag("onboarding.ai.provider.$provider.connected")) {
                Icon(Icons.Filled.CheckCircle, null, Modifier.size(18.dp), tint = green)
                Text(stringResource(R.string.agent_signin_connected), color = green, fontSize = 13.sp, fontWeight = FontWeight.Medium)
            }
        }
    }
}

@Composable
private fun Connected(runtime: AgentRuntime, onContinue: () -> Unit, onAnother: () -> Unit) {
    val name = if (runtime.provider == "codex") stringResource(R.string.onboarding_ai_name_codex) else RuntimeIdentity.name(runtime.provider)
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(16.dp), modifier = Modifier.testTag("onboarding.ai.connected")) {
        Spacer(Modifier.size(24.dp))
        RuntimeMark(runtime.provider, 64.dp)
        TourHeader(stringResource(R.string.onboarding_ai_connected_title, name), stringResource(R.string.onboarding_ai_connected_detail))
        PrimaryButton(stringResource(R.string.onboarding_ai_continue), onContinue, Modifier.testTag("onboarding.ai.continue"))
        NuphosTextButton(onClick = onAnother) { Text(stringResource(R.string.onboarding_ai_connect_another), color = TourColors.muted) }
    }
}

/** The way on without a subscription. No link to a provider: Google Play's Payments policy. */
@Composable
private fun NoSubscription(onFree: () -> Unit, onBack: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(16.dp), modifier = Modifier.testTag("onboarding.ai.nosub")) {
        TourHeader(stringResource(R.string.onboarding_ai_nosub_title), stringResource(R.string.onboarding_ai_nosub_detail))
        Spacer(Modifier.size(4.dp))
        PrimaryButton(stringResource(R.string.onboarding_ai_nosub_free), onFree, Modifier.testTag("onboarding.ai.nosub.free"))
        NuphosTextButton(onClick = onBack, modifier = Modifier.fillMaxWidth().testTag("onboarding.ai.nosub.back")) {
            Text(stringResource(R.string.onboarding_ai_nosub_back), color = TourColors.muted)
        }
    }
}

@Composable
private fun ChatGptGuide(onOpen: () -> Unit, onCopyNote: () -> Unit, onReady: () -> Unit, onBack: () -> Unit) {
    var copied by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(14.dp), modifier = Modifier.testTag("onboarding.ai.guide")) {
        TourHeader(stringResource(R.string.onboarding_ai_gpt_title), stringResource(R.string.onboarding_ai_gpt_detail))
        listOf(R.string.onboarding_ai_gpt_step1, R.string.onboarding_ai_gpt_step2, R.string.onboarding_ai_gpt_step3).forEachIndexed { index, text ->
            Surface(shape = RoundedCornerShape(12.dp), color = TourColors.surface, modifier = Modifier.fillMaxWidth()) {
                Row(Modifier.padding(14.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
                    Text("${index + 1}", color = TourColors.heading, fontSize = 17.sp, fontWeight = FontWeight.Bold)
                    Text(stringResource(text), color = TourColors.body, fontSize = 15.sp, lineHeight = 21.sp)
                }
            }
        }
        Surface(shape = RoundedCornerShape(12.dp), color = TourColors.sunken, modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(stringResource(R.string.onboarding_ai_gpt_admin), color = TourColors.body, fontSize = 14.sp, lineHeight = 20.sp)
                NuphosTextButton(onClick = { onCopyNote(); copied = true }) {
                    Text(stringResource(if (copied) R.string.onboarding_ai_gpt_admin_copied else R.string.onboarding_ai_gpt_admin_copy), color = TourColors.heading)
                }
            }
        }
        NuphosTonalButton(onClick = onOpen, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text(stringResource(R.string.onboarding_ai_gpt_open)) }
        PrimaryButton(stringResource(R.string.onboarding_ai_gpt_ready), onReady, Modifier.testTag("onboarding.ai.guide.ready"))
        NuphosTextButton(onClick = onBack, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.onboarding_ai_nosub_back), color = TourColors.muted) }
    }
}

/** Shown while the new runtime is being added to the Box, before its sign-in can start. */
@Composable
private fun PreparingOverlay(error: String?, busy: Boolean, onRetry: () -> Unit, onBack: () -> Unit) {
    Column(Modifier.fillMaxSize().background(TourColors.canvas).padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center) {
        if (error == null || busy) {
            NuphosSpinner(Modifier.size(28.dp))
            Spacer(Modifier.size(14.dp))
            Text(stringResource(R.string.onboarding_ai_preparing), color = TourColors.body, fontSize = 15.sp)
        } else {
            Text(error, color = MaterialTheme.colorScheme.error, fontSize = 15.sp)
            Spacer(Modifier.size(14.dp))
            PrimaryButton(stringResource(R.string.onboarding_ai_retry), onRetry)
            NuphosTextButton(onClick = onBack) { Text(stringResource(R.string.onboarding_ai_nosub_back), color = TourColors.muted) }
        }
    }
}
