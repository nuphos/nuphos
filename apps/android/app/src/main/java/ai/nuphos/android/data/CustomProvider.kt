package ai.nuphos.android.data

import kotlinx.serialization.json.*

/** A runtime's own endpoint, as the computer reports it. Its key never comes back. */
data class CustomProvider(val baseUrl: String, val models: List<String>, val azure: Boolean = false, val hasKey: Boolean = true)

/** One test request to an endpoint. [reached] false leaves the rest empty. */
data class CustomProviderCheck(val host: String, val reached: Boolean, val ms: Long = 0, val failure: Failure? = null,
    val answered: Int? = null, val total: Int? = null) {
    enum class Failure { Key, Api, Redirect }
}

/** What a computer lets its people change on a runtime besides its sign-in. `agent`: its instance id, or its provider. */
interface RuntimeComputerTransport {
    /** An empty [label] goes back to the default name. */
    suspend fun rename(deviceId: String, agent: String, label: String)
    suspend fun customProvider(deviceId: String, agent: String): CustomProvider?
    suspend fun saveCustomProvider(deviceId: String, agent: String, draft: CustomProviderDraft)
    suspend fun removeCustomProvider(deviceId: String, agent: String)
    suspend fun checkCustomProvider(deviceId: String, agent: String, draft: CustomProviderDraft): CustomProviderCheck
}

/** The endpoint form, with Desktop's rules (`customProviderDraft.ts`). [savedAt] is the address the computer keeps a key for. Never saved or logged. */
data class CustomProviderDraft(val provider: String, val azure: Boolean = false, val baseUrl: String = "", val resource: String = "",
    val apiKey: String = "", val models: String = "", val savedAt: String? = null) {
    constructor(provider: String, saved: CustomProvider) : this(provider, saved.azure, if (saved.azure) "" else saved.baseUrl,
        if (saved.azure) saved.baseUrl.removePrefix("https://").removeSuffix(AZURE_HOST) else "", models = saved.models.joinToString("\n"), savedAt = saved.baseUrl.takeIf { saved.hasKey })

    override fun toString() = "CustomProviderDraft($provider)"
    val url get() = if (azure) "https://${resource.trim().lowercase()}$AZURE_HOST" else baseUrl.trim()
    val modelIds get() = models.lines().map(String::trim).filter(String::isNotEmpty).distinct()
    val offersAzure get() = provider in setOf("codex", "opencode")
    val modelsRequired get() = azure || provider == "opencode"
    /** Nothing is flagged while the scheme is still being typed. */
    val urlInvalid get() = !azure && baseUrl.isNotBlank() && !validUrl(url) &&
        listOf("https://", "http://").none { it.startsWith(baseUrl.trim(), ignoreCase = true) }
    val resourceInvalid get() = azure && resource.isNotBlank() && !resource.trim().matches(RESOURCE)
    /** The computer uses the saved key only for the server it was saved for. */
    val keepsKey get() = savedAt != null && origin(savedAt) == origin(url)
    private val keyReady get() = when {
        keepsKey -> true
        apiKey.isBlank() -> provider == "opencode" && !azure && loopback(url)
        else -> apiKey.trim().matches(Regex("\\S{1,4096}"))
    }
    val ready get() = (if (azure) resource.trim().matches(RESOURCE) else validUrl(url)) && keyReady &&
        modelIds.size <= 50 && modelIds.all { it.matches(MODEL) } && (!modelsRequired || modelIds.isNotEmpty())

    fun body(): JsonObject = buildJsonObject {
        put("baseUrl", url)
        putJsonArray("models") { modelIds.forEach { add(it) } }
        if (azure) put("type", "azure")
        if (!keepsKey && apiKey.isNotBlank()) put("apiKey", apiKey.trim())
    }

    companion object {
        private const val AZURE_HOST = ".openai.azure.com"
        private val RESOURCE = Regex("[A-Za-z0-9][A-Za-z0-9-]{1,62}")
        private val MODEL = Regex("[\\w.:/@\\[\\]-]{1,200}")
        private fun loopback(value: String) = runCatching { java.net.URI(value).host }.getOrNull() in setOf("localhost", "127.0.0.1", "[::1]")
        private fun origin(value: String) = runCatching {
            val uri = java.net.URI(value)
            Triple(uri.scheme.lowercase(), uri.host.lowercase(), uri.port.takeIf { it >= 0 } ?: if (uri.scheme.equals("https", true)) 443 else 80)
        }.getOrNull()
        fun validUrl(value: String) = runCatching {
            val uri = java.net.URI(value)
            !uri.host.isNullOrEmpty() && uri.rawUserInfo == null && (uri.scheme == "https" || uri.scheme == "http" && loopback(value))
        }.getOrDefault(false)
    }
}

/** A program that speaks ACP over stdio, for its computer's owner. Memory only: its values are never saved, logged or read back. */
data class CustomAcpDraft(val command: String = "", val args: String = "", val env: String = "") {
    override fun toString() = "CustomAcpDraft"
    val arguments get() = args.lines().filter { it.isNotBlank() }
    private val lines get() = env.lines().filter { it.isNotBlank() }
    val envInvalid get() = lines.any { !it.substringBefore('=', "").trim().matches(ENV_NAME) }
    val ready get() = command.trim().matches(ABSOLUTE) && arguments.size <= 64 && !envInvalid
    fun body(teamId: String, label: String): JsonObject = buildJsonObject {
        put("teamId", teamId); put("label", label.trim()); put("command", command.trim())
        putJsonArray("args") { arguments.forEach { add(it) } }
        putJsonObject("env") { lines.forEach { put(it.substringBefore('=').trim(), it.substringAfter('=')) } }
    }
    private companion object {
        val ENV_NAME = Regex("[A-Za-z_][A-Za-z0-9_]{0,127}")
        /** On macOS and Linux, or on Windows. */
        val ABSOLUTE = Regex("(/|[A-Za-z]:[\\\\/]|\\\\\\\\).+")
    }
}

internal fun decodeCustomProvider(value: JsonObject): CustomProvider? {
    // `provider: null` and an empty answer both mean none is set.
    val saved = if ("provider" in value) value["provider"] as? JsonObject ?: return null else value
    val url = (saved["baseUrl"] as? JsonPrimitive)?.contentOrNull ?: return null
    return CustomProvider(url, (saved["models"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty(),
        (saved["type"] as? JsonPrimitive)?.contentOrNull == "azure",
        (saved["hasKey"] as? JsonPrimitive)?.booleanOrNull != false)
}

internal fun decodeCustomProviderCheck(value: JsonObject): CustomProviderCheck = try {
    val models = value["models"] as? JsonObject
    CustomProviderCheck(requireNotNull(value["host"]?.jsonPrimitive?.contentOrNull), requireNotNull(value["reached"]?.jsonPrimitive?.booleanOrNull),
        value["ms"]?.jsonPrimitive?.doubleOrNull?.toLong() ?: 0,
        (value["failure"] as? JsonObject)?.get("reason")?.jsonPrimitive?.contentOrNull?.let {
            when (it) { "key" -> CustomProviderCheck.Failure.Key; "redirect" -> CustomProviderCheck.Failure.Redirect; else -> CustomProviderCheck.Failure.Api }
        },
        models?.get("answered")?.jsonPrimitive?.intOrNull, models?.get("total")?.jsonPrimitive?.intOrNull)
} catch (_: Exception) { throw NuphosApi.Failure.InvalidResponse }
