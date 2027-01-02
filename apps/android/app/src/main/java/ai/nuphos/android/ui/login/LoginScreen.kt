package ai.nuphos.android.ui.login

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosFilledButton
import ai.nuphos.android.ui.components.NuphosSpinner
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.ui.unit.sp
import androidx.compose.ui.graphics.Color
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ButtonDefaults
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.key
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import ai.nuphos.android.R
import ai.nuphos.android.data.NuphosWeb
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.ui.LocalAuthSession

/** Social providers offered by the server, discovered on each visit like iOS. */
internal sealed interface ProviderOptions {
    data object Loading : ProviderOptions
    data object Failed : ProviderOptions
    data class Ready(val options: NuphosWeb.SocialOptions) : ProviderOptions
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun LoginScreen(
    modifier: Modifier = Modifier,
    /** Back to the welcome the form came from; without it, adding an account goes back to the current one. */
    onBack: (() -> Unit)? = null,
    loadProviders: suspend () -> NuphosWeb.SocialOptions = { withContext(Dispatchers.IO) { NuphosWeb.availableProviders() } },
) {
    val auth = LocalAuthSession.current
    val activity = LocalActivity.current
    val scope = rememberCoroutineScope()
    val origin = auth.serverOrigin
    var showServer by remember { mutableStateOf(false) }
    var options by remember(origin) { mutableStateOf<ProviderOptions>(ProviderOptions.Loading) }
    fun refresh() {
        val expectedOrigin = origin
        options = ProviderOptions.Loading
        scope.launch {
            val loaded = try { ProviderOptions.Ready(loadProviders()) }
            catch (e: CancellationException) { throw e }
            catch (_: Exception) { ProviderOptions.Failed }
            if (auth.serverOrigin == expectedOrigin) options = loaded
        }
    }
    LaunchedEffect(origin) { refresh() }
    val busy = auth.state is AuthSession.State.SigningIn
    val palette = loginPalette()
    Box(modifier.fillMaxSize().background(palette.canvas)) {
        val challenge = auth.mfaChallenge
        val back = onBack ?: if (auth.addingFrom != null) auth::cancelAddAccount else null
        if (challenge != null) MfaLoginContent(auth) else key(origin) {
            EmailLoginContent(
                busy = busy,
                error = (auth.state as? AuthSession.State.SignedOut)?.error,
                onSubmit = auth::emailSignIn,
                onPasswordSubmit = auth::passwordSignIn,
                onCancel = auth::cancelCredentialSignIn,
                onDismissError = auth::dismissSignInError,
                header = {
                    Box(Modifier.fillMaxWidth()) {
                        Column(Modifier.fillMaxWidth().padding(top = LoginMetrics.HeaderTop), horizontalAlignment = Alignment.CenterHorizontally) {
                            Image(painterResource(R.drawable.nuphos_lockup), contentDescription = stringResource(R.string.app_name), modifier = Modifier.height(LoginMetrics.LogoHeight))
                            Spacer(Modifier.height(8.dp))
                            Text(stringResource(R.string.welcome_body), style = LoginText.Subheadline,
                                color = palette.body, textAlign = TextAlign.Center)
                            if (auth.savedAccounts.isNotEmpty()) {
                                Spacer(Modifier.height(LoginMetrics.SectionSpacing))
                                Surface(shape = RoundedCornerShape(16.dp), color = palette.surface) {
                                    ai.nuphos.android.ui.profile.SavedAccountsList(auth, allowAdding = false)
                                }
                            }
                        }
                    }
                },
                alternatives = {
                    when (val current = options) {
                        ProviderOptions.Loading -> Box(Modifier.fillMaxWidth().heightIn(min = LoginMetrics.TouchTarget), contentAlignment = Alignment.Center) {
                            NuphosSpinner(Modifier.size(24.dp), color = palette.heading)
                        }
                        ProviderOptions.Failed -> NuphosTextButton(onClick = ::refresh, enabled = !busy,
                            colors = ButtonDefaults.textButtonColors(contentColor = palette.label),
                            modifier = Modifier.align(Alignment.CenterHorizontally).heightIn(min = LoginMetrics.TouchTarget)) {
                            Text(stringResource(R.string.shell_retry_sign_in_options), style = LoginText.Footnote)
                        }
                        is ProviderOptions.Ready -> if (current.options.providers.isNotEmpty()) {
                            Row(Modifier.fillMaxWidth().padding(vertical = 4.dp).height(20.dp), verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(LoginMetrics.FormSpacing)) {
                                HorizontalDivider(Modifier.weight(1f), thickness = 1.dp, color = palette.separator)
                                Text(stringResource(R.string.shell_or), style = LoginText.Footnote, color = palette.body)
                                HorizontalDivider(Modifier.weight(1f), thickness = 1.dp, color = palette.separator)
                            }
                            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) { current.options.providers.forEach { provider ->
                                // As on iOS: filled buttons with the provider's mark; SSO is named by the server.
                                NuphosFilledButton(
                                    onClick = { activity?.let { auth.signIn(it, provider) } },
                                    enabled = !busy && activity != null,
                                    shape = LoginMetrics.ButtonShape,
                                    // iOS: the native Apple button is white on dark and black on light; Google and SSO are the ink button.
                                    colors = if (provider == NuphosWeb.Provider.Apple)
                                        palette.filledButton(if (palette.dark) Color.White else Color.Black, if (palette.dark) Color.Black else Color.White)
                                    else palette.filledButton(),
                                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                                    modifier = Modifier.fillMaxWidth().heightIn(min = if (provider == NuphosWeb.Provider.Oidc) LoginMetrics.PrimaryHeight else LoginMetrics.SocialHeight),
                                ) {
                                    Icon(when (provider) {
                                        NuphosWeb.Provider.Apple -> painterResource(R.drawable.login_apple)
                                        NuphosWeb.Provider.Google -> painterResource(R.drawable.login_google)
                                        NuphosWeb.Provider.Oidc -> painterResource(R.drawable.composer_lucide_key_round)
                                    }, contentDescription = null, modifier = Modifier.size(when (provider) {
                                        NuphosWeb.Provider.Google -> 16.dp
                                        NuphosWeb.Provider.Oidc -> 20.dp
                                        NuphosWeb.Provider.Apple -> 18.dp
                                    }))
                                    Spacer(Modifier.width(12.dp))
                                    Text(if (provider == NuphosWeb.Provider.Apple) stringResource(R.string.shell_continue_with_apple)
                                        else stringResource(R.string.shell_continue_with,
                                            if (provider == NuphosWeb.Provider.Oidc) current.options.oidcName else provider.title),
                                        style = if (provider == NuphosWeb.Provider.Apple) LoginText.Button.copy(fontSize = 17.sp, lineHeight = 22.sp) else LoginText.Button)
                                }
                            } }
                        }
                    }
                },
            )
        }
        if (challenge == null) Row(Modifier.fillMaxWidth().statusBarsPadding().padding(top = LoginMetrics.ToolbarTop, start = LoginMetrics.ToolbarMargin, end = LoginMetrics.ToolbarMargin),
            horizontalArrangement = Arrangement.SpaceBetween) {
            if (back != null) LoginToolbarButton(R.drawable.login_chevron_left, stringResource(R.string.chats_back), !busy, back) else Spacer(Modifier)
            LoginToolbarButton(R.drawable.login_settings, stringResource(R.string.shell_server_settings), !busy, { showServer = true })
        }
        if (showServer && !busy) ServerSettings(origin, auth::selectServer, onDismiss = { showServer = false })
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun SplashScreen(modifier: Modifier = Modifier) {
    Box(
        modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background),
        contentAlignment = Alignment.Center,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Image(painterResource(R.drawable.nuphos_icon), contentDescription = null, modifier = Modifier.size(72.dp))
            Spacer(Modifier.height(24.dp))
            NuphosSpinner()
        }
    }
}

