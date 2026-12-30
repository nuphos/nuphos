package ai.nuphos.android.ui.login

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosFilledButton
import androidx.compose.ui.draw.clip
import ai.nuphos.android.ui.components.NuphosSpinner
import androidx.activity.compose.BackHandler
import ai.nuphos.android.ui.theme.BodyDark
import ai.nuphos.android.ui.theme.BodyLight
import ai.nuphos.android.ui.theme.BrandDark
import ai.nuphos.android.ui.theme.BrandLight
import ai.nuphos.android.ui.theme.BubbleDark
import ai.nuphos.android.ui.theme.BubbleLight
import ai.nuphos.android.ui.theme.CanvasDark
import ai.nuphos.android.ui.theme.CanvasLight
import ai.nuphos.android.ui.theme.DangerDark
import ai.nuphos.android.ui.theme.DangerLight
import ai.nuphos.android.ui.theme.MutedDark
import ai.nuphos.android.ui.theme.MutedLight
import ai.nuphos.android.ui.theme.SurfaceDark
import ai.nuphos.android.ui.theme.SurfaceLight
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.luminance
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import ai.nuphos.android.data.AccountApi
import androidx.compose.ui.res.stringResource
import ai.nuphos.android.R
import ai.nuphos.android.data.NuphosApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Email-first sign-in, matching iOS: the welcome form sends a code (or signs in with a
 * password on the same screen), then a dedicated screen takes the six-digit code.
 */
