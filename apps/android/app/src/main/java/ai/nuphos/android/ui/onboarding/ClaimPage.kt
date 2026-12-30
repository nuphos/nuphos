package ai.nuphos.android.ui.onboarding

import ai.nuphos.android.ui.components.NuphosSpinner
import android.os.SystemClock
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyHorizontalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import ai.nuphos.android.R
import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.AgentRuntimeApi
import ai.nuphos.android.data.BotActions
import ai.nuphos.android.data.NubieOnboardingImport
import ai.nuphos.android.data.OnboardingBotChat
import ai.nuphos.android.data.OnboardingLanguage
import ai.nuphos.android.data.WorkspaceApi
import ai.nuphos.android.model.BotAvatars
import ai.nuphos.android.model.Team
import ai.nuphos.android.model.Words
import ai.nuphos.android.session.FreeComputerClaim
import ai.nuphos.android.session.MobileOnboardingGate
import ai.nuphos.android.session.MobileOnboardingSwitch
import ai.nuphos.android.session.OnboardingEvents
import ai.nuphos.android.session.OnboardingEvents.Reason
import ai.nuphos.android.session.OnboardingEvents.Step
import ai.nuphos.android.session.TourToolPicks
import ai.nuphos.android.ui.components.BotFace
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** iOS `deskTurn`: the box turns toward the viewer. */
private val deskTurn = TourMotion.Timing(0.92, CubicBezierEasing(0.65f, 0f, 0.35f, 1f))

private const val STICKER = 42
private const val FACE = 104

/** "09-frida" is Frida; "01-vermeer-girl" is Vermeer Girl. As iOS `ClaimFlow.defaultName`. */
internal fun defaultBotName(face: String): String {
    val small = setOf("of", "the", "with", "an", "a")
    return face.split("-").drop(1).mapIndexed { index, word ->
        if (index > 0 && word in small) word else word.replaceFirstChar { it.uppercase() }
    }.joinToString(" ")
}

private class ClaimFailure : Exception() {
    override val message: String get() = Words(R.string.onboarding_claim_failed)
}

private fun lerp(a: Float, b: Float, t: Float) = a + (b - a) * t

