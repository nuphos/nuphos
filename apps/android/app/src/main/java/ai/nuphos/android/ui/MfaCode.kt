package ai.nuphos.android.ui

import ai.nuphos.android.ui.components.NuphosFilledButton
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import ai.nuphos.android.data.AccountApi
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.StepUp
import ai.nuphos.android.R
import ai.nuphos.android.ui.login.LoginMetrics
import ai.nuphos.android.ui.login.LoginText
import ai.nuphos.android.ui.login.loginPalette
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.LocalContentColor
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.credentials.exceptions.GetCredentialCancellationException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * Asks for a code from the authenticator app, or a recovery code instead. A
 * full six-digit code submits by itself. [onSubmit] throws when the code is
 * refused; its message then shows under the field.
 */
@Composable
fun MfaCodeForm(
    submitLabel: String,
    onSubmit: suspend (String) -> Unit,
    modifier: Modifier = Modifier,
    /** Offered when the account may answer with a passkey instead. */
    passkey: (suspend () -> Unit)? = null,
    /** Turning two-factor on has no recovery codes yet, so it does not offer them. */
    allowsRecovery: Boolean = true,
    /** Hears when the form switches between the authenticator and a recovery code. */
    onRecoveryChange: (Boolean) -> Unit = {},
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var code by remember { mutableStateOf("") }
    var recovery by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val focus = remember { FocusRequester() }
    val complete = if (recovery) code.isNotBlank() else code.length == 6
    fun send(value: String) {
        if (busy) return
        busy = true
        scope.launch {
            try { onSubmit(value) }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { error = mfaErrorText(context, e); code = "" }
            finally { busy = false }
        }
    }
    val palette = loginPalette()
    // As iOS `MfaCodeEntry`: a filled field with centred monospaced digits, a capsule button, plain links.
    val codeStyle = TextStyle(fontSize = 20.sp, lineHeight = 25.sp, fontFamily = FontFamily.Monospace, textAlign = TextAlign.Center)
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        BasicTextField(
            value = code,
            onValueChange = { next ->
                error = null
                val value = if (recovery) next else next.filter(Char::isDigit).take(6)
                val completed = !recovery && value.length == 6 && code.length != 6
                code = value
                if (completed) send(value)
            },
            singleLine = true,
            textStyle = codeStyle.copy(color = palette.label),
            cursorBrush = SolidColor(palette.label),
            keyboardOptions = KeyboardOptions(keyboardType = if (recovery) KeyboardType.Ascii else KeyboardType.NumberPassword),
            modifier = Modifier.fillMaxWidth().focusRequester(focus).testTag("mfa.code"),
            decorationBox = { inner ->
                Box(Modifier.fillMaxWidth().heightIn(min = LoginMetrics.FieldMinHeight)
                    .background(palette.surface, LoginMetrics.FieldShape).padding(horizontal = LoginMetrics.FieldPadding),
                    contentAlignment = Alignment.Center) {
                    if (code.isEmpty()) Text(if (recovery) "xxxx-xxxx-xxxx-xxxx" else "000000", style = codeStyle,
                        color = palette.placeholder, modifier = Modifier.clearAndSetSemantics {})
                    inner()
                }
            },
        )
        error?.let { Text(it, style = LoginText.Footnote, color = palette.red, modifier = Modifier.testTag("mfa.error")) }
        NuphosFilledButton(onClick = { send(code) }, enabled = complete && !busy, shape = CircleShape, colors = palette.filledButton(),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
            modifier = Modifier.fillMaxWidth().heightIn(min = MfaButtonHeight)) {
            if (busy) {
                NuphosSpinner(Modifier.size(20.dp), color = LocalContentColor.current)
                Spacer(Modifier.width(8.dp))
            }
            Text(if (busy) stringResource(R.string.shell_verifying) else submitLabel, style = LoginText.BodyMedium)
        }
        if (passkey != null) MfaLink(stringResource(R.string.shell_use_passkey), enabled = !busy) {
            busy = true
            scope.launch {
                try { passkey() }
                catch (e: CancellationException) { throw e }
                // Dismissing the system sheet is not an error worth showing.
                catch (_: GetCredentialCancellationException) {}
                catch (e: Exception) { error = e.message }
                finally { busy = false }
            }
        }
        if (allowsRecovery) MfaLink(stringResource(if (recovery) R.string.shell_use_authenticator else R.string.shell_use_recovery_code), enabled = true) {
            recovery = !recovery; code = ""; error = null
            runCatching { focus.requestFocus() }
            onRecoveryChange(recovery)
        }
    }
    DisposableEffect(Unit) { runCatching { focus.requestFocus() }; onDispose {} }
}