@Composable
internal fun EmailLoginContent(
    busy: Boolean,
    error: String?,
    onSubmit: (email: String, code: String) -> Unit,
    onPasswordSubmit: (email: String, password: String) -> Unit,
    onCancel: () -> Unit,
    modifier: Modifier = Modifier,
    onDismissError: () -> Unit = {},
    header: @Composable ColumnScope.() -> Unit = {},
    alternatives: @Composable ColumnScope.() -> Unit = {},
    nowMillis: () -> Long = System::currentTimeMillis,
    requestCode: suspend (String) -> Unit = { AccountApi("").requestSignInCode(it) },
) {
    var email by rememberSaveable { mutableStateOf("") }
    var usePassword by rememberSaveable { mutableStateOf(false) }
    var codeScreen by rememberSaveable { mutableStateOf(false) }
    var sentEmail by rememberSaveable { mutableStateOf("") }
    var sentAt by rememberSaveable { mutableLongStateOf(0L) }
    var resendAt by rememberSaveable { mutableLongStateOf(0L) }
    // Only non-secret progress is saveable. Recreation always asks for credentials again.
    var code by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var localError by remember { mutableStateOf<String?>(null) }
    var codeSubmitted by remember { mutableStateOf(false) }
    val codeFocus = remember { FocusRequester() }
    var job by remember { mutableStateOf<Job?>(null) }
    var now by remember { mutableLongStateOf(nowMillis()) }
    val scope = rememberCoroutineScope()
    val strings = androidx.compose.ui.platform.LocalResources.current
    val waiting = sending || busy
    val cleanEmail = email.trim()
    val validEmail = EmailCodeTiming.isEmail(cleanEmail)
    val expired = sentAt > 0 && now >= sentAt + EmailCodeTiming.EXPIRY_MS
    val seconds = EmailCodeTiming.remainingSeconds(resendAt, now)
    val shownError = localError ?: error
    LaunchedEffect(Unit) {
        while (true) { now = nowMillis(); delay(1_000) }
    }
    fun clearFeedback() { localError = null; onDismissError() }
    fun send() {
        if (waiting || !validEmail || nowMillis() < resendAt) return
        sending = true; clearFeedback(); code = ""; password = ""
        val target = cleanEmail
        // Reserve cooldown before dispatch; recreation/uncertain delivery must not send twice.
        resendAt = nowMillis() + EmailCodeTiming.COOLDOWN_MS
        job = scope.launch {
            try {
                requestCode(target)
                sentEmail = target
                sentAt = nowMillis()
                resendAt = sentAt + EmailCodeTiming.COOLDOWN_MS
                codeScreen = true
            } catch (e: CancellationException) { throw e }
            catch (e: NuphosApi.Failure.Http) {
                localError = when (e.code) {
                    400 -> strings.getString(R.string.shell_email_invalid)
                    429 -> strings.getString(R.string.shell_email_too_many_codes)
                    else -> strings.getString(R.string.shell_email_send_failed)
                }
            } catch (_: Exception) {
                localError = strings.getString(R.string.shell_email_delivery_unconfirmed)
            } finally { sending = false }
        }
    }
    fun continueWithEmail() {
        // A code already sent to this address is still valid: reopen it instead of sending again.
        if (sentAt > 0 && sentEmail == cleanEmail && !expired) { clearFeedback(); codeScreen = true } else send()
    }
    fun leaveCodeScreen() {
        if (busy) onCancel()
        job?.cancel(); code = ""; clearFeedback(); codeScreen = false
    }

    fun submitCode() {
        if (!waiting && !expired && code.length == 6) { clearFeedback(); codeSubmitted = true; onSubmit(sentEmail, code) }
    }
    // The server spends a code once it accepts it, even if signing in fails after that. When a submitted code ends in
    // an error, empty the field and put focus back so the next try uses a new code. The error stays until the user edits.
    // `codeSubmitted` is a key because a failure before the next frame never shows `busy` as true, and may repeat `error`.
    LaunchedEffect(busy, codeSubmitted) {
        if (busy || !codeSubmitted) return@LaunchedEffect
        codeSubmitted = false
        if (error != null) { code = ""; runCatching { codeFocus.requestFocus() } }
    }

    val palette = loginPalette()
    if (codeScreen) {
        BackHandler { leaveCodeScreen() }
        // The bar buttons float over this screen: their band is left out of the scroll, so nothing slides under them.
        Column(modifier.fillMaxSize().background(palette.canvas).systemBarsPadding().imePadding().padding(top = LoginMetrics.ToolbarInset)) {
            Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
            Column(
                Modifier.widthIn(max = LoginMetrics.ContentMaxWidth).fillMaxWidth().padding(LoginMetrics.SectionSpacing),
                verticalArrangement = Arrangement.spacedBy(LoginMetrics.SectionSpacing),
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(LoginMetrics.LabelSpacing)) {
                    Text(stringResource(R.string.shell_check_email), style = LoginText.Title, color = palette.heading)
                    Text(stringResource(R.string.shell_code_sent_to), style = LoginText.Body, color = palette.body)
                    val differentEmail = stringResource(R.string.shell_use_different_email)
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Text(sentEmail, style = LoginText.BodyMedium, color = palette.heading, modifier = Modifier.weight(1f, fill = false))
                        NuphosTextButton(onClick = { leaveCodeScreen() }, enabled = !sending,
                            contentPadding = PaddingValues(horizontal = 8.dp),
                            colors = ButtonDefaults.textButtonColors(contentColor = palette.label),
                            modifier = Modifier.heightIn(min = LoginMetrics.TouchTarget).semantics { contentDescription = differentEmail }) {
                            Text(stringResource(R.string.shell_change), style = LoginText.Subheadline)
                        }
                    }
                }
                VerificationCodeField(code, codeFocus, isError = shownError != null, enabled = !waiting && !expired) {
                    // The sixth digit signs in, so the keyboard never has to be dismissed to reach the button.
                    val completed = it.length == 6 && it != code
                    code = it; if (shownError != null) clearFeedback()
                    if (completed) submitCode()
                }
                shownError?.let { Text(it, style = LoginText.Subheadline, color = palette.red) }
                Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                    val body = palette.body
                    Text(stringResource(R.string.shell_no_code), style = LoginText.Footnote, color = body)
                    if (seconds > 0) Text(stringResource(R.string.shell_resend_code_in, seconds), style = LoginText.Footnote,
                        color = body, modifier = Modifier.heightIn(min = LoginMetrics.TouchTarget).wrapContentHeight(Alignment.CenterVertically))
                    else NuphosTextButton(onClick = { send() }, enabled = !waiting, modifier = Modifier.heightIn(min = LoginMetrics.TouchTarget),
                        colors = ButtonDefaults.textButtonColors(contentColor = palette.label)) {
                        Text(stringResource(R.string.shell_resend_code), style = LoginText.Footnote.copy(fontWeight = FontWeight.SemiBold))
                    }
                    Text(if (expired) stringResource(R.string.shell_code_expired) else stringResource(R.string.shell_code_expires),
                        style = LoginText.Footnote, color = body)
                }
            }
            }
            Box(Modifier.fillMaxWidth().background(palette.canvas).padding(horizontal = LoginMetrics.SectionSpacing, vertical = 12.dp)) {
                PrimaryAction(if (waiting) stringResource(R.string.shell_please_wait) else stringResource(R.string.sign_in),
                    enabled = !waiting && !expired && code.length == 6, waiting = waiting, onClick = { submitCode() })
            }
        }
        return
    }

    BackHandler(enabled = waiting) { job?.cancel(); onCancel() }
    val uri = LocalUriHandler.current
    val passwordFocus = remember { FocusRequester() }
    val passwordReady = validEmail && password.length in 12..128
    fun submitPassword() {
        if (!passwordReady || waiting) return
        val credential = password; password = ""; clearFeedback()
        onPasswordSubmit(cleanEmail, credential)
    }
    // As on iOS, the content is at least as tall as the screen: the header stays on top and the form sits at the bottom.
    BoxWithConstraints(modifier.fillMaxSize().background(palette.canvas).systemBarsPadding().imePadding().padding(top = LoginMetrics.ToolbarInset), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = LoginMetrics.ContentMaxWidth).fillMaxWidth().verticalScroll(rememberScrollState())
            .heightIn(min = maxHeight).padding(LoginMetrics.SectionSpacing),
            verticalArrangement = Arrangement.SpaceBetween) {
            // iOS puts a 24 point stack spacing and a 24 point minimum spacer around the gap above the form.
            Column(Modifier.fillMaxWidth().padding(bottom = LoginMetrics.SectionSpacing * 3)) { header() }
            Column(verticalArrangement = Arrangement.spacedBy(LoginMetrics.SectionSpacing)) {
                Column(verticalArrangement = Arrangement.spacedBy(LoginMetrics.FormSpacing)) {
                    LoginField(stringResource(R.string.shell_email_address), email, { email = it.take(254); if (shownError != null) clearFeedback() },
                        enabled = !waiting,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email,
                            imeAction = if (usePassword) ImeAction.Next else ImeAction.Go),
                        keyboardActions = KeyboardActions(onNext = { passwordFocus.requestFocus() }, onGo = { if (validEmail) continueWithEmail() }))
                    if (usePassword) LoginField(stringResource(R.string.shell_password), password, { password = it.take(128); if (shownError != null) clearFeedback() },
                        enabled = !waiting, visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
                        keyboardActions = KeyboardActions(onGo = { submitPassword() }), focus = passwordFocus)
                    PrimaryAction(stringResource(if (waiting) R.string.shell_please_wait else if (usePassword) R.string.sign_in else R.string.shell_continue),
                        enabled = !waiting && if (usePassword) passwordReady else validEmail && (seconds == 0 || sentEmail == cleanEmail),
                        waiting = waiting, onClick = { if (usePassword) submitPassword() else continueWithEmail() })
                    shownError?.let { Text(it, style = LoginText.Footnote, color = palette.red, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth()) }
                    if (!usePassword && seconds > 0 && sentEmail != cleanEmail)
                        Text(stringResource(R.string.shell_request_code_in, seconds), style = LoginText.Footnote, color = palette.body,
                            textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
                    NuphosTextButton(onClick = { usePassword = !usePassword; password = ""; clearFeedback() }, enabled = !waiting,
                        colors = ButtonDefaults.textButtonColors(contentColor = palette.body),
                        modifier = Modifier.align(Alignment.CenterHorizontally).heightIn(min = LoginMetrics.TouchTarget)) {
                        Text(stringResource(if (usePassword) R.string.shell_use_email_code else R.string.shell_use_password), style = LoginText.Subheadline)
                    }
                    alternatives()
                }
                val terms = stringResource(R.string.shell_terms_of_service)
                val privacy = stringResource(R.string.shell_privacy_policy)
                // One sentence with two link slots, so each language can place them where it needs.
                val agreement = stringResource(R.string.shell_terms_agreement, "\u0000", "\u0001")
                // iOS tints the links with the heading colour and draws no underline.
                val linkStyle = TextLinkStyles(SpanStyle(color = palette.heading, textDecoration = TextDecoration.None))
                Text(buildAnnotatedString {
                    agreement.forEach { c ->
                        when (c) {
                            '\u0000' -> withLink(LinkAnnotation.Clickable("terms", linkStyle) { uri.openUri("https://nuphos.ai/terms") }) {
                                withStyle(SpanStyle(color = palette.heading)) { append(terms) }
                            }
                            '\u0001' -> withLink(LinkAnnotation.Clickable("privacy", linkStyle) { uri.openUri("https://nuphos.ai/privacy") }) {
                                withStyle(SpanStyle(color = palette.heading)) { append(privacy) }
                            }
                            else -> append(c)
                        }
                    }
                }, style = LoginText.Footnote, color = palette.body,
                    textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
            }
        }
    }
}