/**
 * Claiming the computer, then naming the first Bot, on one screen so nothing jumps, as iOS
 * `ClaimFlow`: the box waits seen from above, and on Claim turns toward the user in place and
 * starts. The start takes at least fourteen seconds even when the computer is ready sooner;
 * meanwhile the user picks a face for their first Bot, which lands on the box's front as a sticker.
 * On Continue the faces stay where they are, the box fades, and the sticker moves up to be the Bot's
 * face above its name. With no [token] this stays a preview. With one it claims the account's free
 * computer: the first owned workspace, or "My workspace" when it has none, then the OpenCode runtime
 * on the Box that workspace starts.
 *
 * [startClaimed]: the page was claimed before (the Activity was recreated, or the app was closed before the first Bot), so it claims again at once.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ClaimPage(
    animate: Boolean,
    token: String?,
    toolPicks: String,
    startClaimed: Boolean,
    onClaimed: () -> Unit,
    skip: () -> Unit,
    onFinish: () -> Unit,
    onOpenBot: (OnboardingBotChat) -> Unit,
    events: OnboardingEvents? = null,
) {
    fun m(motion: TourMotion) = if (animate) motion else TourMotion.None
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    val fieldFocus = remember { FocusRequester() }
    val language = OnboardingLanguage.code(LocalConfiguration.current.locales[0])
    val claimedAtStart = remember { startClaimed }

    var face by remember { mutableStateOf("") }
    var displayedSticker by remember { mutableStateOf("") }
    var shown by remember { mutableStateOf(false) }
    var offered by remember { mutableStateOf(false) }
    var claimed by remember { mutableStateOf(false) }
    var turn by remember { mutableFloatStateOf(0f) }
    var starting by remember { mutableStateOf(false) }
    var checked by remember { mutableIntStateOf(0) }
    var pulse by remember { mutableStateOf(false) }
    var ready by remember { mutableStateOf(false) }
    var naming by remember { mutableStateOf(false) }
    var created by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    var teamId by remember { mutableStateOf<String?>(null) }
    var runtime by remember { mutableStateOf<AgentRuntime?>(null) }
    var animationDone by remember { mutableStateOf(false) }
    var claimError by remember { mutableStateOf<String?>(null) }
    // The computer is still starting a minute in: Continue goes into the app while it keeps starting.
    var slow by remember { mutableStateOf(false) }
    var createError by remember { mutableStateOf<String?>(null) }
    var creating by remember { mutableStateOf(false) }
    var slapped by remember { mutableStateOf(true) }
    var peel by remember { mutableFloatStateOf(0f) }
    var leaving by remember { mutableStateOf(false) }
    var showInfo by remember { mutableStateOf(false) }
    // The AI subscription connected after the computer is ready (#7651); the first Bot runs on its runtime.
    var connectingAi by remember { mutableStateOf(false) }
    var aiRuntime by remember { mutableStateOf<AgentRuntime?>(null) }
    val jobs = remember { arrayOfNulls<Job>(2) } // provisioning, picking
    // The faces the workspace can pick, read once it is known; null, before then or with no account, lists every bundled face.
    var pickable by remember { mutableStateOf<Set<String>?>(null) }
    // Read when used, as selectedAvatar(), so provisioning sees the list it has just read.
    fun shownFaces() = BotAvatars.offered(pickable)

    // The animation each kind of change is made with, as iOS's `withAnimation` and `.animation(_:value:)`.
    var phase by remember { mutableStateOf<TourMotion>(TourMotion.None) }
    var shownMotion by remember { mutableStateOf<TourMotion>(TourMotion.None) }
    var turnMotion by remember { mutableStateOf<TourMotion>(TourMotion.None) }
    var lightMotion by remember { mutableStateOf<TourMotion>(TourMotion.None) }
    var namingMotion by remember { mutableStateOf<TourMotion>(TourMotion.None) }
    var stickerMotion by remember { mutableStateOf<TourMotion>(TourMotion.None) }

    // Read when used, so a callback from an earlier composition still sees the face picked since.
    // No face, when the workspace can pick none or its list couldn't be read: the Bot keeps the one it is given.
    fun selectedAvatar(): String? = face.ifEmpty { null }
    fun suggestedName() = defaultBotName(face.ifEmpty { "14-napoleon" })

    fun pick(newFace: String) {
        if (newFace == face) return
        jobs[1]?.cancel()
        face = newFace
        if (naming) return
        jobs[1] = scope.launch {
            // All the way off first, then it fades.
            if (displayedSticker.isNotEmpty() && slapped) {
                stickerMotion = m(TourMotion.easeInOut(0.6)); peel = 1.67f
                delay(600)
                stickerMotion = m(TourMotion.easeOut(0.25)); leaving = true
                delay(250)
            }
            stickerMotion = TourMotion.None
            leaving = false; slapped = false; peel = 0.35f; displayedSticker = newFace
            // Let the still change land before smoothing the new one down.
            withFrameNanos {}
            withFrameNanos {}
            stickerMotion = m(TourMotion.easeInOut(0.6)); slapped = true; peel = 0f
        }
    }

    fun becomeReady() {
        // iOS's `.animation(_:value: ready)` makes this easeInOut 0.3.
        phase = m(TourMotion.easeInOut(0.3)); lightMotion = phase
        ready = true
        if (face.isEmpty()) BotAvatars.draw(pickable)?.let { pick(it) }
    }

    /** The animation still takes about fourteen seconds. Ready waits for both that and the computer. */
    fun revealIfReady() {
        if (!animationDone || runtime == null || claimError != null || ready) return
        becomeReady()
    }

    fun createBot() {
        focus.clearFocus()
        val input = name.trim()
        val title = input.ifEmpty { suggestedName() }
        if (token == null) {
            phase = m(TourMotion.easeInOut(0.35))
            name = title; created = true
            return
        }
        val team = teamId
        val runtimeNow = aiRuntime ?: runtime
        if (creating || created || team == null || runtimeNow == null) return
        val avatar = selectedAvatar()
        creating = true
        createError = null
        scope.launch {
            try {
                val template = withContext(Dispatchers.IO) { context.assets.open("NubieOnboarding.json").bufferedReader().use { it.readText() } }
                val target = NubieOnboardingImport.run(token, team, runtimeNow, title, avatar, language, template, TourToolPicks.keys(toolPicks))
                events?.completed(Step.CreateBot)
                events?.finished()
                onOpenBot(target)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                createError = e.message ?: Words(R.string.onboarding_claim_nubie_failed)
                events?.failed(Step.CreateBot, Reason.of(e))
            } finally {
                creating = false
            }
        }
    }

    // Skip never creates a workspace or a Bot.
    fun leave(step: Step = if (naming) Step.CreateBot else Step.Claim) {
        events?.skipped(step)
        jobs[0]?.cancel()
        skip()
    }

    fun beginNaming() {
        events?.viewed(Step.CreateBot)
        jobs[1]?.cancel()
        val spring = m(TourMotion.Spring(0.55, 0.82))
        stickerMotion = spring; namingMotion = spring; phase = spring
        leaving = false; slapped = true; peel = 0f; naming = true
    }

    fun primaryAction() {
        when {
            created -> onFinish()
            naming -> createBot()
            claimed -> {
                if (claimError != null) return
                // Still starting: into the app, and the computer keeps starting there.
                if (slow && !ready) { leave(); return }
                events?.completed(Step.Claim)
                // The AI step is required before naming: a subscription, or the free computer's own OpenCode.
                if (token != null && teamId != null && runtime != null && aiRuntime == null) {
                    events?.viewed(Step.ConnectAi)
                    connectingAi = true
                    return
                }
                beginNaming()
            }
            else -> claim(
                token, scope, jobs, m(TourMotion.easeInOut(0.3)), animate,
                onStart = {
                    claimed = true; onClaimed()
                    face = ""; displayedSticker = ""; name = ""; claimError = null
                },
                setPhase = { phase = it },
                setTurn = { turnMotion = it; turn = 1f },
                setStarting = { lightMotion = it; phase = it; starting = true },
                setChecked = { phase = it; checked += 1 },
                finish = {
                    if (token == null) becomeReady() else { animationDone = true; revealIfReady() }
                },
                provision = { tokenValue ->
                    try {
                        val team = resolveTeam(tokenValue)
                        teamId = team.id
                        // Read again rather than offer every face, which may hold one the backend refuses; still unread, none is offered.
                        pickable = BotActions.pickableFaces(tokenValue, team.id, attempts = 3) ?: emptySet()
                        // A face picked while the list was read may be one the workspace can't pick, and the backend would refuse it.
                        if (face.isNotEmpty() && face !in shownFaces()) {
                            val drawn = BotAvatars.draw(pickable)
                            if (drawn != null) pick(drawn) else { jobs[1]?.cancel(); face = ""; displayedSticker = "" }
                        }
                        runtime = waitForOpenCode(tokenValue, team.id)
                        revealIfReady()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        phase = TourMotion.None
                        claimError = e.message ?: Words(R.string.onboarding_claim_failed)
                        events?.failed(Step.Claim, if (e is ClaimFailure) Reason.NoComputer else Reason.of(e))
                    }
                },
                walk = { walkAfterClaim(token, it, { primaryAction() }, { fieldFocus.requestFocus() }) },
            )
        }
    }

    LaunchedEffect(Unit) {
        play(animate, listOf(
            TourStep(0.2, TourMotion.Spring(0.6, 0.75)) { shown = true },
            TourStep(0.5, null) {},
        ), motion = { shownMotion = it; phase = it }) { offered = true }
        if (claimedAtStart) primaryAction()
    }

    // A Box can stay listed as starting for good, which never fails the claim: a minute in,
    // Continue goes into the app instead of leaving the page waiting on it.
    LaunchedEffect(starting) {
        if (!starting || token == null) return@LaunchedEffect
        delay(FreeComputerClaim.SLOW_AFTER_MS)
        if (ready || claimError != null) return@LaunchedEffect
        // iOS's `.animation(_:value: slow)`.
        phase = m(TourMotion.easeInOut(0.3))
        slow = true
    }

    LaunchedEffect(starting && !ready && claimError == null) {
        if (!starting || ready || claimError != null || !animate) return@LaunchedEffect
        while (!ready && claimError == null) {
            lightMotion = TourMotion.easeInOut(0.6)
            pulse = !pulse
            delay(600)
        }
    }

    val shownP by animateFloatAsState(if (shown) 1f else 0f, shownMotion.spec(), label = "claim-shown")
    val turnP by animateFloatAsState(turn, turnMotion.spec(), label = "claim-turn")
    val lightP by animateFloatAsState(if (ready) 1f else if (starting) (if (pulse) 1f else 0.15f) else 0f, lightMotion.spec(), label = "claim-light")
    val namingP by animateFloatAsState(if (naming) 1f else 0f, namingMotion.spec(), label = "claim-naming")
    val slappedP by animateFloatAsState(if (slapped) 1f else 0f, stickerMotion.spec(), label = "claim-slapped")
    val leavingP by animateFloatAsState(if (leaving) 1f else 0f, stickerMotion.spec(), label = "claim-leaving")
    val peelP by animateFloatAsState(peel, stickerMotion.spec(), label = "claim-peel")
    val pickerP by animateFloatAsState(if (starting && !created) 1f else 0f,
        TourMotion.easeInOut(if (created) 0.35 else 0.3).let { if (animate) it else TourMotion.None }.spec(), label = "claim-picker")
    val skipShown = FreeComputerClaim.canSkip(claimed = claimed, claimFailed = claimError != null, createFailed = createError != null)

    val title = when {
        created -> stringResource(R.string.onboarding_claim_title_created, name)
        naming -> stringResource(R.string.onboarding_claim_title_naming)
        ready -> stringResource(R.string.onboarding_claim_title_ready)
        starting -> stringResource(R.string.onboarding_claim_title_starting)
        claimed -> stringResource(R.string.onboarding_claim_title_claimed)
        else -> stringResource(R.string.onboarding_claim_title_offer)
    }
    val detail = stringResource(when {
        created -> R.string.onboarding_claim_detail_created
        naming -> R.string.onboarding_claim_detail_naming
        ready -> R.string.onboarding_claim_detail_ready
        slow && claimError == null -> R.string.onboarding_claim_detail_slow
        starting -> R.string.onboarding_claim_detail_starting
        claimed -> R.string.onboarding_claim_detail_claimed
        else -> R.string.onboarding_claim_detail_offer
    })
    val revealed = if (claimed) ready || claimError != null || slow else offered
    val actionError = createError ?: claimError?.takeIf { !starting && !ready }

    val nameField = @Composable { modifier: Modifier ->
        val label = stringResource(R.string.onboarding_claim_name_label)
        val hint = stringResource(R.string.onboarding_claim_name_field)
        BasicTextField(
            value = name,
            onValueChange = { name = it },
            enabled = !(created || creating),
            singleLine = true,
            textStyle = TextStyle(color = TourColors.heading, fontSize = 20.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center),
            cursorBrush = SolidColor(TourColors.heading),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { focus.clearFocus() }),
            modifier = modifier.size(240.dp, 48.dp).focusRequester(fieldFocus).testTag("onboarding.claim.name")
                .semantics { contentDescription = "$label, $hint" },
            decorationBox = { inner ->
                Box(Modifier.fillMaxSize().background(TourColors.surface, CircleShape)
                    .border(1.dp, TourColors.muted.copy(alpha = 0.2f), CircleShape).padding(horizontal = 16.dp),
                    contentAlignment = Alignment.Center) {
                    if (name.isEmpty()) Text(suggestedName(), color = TourColors.muted, fontSize = 20.sp, fontWeight = FontWeight.SemiBold,
                        textAlign = TextAlign.Center, maxLines = 1)
                    inner()
                }
            },
        )
    }

    // The box with its label, or, once naming, the Bot's face over its name. The sticker is one
    // view throughout, so it travels from the box to the face.
    val stage = @Composable { width: Dp, side: Dp ->
        val geometry = BoxGeometry(side.value.toDouble(), 1.0)
        val height = geometry.frameHeight.dp + 38.dp
        val boxLeft = (width.value - geometry.frameWidth.toFloat()) / 2
        val spot = geometry.frontPoint(0.8, 0.5)
        val density = LocalDensity.current
        Box(Modifier.size(width, height)) {
            Column(
                Modifier.align(Alignment.TopCenter).graphicsLayer {
                    alpha = (1 - namingP) * shownP
                    scaleX = lerp(1f, 0.9f, namingP); scaleY = scaleX
                    translationY = (1 - shownP) * -24.dp.toPx()
                },
                verticalArrangement = Arrangement.spacedBy(10.dp), horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                val computer = stringResource(R.string.onboarding_claim_computer)
                OnboardingBox(turnP, lightP, side, Modifier.semantics { contentDescription = computer })
                PoweredBy { showInfo = true }
            }
            if (naming) {
                nameField(Modifier.align(Alignment.TopCenter).padding(top = (FACE + 40).dp).graphicsLayer {
                    alpha = namingP; scaleX = lerp(0.92f, 1f, namingP); scaleY = scaleX
                })
            }
            val asset = if (naming) face else displayedSticker
            if (BotAvatars.named(asset) != null && turn > 0.99f) {
                val x = lerp(boxLeft + spot.x, width.value / 2, namingP)
                val y = lerp(spot.y, FACE / 2f + 16, namingP)
                val faceLabel = stringResource(R.string.onboarding_claim_face)
                Box(
                    Modifier.offset { with(density) { IntOffset(((x - FACE / 2f).dp).roundToPx(), ((y - FACE / 2f).dp).roundToPx()) } }
                        .size(FACE.dp)
                        .graphicsLayer {
                            rotationZ = lerp(-6f, 0f, namingP)
                            scaleX = lerp(1.6f, 1f, slappedP); scaleY = scaleX
                            alpha = (slappedP * (1 - leavingP)).coerceIn(0f, 1f)
                        }
                        .semantics(mergeDescendants = true) { contentDescription = faceLabel },
                    contentAlignment = Alignment.Center,
                ) {
                    // On the way up the sticker quietly becomes the face itself, drawn at its full
                    // size so it stays sharp; the sticker is only for the box.
                    PeelSticker("$asset.svg", STICKER.dp, peelP, Modifier.graphicsLayer {
                        scaleX = lerp(1f, FACE.toFloat() / STICKER, namingP); scaleY = scaleX; alpha = 1 - namingP
                    })
                    BotFace("${face.ifEmpty { "09-frida" }}.svg", FACE.dp, Modifier.graphicsLayer {
                        scaleX = lerp(STICKER.toFloat() / FACE, 1f, namingP); scaleY = scaleX; alpha = namingP
                    })
                }
            }
        }
    }

    val picker = @Composable {
        // Sized so the last column on screen is cut in half, which shows the row scrolls.
        LazyHorizontalGrid(
            rows = GridCells.Fixed(2),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
            contentPadding = PaddingValues(horizontal = 24.dp, vertical = 2.dp),
            modifier = Modifier.height(124.dp).bleed(24.dp).testTag("onboarding.claim.faces"),
        ) {
            items(shownFaces(), key = { it }) { file ->
                val on = face == file
                val label = defaultBotName(file)
                Box(
                    Modifier.size(56.dp).clip(CircleShape)
                        .border(if (on) 2.dp else 0.dp, if (on) TourColors.heading else Color.Transparent, CircleShape)
                        .clickable(role = Role.Button, onClick = { pick(file) })
                        .semantics { contentDescription = label; selected = on },
                    contentAlignment = Alignment.Center,
                ) { BotFace("$file.svg", 50.dp) }
            }
        }
    }

    val status = @Composable {
        val failed = claimError != null && !ready
        val color = if (failed) TourColors.attention else TourColors.muted
        // The check shown, or -1 once the start is slow.
        Crossfade(Triple(claimError?.takeIf { !ready }, ready, if (slow) -1 else minOf(checked, 2)), animationSpec = phase.spec(), label = "claim-status") { (error, isReady, step) ->
            Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
                verticalAlignment = Alignment.CenterVertically) {
                when {
                    error != null -> Text(error, color = color, fontSize = 13.sp, lineHeight = 18.sp, textAlign = TextAlign.Center)
                    isReady -> {
                        Icon(Icons.Filled.CheckCircle, contentDescription = null, tint = color, modifier = Modifier.size(16.dp))
                        Text(stringResource(R.string.onboarding_claim_ready), color = color, fontSize = 13.sp, lineHeight = 18.sp)
                    }
                    else -> {
                        NuphosSpinner(color = color, modifier = Modifier.size(14.dp))
                        Text(stringResource(if (step < 0) R.string.onboarding_claim_slow else listOf(R.string.onboarding_claim_check_allocating,
                            R.string.onboarding_claim_check_installing, R.string.onboarding_claim_check_connecting)[step]), color = color, fontSize = 13.sp, lineHeight = 18.sp)
                    }
                }
            }
        }
    }

    val greeting = @Composable {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(stringResource(R.string.onboarding_claim_greeting, name), color = TourColors.heading, fontSize = 15.sp, lineHeight = 20.sp,
                modifier = Modifier.background(TourColors.surface, RoundedCornerShape(18.dp)).padding(horizontal = 14.dp, vertical = 10.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (idea in listOf(R.string.onboarding_claim_idea_inbox, R.string.onboarding_claim_idea_week, R.string.onboarding_claim_idea_meeting)) {
                    Box(Modifier.height(32.dp).background(TourColors.surface, CircleShape)
                        .border(1.dp, TourColors.muted.copy(alpha = 0.2f), CircleShape).padding(horizontal = 10.dp),
                        contentAlignment = Alignment.Center) {
                        Text(stringResource(idea), color = TourColors.heading, fontSize = 13.sp, lineHeight = 18.sp, fontWeight = FontWeight.Medium, maxLines = 1)
                    }
                }
            }
        }
    }

    val art = @Composable { width: Dp, short: Boolean ->
        Column(Modifier.width(width), verticalArrangement = Arrangement.spacedBy(if (short) 12.dp else 18.dp),
            horizontalAlignment = Alignment.CenterHorizontally) {
            stage(width, if (short) 128.dp else 160.dp)
            // On a phone it always takes its room, so nothing above moves when it arrives or
            // leaves. A short screen has no room to spare, so it makes room as the box turns.
            AnimatedVisibility(!short || claimed || created, enter = fadeIn(phase.spec()), exit = fadeOut(phase.spec())) {
                Box(contentAlignment = Alignment.Center) {
                    val usable = starting && !created
                    Column(Modifier.graphicsLayer { alpha = pickerP }.then(if (usable) Modifier else Modifier.blockTouches()),
                        verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        picker()
                        Box(Modifier.graphicsLayer { alpha = 1 - namingP }) { status() }
                    }
                    androidx.compose.animation.AnimatedVisibility(created, enter = fadeIn(phase.spec()) + slideInVertically(phase.spec()) { it }) { greeting() }
                }
            }
        }
    }

    // The same two rows throughout, so nothing above them moves.
    val actions = @Composable {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            if (actionError != null) {
                Text(actionError, color = TourColors.attention, fontSize = 13.sp, lineHeight = 18.sp, textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth().testTag("onboarding.claim.error"))
            }
            PrimaryButton(
                stringResource(when {
                    created -> R.string.onboarding_claim_start_chatting
                    naming -> if (creating) R.string.onboarding_claim_creating else R.string.onboarding_claim_create
                    claimed -> R.string.onboarding_continue
                    else -> R.string.onboarding_claim_claim
                }),
                onClick = { primaryAction() },
                modifier = Modifier.testTag("onboarding.next"),
                enabled = !(creating || (claimError != null && !naming && !created)),
            )
            // The row keeps its room; the button comes and goes in it.
            Box(Modifier.fillMaxWidth().heightIn(min = 44.dp), contentAlignment = Alignment.Center) {
                androidx.compose.animation.AnimatedVisibility(skipShown, enter = fadeIn(phase.spec()), exit = fadeOut(phase.spec())) {
                    Box(
                        Modifier.fillMaxWidth().heightIn(min = 44.dp)
                            .clickable(enabled = skipShown, role = Role.Button, onClick = { leave() })
                            .testTag("onboarding.claim.skip"),
                        contentAlignment = Alignment.Center,
                    ) {
                        // While naming the Bot the computer is already theirs, so leaving is only skipping the Bot.
                        Text(stringResource(if (naming) R.string.onboarding_skip else R.string.onboarding_claim_skip),
                            color = TourColors.muted, fontSize = 15.sp, fontWeight = FontWeight.Medium)
                    }
                }
            }
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        // A folding phone's cover, or landscape: the page drops its spare room to fit.
        val short = maxHeight < 760.dp
        if (maxWidth > maxHeight) {
            val copyWidth = minOf(340.dp, (minOf(maxWidth, 900.dp) - 48.dp - 32.dp) / 2)
            val artWidth = minOf(maxWidth, 900.dp) - 48.dp - 32.dp - copyWidth
            Box(Modifier.fillMaxSize().imePadding()) {
                TourLayout(title, detail, dots = null, revealed = revealed, motion = phase, art = { art(artWidth, short) }, actions = actions)
            }
        } else {
            // Laid out at the full height: the keyboard shrinks the scroll view, not the page, so
            // nothing here moves when it opens, and the buttons stay above it.
            val density = LocalDensity.current
            var footerPx by remember { mutableIntStateOf(0) }
            val pageHeight = maxHeight - with(density) { footerPx.toDp() }
            val artWidth = minOf(maxWidth, 480.dp) - 48.dp
            val sideStatusBar = rememberSideStatusBar()
            Column(Modifier.fillMaxSize().imePadding(), horizontalAlignment = Alignment.CenterHorizontally) {
                Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
                    Column(Modifier.widthIn(max = 480.dp).fillMaxWidth().height(pageHeight).padding(horizontal = 24.dp)) {
                        Crossfade(title to detail, animationSpec = phase.spec(), label = "claim-header",
                            modifier = Modifier.padding(top = if (sideStatusBar) 40.dp else 12.dp).heightIn(min = if (short) 84.dp else 110.dp)) { (t, d) ->
                            TourHeader(t, d)
                        }
                        FitArt(Modifier.weight(1f).fillMaxWidth().padding(vertical = 16.dp).zIndex(1f), edge = 24.dp) { art(artWidth, short) }
                    }
                }
                Box(Modifier.widthIn(max = 480.dp).fillMaxWidth().padding(start = 24.dp, end = 24.dp, bottom = 12.dp)
                    .onSizeChanged { footerPx = it.height + with(density) { 12.dp.roundToPx() } }) {
                    Reveal(revealed, phase, actions)
                }
            }
        }
    }

    if (showInfo) InstaBoxInfo { showInfo = false }

    val boxRuntime = runtime
    val team = teamId
    if (connectingAi && token != null && team != null && boxRuntime != null) {
        Box(Modifier.fillMaxSize()) {
            ConnectAiPage(token, team, boxRuntime, onLeave = { connectingAi = false; leave(Step.ConnectAi) },
                onFailure = { events?.failed(Step.ConnectAi, it) }) { connected ->
                // The free OpenCode is not a connected subscription.
                if (connected.provider == "opencode") events?.skipped(Step.ConnectAi) else events?.completed(Step.ConnectAi)
                aiRuntime = connected
                connectingAi = false
                beginNaming()
            }
        }
    }
}

