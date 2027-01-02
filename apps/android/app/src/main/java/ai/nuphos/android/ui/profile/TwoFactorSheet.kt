package ai.nuphos.android.ui.profile

import ai.nuphos.android.ui.components.NuphosTextButton
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentWidth
import ai.nuphos.android.ui.theme.LocalMuted
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.components.InsetActionRow
import ai.nuphos.android.ui.components.InsetValueRow
import ai.nuphos.android.ui.components.InsetRow
import ai.nuphos.android.ui.components.InsetDivider
import ai.nuphos.android.ui.components.InsetSectionDefaults
import ai.nuphos.android.ui.components.InsetSection
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.NuphosSpinner
import android.content.Context
import ai.nuphos.android.data.AccountApi
import ai.nuphos.android.data.MfaSetup
import ai.nuphos.android.data.MfaStatus
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.PasskeyInfo
import ai.nuphos.android.data.Passkeys
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.MfaCodeDialog
import ai.nuphos.android.ui.MfaCodeForm
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.pluralStringResource
import ai.nuphos.android.R

sealed interface TwoFactorLoad {
    data object Loading : TwoFactorLoad
    data class Ready(val status: MfaStatus) : TwoFactorLoad
    data class Setup(val setup: MfaSetup) : TwoFactorLoad
    /** Shown once, right after turning it on or replacing them. */
    data class Codes(val codes: List<String>) : TwoFactorLoad
    /** Turning it on needs a recent sign-in, so a stolen session cannot. */
    data object SignInAgain : TwoFactorLoad
    data object Failed : TwoFactorLoad
}

private fun Throwable.needsFreshSignIn() =
    this is NuphosApi.Failure.Http && code == 403 && errorCode in setOf("reauth_required", "session_required")

/** Set before the sign-out this sheet asks for, so the next sign-in opens it once more. */
object TwoFactorResume {
    private const val KEY = "nuphos.resumeTwoFactor"
    private fun prefs(context: Context) = context.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE)
    fun request(context: Context) = prefs(context).edit().putBoolean(KEY, true).apply()
    fun pending(context: Context) = prefs(context).getBoolean(KEY, false)
    fun take(context: Context) = pending(context).also { if (it) prefs(context).edit().remove(KEY).apply() }
}