/** A filled field with its label above it, the way iOS `LoginView` lays out its text fields. */
@Composable
private fun LoginField(
    label: String, value: String, onValueChange: (String) -> Unit, enabled: Boolean,
    keyboardOptions: KeyboardOptions, keyboardActions: KeyboardActions,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    focus: FocusRequester? = null,
) {
    val palette = loginPalette()
    val ink = palette.label
    BasicTextField(value, onValueChange, enabled = enabled, singleLine = true,
        textStyle = LoginText.Body.copy(color = ink), cursorBrush = SolidColor(ink),
        visualTransformation = visualTransformation, keyboardOptions = keyboardOptions, keyboardActions = keyboardActions,
        modifier = Modifier.fillMaxWidth().let { if (focus != null) it.focusRequester(focus) else it },
        // The label lives in the decoration so it merges into the field's own semantics, as Material's does.
        decorationBox = { inner ->
            Column(verticalArrangement = Arrangement.spacedBy(LoginMetrics.LabelSpacing)) {
                Text(label, style = LoginText.SubheadlineMedium, color = ink)
                Box(Modifier.fillMaxWidth().heightIn(min = LoginMetrics.FieldMinHeight).testTag("login-field")
                    .background(palette.surface, LoginMetrics.FieldShape)
                    .padding(horizontal = LoginMetrics.FieldPadding), contentAlignment = Alignment.CenterStart) {
                    if (value.isEmpty()) Text(label, style = LoginText.Body, color = palette.placeholder,
                        modifier = Modifier.clearAndSetSemantics {})
                    inner()
                }
            }
        })
}

