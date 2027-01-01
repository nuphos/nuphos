package ai.nuphos.android.ui.vault

import ai.nuphos.android.R
import ai.nuphos.android.data.VaultApi
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.vault.TeamKeys
import ai.nuphos.android.vault.VaultKeys
import ai.nuphos.android.vault.hold
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.LifecycleStartEffect
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Opens the team keys requests wait for ([TeamKeys]) while this screen shows, asking for the phone's unlock. */
@Composable
fun TeamKeyHost() {
    val auth = LocalAuthSession.current
    val context = LocalContext.current
    val unlock = stringResource(R.string.vault_unlock)
    val userId = auth.user?.id
    val token = auth.token
    LifecycleStartEffect(userId, token, context, unlock) {
        if (userId != null && token != null) TeamKeys.host = { teamId ->
            val keys = VaultKeys(context, userId)
            try {
                VaultApi(token).teamKey(teamId).hold(teamId, keys.device()?.deviceId, keys.teams) {
                    runCatching { keys.privateKey() }.getOrNull() ?: withContext(Dispatchers.Main) {
                        VaultKeys.authenticate(context, unlock)
                    }.let { unlocked -> if (unlocked) keys.privateKey() else null }
                }
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { TeamKeys.Held(emptyMap(), TeamKeys.Missing.Failed) }
        }
        onStopOrDispose { TeamKeys.host = null }
    }
}