/**
 * The claim's timeline, as iOS `claim()`: the box turns, starts, and ticks through its checks. With a
 * token it starts the computer meanwhile, through [provision].
 */
private fun claim(
    token: String?,
    scope: kotlinx.coroutines.CoroutineScope,
    jobs: Array<Job?>,
    claimedMotion: TourMotion,
    animate: Boolean,
    onStart: () -> Unit,
    setPhase: (TourMotion) -> Unit,
    setTurn: (TourMotion) -> Unit,
    setStarting: (TourMotion) -> Unit,
    setChecked: (TourMotion) -> Unit,
    finish: () -> Unit,
    provision: suspend (String) -> Unit,
    walk: suspend (Boolean) -> Unit,
) {
    // iOS's `.animation(_:value: claimed)`.
    setPhase(claimedMotion)
    onStart()
    if (token != null) jobs[0] = scope.launch { provision(token) }
    scope.launch {
        var stepMotion: TourMotion = TourMotion.None
        // iOS's `.animation(_:value: starting)` and `(value: ready)` make those two easeInOut 0.3.
        play(animate, listOf(
            TourStep(0.25, deskTurn) { setTurn(stepMotion) },
            TourStep(0.9, TourMotion.easeInOut(0.3)) { setStarting(stepMotion) },
            TourStep(4.2, TourMotion.easeInOut(0.2)) { setChecked(stepMotion) },
            TourStep(4.0, TourMotion.easeInOut(0.2)) { setChecked(stepMotion) },
            TourStep(3.8, TourMotion.easeInOut(0.2)) { setChecked(stepMotion) },
            TourStep(0.4, TourMotion.easeInOut(0.3)) { finish() },
        ), motion = { stepMotion = it }) {}
        walk(token == null)
    }
}