/** The filled action iOS calls `DesignPrimaryButtonStyle`: ink, 10 point corners, 48 point tall, a spinner while it waits. */
@Composable
private fun PrimaryAction(text: String, enabled: Boolean, waiting: Boolean, onClick: () -> Unit) {
    val palette = loginPalette()
    NuphosFilledButton(onClick = onClick, enabled = enabled, shape = LoginMetrics.ButtonShape,
        colors = palette.filledButton(),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
        modifier = Modifier.fillMaxWidth().heightIn(min = LoginMetrics.PrimaryHeight)) {
        if (waiting) {
            NuphosSpinner(Modifier.size(20.dp), color = LocalContentColor.current)
            Spacer(Modifier.width(8.dp))
        }
        Text(text, style = LoginText.Button)
    }
}

/** Six cells over one field, so pasting or autofill fills every digit at once. */
@Composable
private fun VerificationCodeField(code: String, focus: FocusRequester, isError: Boolean, enabled: Boolean, onChange: (String) -> Unit) {
    val fieldLabel = stringResource(R.string.shell_email_code_field)
    val palette = loginPalette()
    var focused by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
    BasicTextField(
        value = code,
        onValueChange = { onChange(it.filter { c -> c in '0'..'9' }.take(6)) },
        enabled = enabled, singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, imeAction = ImeAction.Done),
        cursorBrush = SolidColor(Color.Transparent),
        textStyle = MaterialTheme.typography.bodyLarge.copy(color = Color.Transparent),
        modifier = Modifier.fillMaxWidth().focusRequester(focus).onFocusChanged { focused = it.isFocused }
            .testTag("email-code-input").semantics { contentDescription = fieldLabel },
        decorationBox = { inner ->
            Box {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    repeat(6) { index ->
                        val active = focused && index == code.length.coerceAtMost(5)
                        val color = when {
                            isError -> palette.red
                            active -> palette.heading
                            else -> palette.body.copy(alpha = 0.35f)
                        }
                        Box(Modifier.weight(1f).height(LoginMetrics.CodeCellHeight)
                            .background(palette.surface, LoginMetrics.FieldShape)
                            .border(if (active || isError) 2.dp else 1.dp, color, LoginMetrics.FieldShape),
                            contentAlignment = Alignment.Center) {
                            Text(code.getOrNull(index)?.toString().orEmpty(), style = LoginText.CodeDigit, color = palette.label, maxLines = 1)
                        }
                    }
                }
                Box(Modifier.matchParentSize()) { inner() }
            }
        },
    )
}

internal object EmailCodeTiming {
    const val COOLDOWN_MS = 60_000L
    const val EXPIRY_MS = 600_000L
    fun remainingSeconds(deadline: Long, now: Long): Int =
        ((deadline - now).coerceAtLeast(0L).coerceAtMost(COOLDOWN_MS) + 999L).div(1_000).toInt()
    fun isEmail(value: String): Boolean =
        value.length in 3..254 && Regex("[^@\\s]+@[^@\\s]+\\.[^@\\s]+").matches(value)
}