/** The last step of a sign-in to an account with two-factor authentication on. */
@Composable
private fun MfaLoginContent(auth: ai.nuphos.android.session.AuthSession) {
    androidx.activity.compose.BackHandler { auth.cancelMfa() }
    val palette = loginPalette()
    var recovery by remember { mutableStateOf(false) }
    // As iOS `mfaScreen`: a 24 point padded column of title, subtitle and the code entry under the navigation bar's back button.
    Box(Modifier.fillMaxSize().background(palette.canvas), contentAlignment = Alignment.TopCenter) {
    Column(Modifier.systemBarsPadding().imePadding().padding(top = LoginMetrics.ToolbarInset).widthIn(max = LoginMetrics.ContentMaxWidth).fillMaxWidth()
        .verticalScroll(rememberScrollState()).padding(LoginMetrics.SectionSpacing),
        verticalArrangement = Arrangement.spacedBy(LoginMetrics.SectionSpacing)) {
        Column(verticalArrangement = Arrangement.spacedBy(LoginMetrics.LabelSpacing)) {
            Text(stringResource(R.string.shell_two_factor_title), style = LoginText.Title, color = palette.heading)
            Text(stringResource(if (recovery) R.string.shell_two_factor_recovery_body else R.string.shell_two_factor_body),
                style = LoginText.Body, color = palette.body, modifier = Modifier.testTag("mfa.subtitle"))
        }
        val activity = androidx.activity.compose.LocalActivity.current
        val expiredMessage = stringResource(R.string.shell_sign_in_expired)
        ai.nuphos.android.ui.MfaCodeForm(stringResource(R.string.sign_in), onSubmit = { code ->
            kotlinx.coroutines.suspendCancellableCoroutine<Unit> { done ->
                // A refused code comes back here; a success leaves this screen.
                auth.verifyMfa(code) { message -> done.resumeWith(Result.failure(Exception(message))) }
            }
        }, passkey = if (activity == null || !ai.nuphos.android.data.Passkeys.available(activity)) null else ({
            val challenge = auth.mfaChallenge ?: throw IllegalStateException(expiredMessage)
            val answer = ai.nuphos.android.data.Passkeys.answer(
                activity, ai.nuphos.android.data.AccountApi("").signInPasskeyOptions(challenge),
            )
            kotlinx.coroutines.suspendCancellableCoroutine<Unit> { done ->
                auth.verifyMfaPasskey(answer) { message -> done.resumeWith(Result.failure(Exception(message))) }
            }
        }), onRecoveryChange = { recovery = it })
    }
    Row(Modifier.fillMaxWidth().statusBarsPadding().padding(top = LoginMetrics.ToolbarTop, start = LoginMetrics.ToolbarMargin, end = LoginMetrics.ToolbarMargin)) {
        LoginToolbarButton(R.drawable.login_chevron_left, stringResource(R.string.chats_back), true, auth::cancelMfa)
    }
    }
}