/** iOS `.controlSize(.large)` on a capsule `borderedProminent` button. */
private val MfaButtonHeight = 50.dp

/** iOS's plain subheadline link: body ink, at the leading edge, in a 44 point row. */
@Composable
private fun MfaLink(text: String, enabled: Boolean, onClick: () -> Unit) {
    Box(Modifier.fillMaxWidth().heightIn(min = LoginMetrics.TouchTarget).clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.CenterStart) {
        Text(text, style = LoginText.Subheadline, color = loginPalette().body.copy(alpha = if (enabled) 1f else 0.4f))
    }
}

/** A dialog that asks for a code before an action: settings, and every step-up. */
@Composable
fun MfaCodeDialog(
    title: String,
    text: String,
    submitLabel: String,
    onSubmit: suspend (String) -> Unit,
    onDismiss: () -> Unit,
    passkey: (suspend () -> Unit)? = null,
    /** Replaces [text] while a recovery code is being entered, when [text] names the authenticator. */
    recoveryText: String? = null,
) {
    var recovery by remember { mutableStateOf(false) }
    NuphosAlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(if (recovery && recoveryText != null) recoveryText else text, modifier = Modifier.testTag("mfa.subtitle"))
                MfaCodeForm(submitLabel, onSubmit, passkey = passkey, onRecoveryChange = { recovery = it })
            }
        },
        // The form submits itself, so Cancel is the only button at the foot.
        confirmButton = { NuphosDialogButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
    )
}

/** Answers step-up requests from any API call (data/StepUp.kt). Mounted once, over everything. */
@Composable
fun StepUpDialogHost() {
    DisposableEffect(Unit) {
        StepUp.hosted = true
        onDispose { StepUp.hosted = false; StepUp.cancel() }
    }
    val activity = androidx.activity.compose.LocalActivity.current
    val email = LocalAuthSession.current.user?.email
    if (StepUp.token != null && StepUp.signIn) {
        SignInAgainDialog(email.orEmpty())
    } else if (StepUp.token != null) {
        MfaCodeDialog(
            title = stringResource(R.string.shell_step_up_title),
            text = stringResource(R.string.shell_step_up_body),
            submitLabel = stringResource(R.string.shell_step_up_continue),
            onSubmit = { StepUp.submit(it) },
            onDismiss = { StepUp.cancel() },
            passkey = if (activity != null) ({ StepUp.submitPasskey(activity) }) else null,
            recoveryText = stringResource(R.string.shell_two_factor_recovery_body),
        )
    }
}

/** Without two-factor authentication: a code sent by email signs in again for the one request that asked. */
@Composable
private fun SignInAgainDialog(email: String) {
    val context = LocalContext.current
    val unsent = stringResource(R.string.shell_auth_email_incomplete)
    var sending by remember { mutableIntStateOf(1) }
    var busy by remember { mutableStateOf(true) }
    var failed by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(sending) {
        busy = true; failed = null
        try { AccountApi("").requestSignInCode(email) }
        catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            // Asked again right after Cancel: the code already sent still works.
            if (sending > 1 || (e as? NuphosApi.Failure.Http)?.errorCode != "otp_cooldown") failed = mfaErrorText(context, e) ?: unsent
        }
        finally { busy = false }
    }
    NuphosAlertDialog(
        onDismissRequest = StepUp::cancel,
        title = { Text(stringResource(R.string.shell_step_up_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(stringResource(R.string.shell_step_up_email_body, email), modifier = Modifier.testTag("step-up.email"))
                failed?.let { Text(it, style = LoginText.Footnote, color = loginPalette().red) }
                MfaCodeForm(stringResource(R.string.shell_step_up_continue), allowsRecovery = false, onSubmit = { StepUp.submitSignIn(email, it) })
                MfaLink(stringResource(R.string.shell_resend_code), enabled = !busy) { sending++ }
            }
        },
        confirmButton = { NuphosDialogButton(onClick = StepUp::cancel) { Text(stringResource(R.string.cancel)) } },
    )
}

/** A refused code, in the app's language. Other failures keep their own message. */
private fun mfaErrorText(context: Context, e: Exception): String? = when ((e as? NuphosApi.Failure.Http)?.errorCode) {
    "invalid_mfa_code" -> context.getString(R.string.shell_auth_mfa_invalid)
    "otp_invalid" -> context.getString(R.string.shell_auth_code_expired)
    "otp_too_many_attempts" -> context.getString(R.string.shell_auth_too_many_attempts)
    "otp_cooldown" -> context.getString(R.string.shell_email_too_many_codes)
    "mfa_too_many_attempts" -> context.getString(R.string.shell_auth_mfa_too_many)
    else -> e.message
}