/**
 * Profile → Two-factor authentication: turn it on with an authenticator app,
 * see how many recovery codes are left, replace them, or turn it off. Matches
 * Desktop's `TwoFactorSection` and iOS's `TwoFactorView`. The authenticator is
 * usually on this same phone, so setup opens it with the otpauth:// link (or
 * the key is typed in) rather than showing a QR code.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TwoFactorSheet(onDismiss: () -> Unit) {
    val auth = LocalAuthSession.current
    val context = LocalContext.current
    val token = auth.token ?: return
    val scope = rememberCoroutineScope()
    val uri = LocalUriHandler.current
    val clipboard = LocalClipboardManager.current
    var load by remember(token) { mutableStateOf<TwoFactorLoad>(TwoFactorLoad.Loading) }
    var confirming by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var removing by remember { mutableStateOf<PasskeyInfo?>(null) }
    val activity = androidx.activity.compose.LocalActivity.current
    suspend fun refresh() {
        load = try { TwoFactorLoad.Ready(AccountApi(token).mfaStatus()) }
        catch (e: CancellationException) { throw e }
        catch (e: Exception) { if (e.needsFreshSignIn()) TwoFactorLoad.SignInAgain else TwoFactorLoad.Failed }
    }
    LaunchedEffect(token) { refresh() }
    PushedPage(stringResource(R.string.profile_two_factor), onDismiss) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).nuphosSheetTopInset()
                .padding(start = InsetSectionDefaults.Margin, end = InsetSectionDefaults.Margin, top = 20.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(InsetSectionDefaults.SectionSpacing),
        ) {
            val description = stringResource(R.string.profile_two_factor_intro)
            val ink = MaterialTheme.colorScheme.onSurface
            val rowPadding = Modifier.padding(horizontal = InsetSectionDefaults.Inset, vertical = 15.dp)
            when (val current = load) {
                TwoFactorLoad.Loading -> InsetSection(footer = description) {
                    InsetRow { NuphosSpinner(Modifier.weight(1f).wrapContentWidth().size(20.dp)) }
                }
                TwoFactorLoad.Failed -> InsetSection {
                    Text(stringResource(R.string.profile_two_factor_load_failed), rowPadding, style = IosText.body, color = ink)
                    InsetDivider()
                    InsetActionRow(stringResource(R.string.profile_retry), IosColor.link) { scope.launch { refresh() } }
                }
                TwoFactorLoad.SignInAgain -> InsetSection {
                    Column(rowPadding, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(stringResource(R.string.profile_two_factor_sign_in_again_title), style = IosText.body, color = ink)
                        Text(stringResource(R.string.profile_two_factor_sign_in_again_body), style = IosText.footnote, color = LocalMuted.current)
                    }
                    InsetDivider()
                    InsetActionRow(stringResource(R.string.profile_sign_out_and_sign_in_again), IosColor.link) {
                        TwoFactorResume.request(context); onDismiss(); auth.signOut()
                    }
                }
                is TwoFactorLoad.Ready -> InsetSection(footer = description) {
                    val enabled = current.status.enabled
                    InsetValueRow(stringResource(R.string.profile_two_factor_status),
                        stringResource(if (enabled) R.string.profile_two_factor_on else R.string.profile_two_factor_off))
                    InsetDivider()
                    if (enabled) {
                        InsetValueRow(stringResource(R.string.profile_two_factor_recovery_codes_label), current.status.recoveryCodesRemaining.toString())
                        InsetDivider()
                        InsetActionRow(stringResource(R.string.profile_two_factor_new_recovery_codes), IosColor.link) { confirming = "codes" }
                        InsetDivider()
                        InsetActionRow(stringResource(R.string.profile_two_factor_turn_off), IosColor.destructive) { confirming = "disable" }
                        current.status.passkeys.forEach { passkey ->
                            InsetDivider()
                            InsetRow {
                                Text(passkey.name, Modifier.weight(1f), style = IosText.body, color = ink)
                                NuphosTextButton(onClick = { removing = passkey }) {
                                    Text(stringResource(R.string.profile_two_factor_remove), style = IosText.body, color = IosColor.destructive)
                                }
                            }
                        }
                        if (activity != null && Passkeys.available(activity)) {
                            InsetDivider()
                            // A session without a recent code is asked for one first (data/StepUp.kt).
                            InsetActionRow(stringResource(R.string.profile_two_factor_add_passkey), IosColor.link) {
                                notice = null
                                scope.launch {
                                    try {
                                        val api = AccountApi(token)
                                        api.addPasskey(Passkeys.create(activity, api.passkeyRegistrationOptions()), android.os.Build.MODEL)
                                        refresh()
                                    } catch (e: CancellationException) { throw e
                                    } catch (_: androidx.credentials.exceptions.CreateCredentialCancellationException) {
                                    } catch (e: Exception) { notice = e.message }
                                }
                            }
                        }
                    } else {
                        InsetActionRow(stringResource(R.string.profile_two_factor_turn_on), IosColor.link) {
                            notice = null
                            scope.launch {
                                try { load = TwoFactorLoad.Setup(AccountApi(token).startMfaSetup()) }
                                catch (e: CancellationException) { throw e }
                                catch (e: Exception) {
                                    if (e.needsFreshSignIn()) load = TwoFactorLoad.SignInAgain else notice = e.message
                                }
                            }
                        }
                    }
                }
                is TwoFactorLoad.Setup -> {
                    InsetSection(header = stringResource(R.string.profile_two_factor_setup_step_add)) {
                        InsetActionRow(stringResource(R.string.profile_two_factor_open_authenticator), IosColor.link) {
                            runCatching { uri.openUri(current.setup.otpauthUrl) }
                        }
                        InsetDivider()
                        Column(rowPadding, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(stringResource(R.string.profile_two_factor_enter_key), style = IosText.footnote, color = LocalMuted.current)
                            SelectionContainer {
                                Text(current.setup.secret.chunked(4).joinToString(" "), style = IosText.body, fontFamily = FontFamily.Monospace, color = ink)
                            }
                        }
                    }
                    InsetSection(header = stringResource(R.string.profile_two_factor_setup_step_code)) {
                        Column(Modifier.padding(horizontal = InsetSectionDefaults.Inset, vertical = 15.dp)) {
                            MfaCodeForm(stringResource(R.string.profile_two_factor_turn_on), onSubmit = { code ->
                                load = TwoFactorLoad.Codes(AccountApi(token).confirmMfaSetup(code))
                            }, allowsRecovery = false)
                        }
                        InsetDivider()
                        InsetActionRow(stringResource(R.string.cancel), IosColor.link) { scope.launch { refresh() } }
                    }
                }
                is TwoFactorLoad.Codes -> InsetSection(
                    header = stringResource(R.string.profile_two_factor_save_codes_title),
                    footer = stringResource(R.string.profile_two_factor_save_codes_body),
                ) {
                    SelectionContainer {
                        Text(current.codes.joinToString("\n"), rowPadding, style = IosText.body, fontFamily = FontFamily.Monospace, color = ink)
                    }
                    InsetDivider()
                    InsetActionRow(stringResource(R.string.profile_two_factor_copy_codes), IosColor.link) {
                        clipboard.setText(AnnotatedString(current.codes.joinToString("\n")))
                    }
                    InsetDivider()
                    InsetActionRow(stringResource(R.string.profile_two_factor_codes_saved), IosColor.link) { scope.launch { refresh() } }
                }
            }
            notice?.let {
                Text(it, Modifier.padding(horizontal = InsetSectionDefaults.Inset), style = IosText.footnote, color = IosColor.destructive)
            }
        }
    }
    removing?.let { passkey ->
        MfaCodeDialog(
            title = stringResource(R.string.profile_two_factor_remove_passkey_title),
            text = stringResource(R.string.profile_two_factor_remove_passkey_body, passkey.name),
            submitLabel = stringResource(R.string.profile_two_factor_remove),
            onSubmit = { code ->
                AccountApi(token).removePasskey(passkey.id, code)
                removing = null
                // The dialog's scope ends with it, so the page reads the status in its own.
                scope.launch { refresh() }
            },
            onDismiss = { removing = null },
        )
    }
    confirming?.let { action ->
        val disable = action == "disable"
        MfaCodeDialog(
            title = if (disable) stringResource(R.string.profile_two_factor_turn_off_title) else stringResource(R.string.profile_two_factor_replace_codes_title),
            text = if (disable) stringResource(R.string.profile_two_factor_turn_off_body)
                else stringResource(R.string.profile_two_factor_replace_codes_body),
            submitLabel = if (disable) stringResource(R.string.profile_two_factor_turn_off) else stringResource(R.string.profile_two_factor_replace_codes),
            onSubmit = { code ->
                if (disable) {
                    AccountApi(token).disableMfa(code)
                    confirming = null
                    scope.launch { refresh() }
                } else {
                    val codes = AccountApi(token).newRecoveryCodes(code)
                    confirming = null
                    load = TwoFactorLoad.Codes(codes)
                }
            },
            onDismiss = { confirming = null },
        )
    }
}