/** The sign-in form's measurements, the same numbers as iOS `LoginView` and `DesignPrimaryButtonStyle`. */
internal object LoginMetrics {
    val ButtonShape = RoundedCornerShape(10.dp)
    val FieldShape = RoundedCornerShape(12.dp)
    val PrimaryHeight = 48.dp
    val SocialHeight = 44.dp
    val FieldMinHeight = 52.dp
    val FieldPadding = 16.dp
    val CodeCellHeight = 56.dp
    val TouchTarget = 44.dp
    val FormSpacing = 16.dp
    val SectionSpacing = 24.dp
    val LabelSpacing = 8.dp
    val ContentMaxWidth = 440.dp
    val LogoHeight = 40.dp
    /** iOS pads the header 24 below the content's own 24 and the 44 point toolbar that holds the gear; the content already pads 24. */
    val HeaderTop = 24.dp
    /** The navigation bar the header sits under: 44 point glass buttons, 16 from the edges. */
    val ToolbarButton = 44.dp
    val ToolbarMargin = 16.dp
    /** Android's status bar ends right at its clock, unlike an iPhone's taller safe area. */
    val ToolbarTop = 8.dp
    val ToolbarIcon = 16.dp
    /**
     * iOS's content starts under the inline navigation bar of LoginView.swift's `NavigationStack`, which is 54 points tall on
     * iPhone (its 44 point buttons plus the bar's own 10), measured on an iPhone 18 Pro running iOS 27.2.
     */
    val ToolbarInset = 56.dp
}

/** `Theme.swift`'s Nuphos Design System colours, light and dark, so the sign-in form shows the same fills and inks as iOS. */
internal class LoginPalette(
    val dark: Boolean,
    val canvas: Color, val surface: Color, val sunken: Color, val heading: Color, val body: Color, val muted: Color,
) {
    /** SwiftUI's `.primary`, the colour of a bare `Text`. */
    val label: Color = if (dark) Color.White else Color.Black
    val placeholder: Color = if (dark) Color(0x4DEBEBF5) else Color(0x4D3C3C43)
    val separator: Color = if (dark) Color(0x29EBEBF5) else Color(0x2E3C3C43)
    val red: Color = if (dark) DangerDark else DangerLight
    /** `DesignPrimaryButtonStyle`: heading ink with a surface label, `sunken` with a muted one when off. */
    @Composable fun filledButton(container: Color = heading, content: Color = surface) = ButtonDefaults.buttonColors(
        containerColor = container, contentColor = content, disabledContainerColor = sunken, disabledContentColor = body)
}

@Composable
internal fun loginPalette(): LoginPalette = if (MaterialTheme.colorScheme.background.luminance() < 0.5f)
    LoginPalette(true, CanvasDark, SurfaceDark, BubbleDark, BrandDark, BodyDark, MutedDark)
else LoginPalette(false, CanvasLight, SurfaceLight, BubbleLight, BrandLight, BodyLight, MutedLight)

/** A toolbar button as iOS draws it: a 44 point glass circle holding a 16 point Lucide icon. */
@Composable
internal fun LoginToolbarButton(icon: Int, description: String, enabled: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val palette = loginPalette()
    Box(modifier.size(LoginMetrics.ToolbarButton).clip(CircleShape)
        .background(if (palette.dark) Color.White.copy(alpha = 0.10f) else Color.Black.copy(alpha = 0.05f), CircleShape)
        .border(0.5.dp, palette.label.copy(alpha = 0.08f), CircleShape)
        .clickable(enabled = enabled, onClick = onClick).semantics { contentDescription = description },
        contentAlignment = Alignment.Center) {
        Icon(painterResource(icon), contentDescription = null, modifier = Modifier.size(LoginMetrics.ToolbarIcon),
            tint = if (enabled) palette.heading else palette.heading.copy(alpha = 0.4f))
    }
}

/** iOS's system text styles at their default size (subheadline 15, footnote 13, callout 16, body 17, title 28, title2 22). */
internal object LoginText {
    val Subheadline = TextStyle(fontSize = 15.sp, lineHeight = 20.sp)
    val SubheadlineMedium = Subheadline.copy(fontWeight = FontWeight.Medium)
    val Footnote = TextStyle(fontSize = 13.sp, lineHeight = 18.sp)
    val Button = TextStyle(fontSize = 16.sp, lineHeight = 21.sp, fontWeight = FontWeight.Medium)
    val Body = TextStyle(fontSize = 17.sp, lineHeight = 22.sp)
    val BodyMedium = Body.copy(fontWeight = FontWeight.Medium)
    val Title = TextStyle(fontSize = 28.sp, lineHeight = 34.sp, fontWeight = FontWeight.Bold)
    val CodeDigit = TextStyle(fontSize = 22.sp, lineHeight = 28.sp, fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum")
}
