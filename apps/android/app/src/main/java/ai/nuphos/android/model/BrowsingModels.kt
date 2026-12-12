package ai.nuphos.android.model

import java.net.URI

fun providerHttpsUrl(value: String?): String? = value?.let {
    runCatching { URI(it) }.getOrNull()?.takeIf { uri ->
        uri.scheme.equals("https", true) && !uri.host.isNullOrBlank() && uri.rawUserInfo == null
    }?.toASCIIString()
}