/** Debug launches only: walks the offline page on to naming, for screenshots, as iOS's `-cloudTourNaming`. */
private suspend fun walkAfterClaim(token: String?, offline: Boolean, primaryAction: () -> Unit, focusName: () -> Unit) {
    val walk = MobileOnboardingSwitch.claimWalk
    if (token != null || !offline || !walk.naming) return
    delay(1200)
    primaryAction()
    if (walk.type) {
        delay(1000)
        focusName()
    }
    if (walk.create) {
        delay(1200)
        primaryAction()
    }
}

/** One workspace: the first one this account owns, or "My workspace" when it has none. Creating that team starts the free computer. */
private suspend fun resolveTeam(token: String): Team {
    val api = WorkspaceApi(token)
    return MobileOnboardingGate.claimedTeam(api.memberships()) ?: api.create("My workspace")
}

/**
 * Polls until OpenCode on this workspace's Box can be selected. About three minutes with no Box, or a
 * Box that reports error, surfaces the failure and brings skip back. Other failed reads are retried
 * until that limit.
 */
private suspend fun waitForOpenCode(token: String, teamId: String): AgentRuntime {
    val started = SystemClock.elapsedRealtime()
    val api = AgentRuntimeApi(token, teamId)
    while (true) {
        val elapsed = SystemClock.elapsedRealtime() - started
        try {
            val boxes = api.devices(metrics = false).filter { it.box != null }
            val runtimes = if (boxes.isEmpty()) emptyList() else api.catalog()
            when (val step = FreeComputerClaim.step(boxes, runtimes, SystemClock.elapsedRealtime() - started)) {
                is FreeComputerClaim.Step.Ready -> return step.runtime
                FreeComputerClaim.Step.Failed -> throw ClaimFailure()
                FreeComputerClaim.Step.Wait -> Unit
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: ClaimFailure) {
            throw e
        } catch (e: Exception) {
            if (elapsed >= FreeComputerClaim.NO_COMPUTER_LIMIT_MS) throw e
        }
        delay(3000)
    }
}

/** Reaches [edge] past each side of its parent, as iOS's negative padding. */
private fun Modifier.bleed(edge: Dp) = layout { measurable, constraints ->
    val extra = (edge * 2).roundToPx()
    val placeable = measurable.measure(constraints.copy(minWidth = constraints.minWidth + extra, maxWidth = constraints.maxWidth + extra))
    layout(constraints.maxWidth, placeable.height) { placeable.place(-extra / 2, 0) }
}

/** iOS `allowsHitTesting(false)`: seen but not tapped. */
private fun Modifier.blockTouches() = pointerInput(Unit) {
    awaitPointerEventScope { while (true) awaitPointerEvent(PointerEventPass.Initial).changes.forEach { it.consume() } }
}

/** "Powered by InstaBox": the name opens [InstaBoxInfo], as iOS `PoweredByInstaBox` with `InstaBoxLinks`. */
@Composable
private fun PoweredBy(onInfo: () -> Unit) {
    val raw = stringResource(R.string.onboarding_claim_powered_by)
    val link = Regex("""\[(.+?)]\((.+?)\)""").find(raw)
    val heading = TourColors.heading
    val text = buildAnnotatedString {
        if (link == null) { append(raw); return@buildAnnotatedString }
        append(raw.substring(0, link.range.first))
        withLink(LinkAnnotation.Clickable("instabox", TextLinkStyles(SpanStyle(color = heading))) { onInfo() }) {
            append(link.groupValues[1])
        }
        append(raw.substring(link.range.last + 1))
    }
    Text(text, color = TourColors.muted, fontSize = 13.sp, lineHeight = 18.sp)
}

/**
 * What InstaBox is, when its name is tapped: a short panel, as iOS `InstaBoxInfo`. It links to no website:
 * Google Play's Payments policy.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun InstaBoxInfo(onDismiss: () -> Unit) {
    ai.nuphos.android.ui.components.NuphosModalBottomSheet(onDismissRequest = onDismiss, dragHandle = null, containerColor = MaterialTheme.colorScheme.background) {
        Column(Modifier.fillMaxWidth().padding(start = 24.dp, end = 24.dp, top = 24.dp, bottom = 24.dp).testTag("onboarding.claim.instabox"),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(36.dp).background(Color.Black, RoundedCornerShape(9.dp)), contentAlignment = Alignment.Center) {
                    Icon(painterResource(R.drawable.onboarding_instabox_mark), contentDescription = null, tint = Color.White, modifier = Modifier.size(18.dp))
                }
                Text(stringResource(R.string.onboarding_claim_instabox), color = TourColors.heading, fontSize = 20.sp, fontWeight = FontWeight.Bold)
            }
            Text(stringResource(R.string.onboarding_claim_instabox_body), color = TourColors.body, fontSize = 15.sp, lineHeight = 20.sp)
        }
    }
}
