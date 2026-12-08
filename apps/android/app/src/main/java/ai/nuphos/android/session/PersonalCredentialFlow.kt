package ai.nuphos.android.session

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import java.net.URI
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import kotlinx.coroutines.flow.MutableStateFlow

/**
 * The return of a sign-in to the member's own account (Gmail, Google Drive, Google Calendar): the
 * backend ends it on `nuphos://personal-credential?provider&state&code`, or with `error`, as the
 * desktop's Connectors page and iOS `ConnectorsStore.connectPersonal` receive it.
 */
object PersonalCredentialCallback {
    const val HOST = "personal-credential"

    fun isUri(value: String): Boolean = runCatching { URI(value).let { it.scheme == "nuphos" && it.host == HOST } }.getOrDefault(false)

    /** The return's query, or null when it is not one or repeats a key. */
    fun query(value: String): Map<String, String>? = runCatching {
        val uri = URI(value)
        if (uri.scheme != "nuphos" || uri.host != HOST || uri.userInfo != null || uri.port != -1 ||
            !uri.path.isNullOrEmpty() || uri.fragment != null) return null
        val pairs = uri.rawQuery.orEmpty().split('&').filter(String::isNotEmpty).map { part ->
            val pair = part.split('=', limit = 2)
            URLDecoder.decode(pair[0], StandardCharsets.UTF_8) to URLDecoder.decode(pair.getOrElse(1) { "" }, StandardCharsets.UTF_8)
        }
        if (pairs.map { it.first }.toSet().size != pairs.size) return null
        pairs.toMap()
    }.getOrNull()
}

/** Activity dispatch clears its Intent; [PersonalCredentialReturns] takes this single-use value. */
object PersonalCredentialIntents {
    val callback = MutableStateFlow<String?>(null)

    fun dispatch(uri: String): Boolean {
        if (!PersonalCredentialCallback.isUri(uri)) return false
        callback.value = uri
        return true
    }
}

/** How a personal sign-in ended. A sign-in closed without finishing is [Cancelled] and says nothing, as iOS. */
sealed interface PersonalSignIn {
    data object Saved : PersonalSignIn
    data object Cancelled : PersonalSignIn
    data class Failed(val message: String) : PersonalSignIn
}

/**
 * Hands each `nuphos://personal-credential` return to [connectors], as Home does the team
 * connector's: the sign-in completes even when the screen that started it is gone.
 */
@Composable
fun PersonalCredentialReturns(connectors: ConnectorsStore) {
    LaunchedEffect(connectors) {
        PersonalCredentialIntents.callback.collect { uri ->
            if (uri != null) {
                PersonalCredentialIntents.callback.value = null
                connectors.handlePersonalCallback(uri)
            }
        }
    }
}
