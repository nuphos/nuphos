package ai.nuphos.android.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.time.Instant
import java.util.UUID

/** Only catalog identity and admission fields are retained, never connection defaults. */
data class AgentRuntime(val id: String, val provider: String, val label: String, val status: String, val kind: String, val deleting: Boolean = false, val signedIn: Boolean? = null, val local: RuntimeHost? = null) {
    val selectable get() = id.matches(Regex("[A-Za-z0-9_-]{1,200}")) && provider in setOf("claude-code", "codex", "grok", "antigravity", "opencode", "hermes", "dsh", "pi", "cursor", "codebuddy", "minimax", "copilot", "omp", "custom") &&
        signedIn != false && status == "active" && kind in setOf("external", "development", "local") && !deleting
}

data class RuntimeBinding(val runtimeId: String, val agentRuntime: String, val displayLabel: String? = null)

/** Authorization fields are memory-only and are removed outside the awaiting state. */
data class RuntimeLogin(val attemptId: String, val state: String, val expiresAt: Long,
    val verificationUri: String? = null, val userCode: String? = null,
    val authorizationUrl: String? = null, val codeSubmitted: Boolean = false, val step: RuntimeLoginStep? = null,
    /** Why a failed sign-in failed, as the runtime words it ("Key rejected"). */
    val error: String? = null) {
    val pending get() = state in setOf("starting", "awaiting_authorization")
    fun valid(now: Long) = now < expiresAt
    val browserUrl get() = (step?.url ?: authorizationUrl ?: verificationUri)?.takeIf(::runtimeHttpsUrl)
}
data class RuntimeLoginOption(val value: String, val label: String, val hint: String? = null)
data class RuntimeLoginStep(val kind: String, val message: String? = null, val options: List<RuntimeLoginOption> = emptyList(),
    val placeholder: String? = null, val secret: Boolean = false, val url: String? = null, val instructions: String? = null, val paste: String? = null)
fun validRuntimeAnswer(attempt: RuntimeLogin, value: String): Boolean {
    val trimmed = value.trim()
    if (trimmed.isEmpty() || trimmed.length > 4096 || trimmed.any { it == '\r' || it == '\n' || it == '\u0000' }) return false
    return when (attempt.step?.kind) {
        "choose" -> attempt.step.options.any { it.value == trimmed }
        "input" -> true
        "browser" -> attempt.step.paste in setOf("code", "address")
        null -> trimmed == RUNTIME_SIGN_OUT || validApiKey(trimmed) || attempt.authorizationUrl != null && validRuntimeCode(trimmed)
        else -> false
    }
}
/** Answers a Claude Code or Codex sign-in by removing the API key it uses. */
const val RUNTIME_SIGN_OUT = "sign-out"
val apiKeyProviders = setOf("claude-code", "codex")
/** An Anthropic key for Claude Code, an OpenAI key for Codex; with no [provider], either. */
fun validApiKey(value: String, provider: String? = null) = value.trim().matches(Regex(when (provider) {
    "claude-code" -> "sk-ant-[\\w-]{20,400}"; "codex" -> "sk-(?!ant-)[\\w-]{20,400}"; else -> "sk-[\\w-]{20,400}"
}))
fun runtimeHttpsUrl(value: String): Boolean = runCatching {
    val uri = java.net.URI(value)
    uri.scheme == "https" && !uri.host.isNullOrEmpty() && uri.rawUserInfo == null
}.getOrDefault(false)
// Mirrors the backend's AUTHORIZATION_CODE and ANTIGRAVITY_CALLBACK: Claude's `code#state`, Google's bare `4/…` code, or the loopback or callback address.
// The callback address stays within the runtime's 4096-character line: 42 for the prefix, 4054 for the query.
fun validRuntimeCode(value: String) = value.matches(Regex("^(?:[A-Za-z0-9_.~-]{1,2048}#[A-Za-z0-9_.~-]{1,512}|4/[A-Za-z0-9_-]{1,2048}|http://(?:127\\.0\\.0\\.1|localhost):\\d{1,5}/\\?[A-Za-z0-9_.~%&=/+:-]{1,4096}|https://antigravity\\.google/oauth-callback\\?[A-Za-z0-9_.~%&=/+:-]{1,4054})$"))
/**
 * Whether the page the sign-in lands on is a loopback address the person copies (`redirect_uri` starts with
 * `http://`), as Desktop's BrowserCodeEntry decides. Google's Antigravity page ends on an `https://` callback that
 * shows a code instead, so asking for an address there leaves Continue stuck (#5735). With no URL to read, the
 * step's own word stands.
 */
fun runtimeAsksForAddress(authorizeUrl: String?): Boolean {
    val redirect = authorizeUrl?.let { url ->
        runCatching {
            java.net.URI(url).rawQuery.orEmpty().split('&').map { it.split('=', limit = 2) }
                .firstOrNull { it[0] == "redirect_uri" }?.getOrNull(1)?.let { java.net.URLDecoder.decode(it, "UTF-8") }
        }.getOrNull()
    }
    return redirect == null || redirect.startsWith("http://")
}
class RuntimeLoginAbsent : Exception("No sign-in is in progress for this account.")
class RuntimeHttpFailure(val status: Int, val errorCode: String?, val serverMessage: String? = null) : Exception(serverMessage ?: "Runtime request was rejected ($status).")

interface RuntimeManagementTransport {
    suspend fun update(runtimeId: String, label: String? = null, status: String? = null): AgentRuntime
    /** True means the deletion was accepted and finishes asynchronously. */
    suspend fun remove(runtimeId: String): Boolean
}

/** [instanceId] is what leaving the new runtime's sign-in removes; every provider, Antigravity included, answers one. */
data class CreatedRuntime(val instanceId: String, val runtimeId: String, val label: String)
interface RuntimeCreationTransport {
    suspend fun create(deviceId: String, provider: String, instanceId: String, label: String): CreatedRuntime
    suspend fun discard(deviceId: String, instanceId: String)
    /** Adds the computer's one Custom ACP runtime and answers its id. */
    suspend fun createCustomAcp(deviceId: String, label: String, draft: CustomAcpDraft): String
}

interface RuntimeTransport {
    suspend fun catalog(): List<AgentRuntime>
    suspend fun start(runtimeId: String): RuntimeLogin
    suspend fun login(runtimeId: String): RuntimeLogin
    suspend fun code(runtimeId: String, attemptId: String, code: String): RuntimeLogin
    suspend fun cancel(runtimeId: String, attemptId: String)
    /** Whether the runtime's agent answers. With [wake], a paused Box is resumed so that it can. */
    suspend fun online(runtimeId: String, wake: Boolean = true): Boolean = true
}
class AgentRuntimeApi internal constructor(private val token: String, private val teamId: String, private val client: OkHttpClient) : RuntimeTransport, RuntimeManagementTransport, RuntimeCreationTransport, RuntimeComputerTransport {
    constructor(token: String, teamId: String) : this(token, teamId, Http.client)
    private val path = "teams/$teamId/agent-runtimes"
    init { require(teamId.matches(Regex("[a-fA-F0-9]{24}"))) }
    private fun devicePath(id: String): String {
        require(id.isNotBlank() && id.length <= 200)
        val segment = java.net.URLEncoder.encode(id, "UTF-8").replace("+", "%20")
        return "agent/devices/$segment/agents"
    }
    override suspend fun create(deviceId: String, provider: String, instanceId: String, label: String): CreatedRuntime {
        require(provider in ai.nuphos.android.session.NewRuntime.providers); attempt(instanceId)
        require(label.trim().length in 1..100)
        val result = execute(devicePath(deviceId), "POST", buildJsonObject {
            put("teamId", teamId); put("provider", provider); put("instanceId", instanceId); put("label", label.trim())
        }.toString(), 201)
        fun field(key: String) = (result[key] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: throw NuphosApi.Failure.InvalidResponse
        val returned = field("instanceId")
        val runtime = field("runtimeId")
        if (returned != instanceId || !runtime.matches(Regex("[A-Za-z0-9_-]{1,200}"))) throw NuphosApi.Failure.InvalidResponse
        return CreatedRuntime(returned, runtime, field("label"))
    }
    override suspend fun discard(deviceId: String, instanceId: String) {
        attempt(instanceId)
        removeLocal(deviceId, instanceId)
    }
    override suspend fun createCustomAcp(deviceId: String, label: String, draft: CustomAcpDraft): String {
        require(draft.ready && label.trim().length in 1..100)
        val (_, result) = executeResponse("${devicePath(deviceId)}/custom", "PUT", draft.body(teamId, label).toString(), 201, readTimeoutSeconds = 90)
        return (result["runtimeId"] as? JsonPrimitive)?.contentOrNull ?: throw NuphosApi.Failure.InvalidResponse
    }
    override suspend fun rename(deviceId: String, agent: String, label: String) {
        require(label.trim().length <= 100)
        execute(agentPath(deviceId, agent), "PATCH", buildJsonObject { put("teamId", teamId); put("label", label.trim()) }.toString(), 200)
    }
    override suspend fun customProvider(deviceId: String, agent: String): CustomProvider? =
        decodeCustomProvider(execute("${agentPath(deviceId, agent)}/custom-provider?teamId=$teamId", "GET", expected = 200))
    override suspend fun saveCustomProvider(deviceId: String, agent: String, draft: CustomProviderDraft) {
        executeResponse("${agentPath(deviceId, agent)}/custom-provider", "PUT", providerBody(draft), 200, 204, readTimeoutSeconds = 60)
    }
    override suspend fun removeCustomProvider(deviceId: String, agent: String) {
        executeResponse("${agentPath(deviceId, agent)}/custom-provider?teamId=$teamId", "DELETE", expected = 204, alternate = 200, readTimeoutSeconds = 60)
    }
    override suspend fun checkCustomProvider(deviceId: String, agent: String, draft: CustomProviderDraft): CustomProviderCheck =
        decodeCustomProviderCheck(executeResponse("${agentPath(deviceId, agent)}/custom-provider/check", "POST", providerBody(draft), 200, readTimeoutSeconds = 60).second)
    private fun providerBody(draft: CustomProviderDraft) = JsonObject(draft.body() + ("teamId" to JsonPrimitive(teamId))).toString()
    private fun agentPath(deviceId: String, agent: String): String {
        require(agent.matches(Regex("[A-Za-z0-9_-]{1,200}")))
        return "${devicePath(deviceId)}/$agent"
    }
    /**
     * Removes a computer runtime via `DELETE /agent/devices/:deviceId/agents/:agent?teamId=...[&force=true]`.
     * [agent] is an added runtime's `instanceId`, or the provider slug for the computer's default runtime.
     */
    suspend fun removeLocal(deviceId: String, agent: String, force: Boolean = false) {
        val query = "teamId=${teamId}${if (force) "&force=true" else ""}"
        executeResponse("${agentPath(deviceId, agent)}?$query", "DELETE", expected = 204, readTimeoutSeconds = 60)
    }
    override suspend fun catalog(): List<AgentRuntime> {
        val list = execute(path, "GET", expected = 200)["runtimes"] as? JsonArray ?: throw NuphosApi.Failure.InvalidResponse
        return list.map(::decodeRuntime).also { if (it.map { item -> item.id }.distinct().size != it.size) throw NuphosApi.Failure.InvalidResponse }
    }
    /** Only a runtime with free credit is asked for its model; one that cannot say loses the credit. */
    suspend fun quotas(): Map<String, RuntimeQuota> = decodeRuntimeQuotas(execute("$path/quota", "GET", expected = 200))
        .mapValues { (id, quota) -> if (quota.reportsFreeCredit) quota.spentBy(model(id)) else quota }
    private suspend fun model(runtimeId: String): String? = try {
        val segment = java.net.URLEncoder.encode(runtimeId, "UTF-8").replace("+", "%20")
        Http.json.decodeFromJsonElement<SessionConfigState>(execute("$path/$segment/model-config", "GET", expected = 200))
            .options.firstOrNull { it.kind == "model" }?.currentValue
    } catch (e: Exception) {
        if (e is kotlinx.coroutines.CancellationException || e is NuphosApi.Failure.Unauthorized) throw e
        null
    }
    /** `metrics`: asks every online host to sample, which only a meters view needs. */
    suspend fun devices(metrics: Boolean = true): List<RuntimeDevice> =
        decodeRuntimeDevices(execute("agent/devices?teamId=${teamId}${if (metrics) "&metrics=true" else ""}", "GET", expected = 200))
    override suspend fun update(runtimeId: String, label: String?, status: String?): AgentRuntime {
        require(label != null || status != null)
        require(label == null || label.trim().length in 1..120)
        require(status == null || status in setOf("active", "disabled"))
        return decodeRuntime(execute(runtimePath(runtimeId), "PATCH", buildJsonObject {
            label?.let { put("label", it.trim()) }; status?.let { put("status", it) }
        }.toString(), 200))
    }
    override suspend fun remove(runtimeId: String): Boolean {
        val (status, result) = executeResponse(runtimePath(runtimeId), "DELETE", expected = 204, alternate = 202)
        if (status == 204) return false
        if (result["status"]?.jsonPrimitive?.contentOrNull != "deleting") throw NuphosApi.Failure.InvalidResponse
        return true
    }
    private fun runtimePath(id: String): String { require(id.matches(Regex("[A-Za-z0-9_-]{1,200}"))); return "$path/$id" }
    private fun loginPath(id: String): String { require(id.matches(Regex("[A-Za-z0-9_-]{1,200}"))); return "$path/$id/login" }
    override suspend fun online(runtimeId: String, wake: Boolean): Boolean =
        execute("${runtimePath(runtimeId)}/status${if (wake) "?wake=1" else ""}", "GET", expected = 200)["online"]
            ?.let { it as? JsonPrimitive }?.booleanOrNull ?: throw NuphosApi.Failure.InvalidResponse
    /** The software on the runtime's computer, which every runtime on it reports alike; null while the computer reports none. */
    suspend fun computerUpdate(runtimeId: String): ComputerUpdate.Update? =
        ComputerUpdate.decode(execute("${runtimePath(runtimeId)}/status", "GET", expected = 200))
    /** Installs one [target] from `runtimeUpdate.targets`: the runtime restarts Nuphos on the computer, a CLI only that CLI. */
    suspend fun updateComputer(runtimeId: String, target: String) {
        require(target.matches(Regex("[a-z0-9-]{1,64}")))
        execute("${runtimePath(runtimeId)}/update", "POST", buildJsonObject { put("target", target) }.toString(), 202)
    }
    override suspend fun start(runtimeId: String) = decodeLogin(execute(loginPath(runtimeId), "POST", "", 202))
    override suspend fun login(runtimeId: String) = decodeLogin(execute(loginPath(runtimeId), "GET", expected = 200))
    override suspend fun code(runtimeId: String, attemptId: String, code: String): RuntimeLogin {
        require(code.trim().isNotEmpty() && code.trim().length <= 4096 && code.none { it == '\r' || it == '\n' || it == '\u0000' }); attempt(attemptId)
        return decodeLogin(execute("${loginPath(runtimeId)}/code", "POST", buildJsonObject {
            put("attemptId", attemptId); put("code", code.trim())
        }.toString(), 200))
    }
    override suspend fun cancel(runtimeId: String, attemptId: String) {
        attempt(attemptId)
        execute(loginPath(runtimeId), "DELETE", buildJsonObject { put("attemptId", attemptId) }.toString(), 204)
    }
    private fun attempt(id: String) { require(runCatching { UUID.fromString(id).toString() == id.lowercase() }.getOrDefault(false)) }
    private fun decodeRuntime(value: JsonElement): AgentRuntime = try {
        val obj = value.jsonObject
        fun field(name: String) = (obj[name] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: throw NuphosApi.Failure.InvalidResponse
        AgentRuntime(field("id"), field("provider"), field("label"), field("status"), field("kind"),
            (obj["deletion"] as? JsonObject)?.get("state")?.jsonPrimitive?.contentOrNull == "deleting",
            (obj["local"] as? JsonObject)?.get("signedIn")?.jsonPrimitive?.booleanOrNull,
            (obj["local"] as? JsonObject)?.let { local -> RuntimeHost(
                local["deviceId"]?.jsonPrimitive?.contentOrNull, local["deviceLabel"]?.jsonPrimitive?.contentOrNull,
                local["online"]?.jsonPrimitive?.booleanOrNull,
                (local["agentLabel"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() },
                (local["instanceId"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() },
                local["box"] is JsonObject,
                apiKey = (local["apiKey"] as? JsonPrimitive)?.booleanOrNull == true,
                customProvider = (local["customProvider"] as? JsonPrimitive)?.contentOrNull, probeError = (local["probeError"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }) })
            .also { if (!it.id.matches(Regex("[A-Za-z0-9_-]{1,200}"))) throw NuphosApi.Failure.InvalidResponse }
    } catch (_: Exception) { throw NuphosApi.Failure.InvalidResponse }
    private fun decodeLogin(obj: JsonObject): RuntimeLogin = try {
        fun field(name: String) = (obj[name] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val id = field("attemptId") ?: throw NuphosApi.Failure.InvalidResponse; attempt(id)
        val state = field("state") ?: throw NuphosApi.Failure.InvalidResponse
        if (state !in setOf("starting", "awaiting_authorization", "connected", "signed_out", "failed", "cancelled")) throw NuphosApi.Failure.InvalidResponse
        val expiry = Instant.parse(field("expiresAt")).toEpochMilli()
        RuntimeLogin(id, state, expiry,
            if (state == "awaiting_authorization") field("verificationUri") else null,
            if (state == "awaiting_authorization") field("userCode") else null,
            if (state == "awaiting_authorization") field("authorizationUrl") else null,
            state == "awaiting_authorization" && obj["codeSubmitted"]?.jsonPrimitive?.booleanOrNull == true,
            if (state == "awaiting_authorization") decodeStep(obj["step"]) else null,
            if (state == "failed") field("error")?.takeIf { it.length <= 500 } else null)
    } catch (_: Exception) { throw NuphosApi.Failure.InvalidResponse }
    private fun decodeStep(value: JsonElement?): RuntimeLoginStep? {
        if (value == null || value is JsonNull) return null
        val obj = value.jsonObject
        fun text(name: String) = obj[name]?.jsonPrimitive?.contentOrNull
        val kind = text("kind") ?: throw NuphosApi.Failure.InvalidResponse
        if (kind !in setOf("choose", "input", "browser")) throw NuphosApi.Failure.InvalidResponse
        val options = (obj["options"] as? JsonArray)?.map { item ->
            val row = item.jsonObject
            RuntimeLoginOption(row["value"]?.jsonPrimitive?.contentOrNull ?: throw NuphosApi.Failure.InvalidResponse,
                row["label"]?.jsonPrimitive?.contentOrNull ?: throw NuphosApi.Failure.InvalidResponse,
                row["hint"]?.jsonPrimitive?.contentOrNull)
        }.orEmpty()
        if (options.size > 1000 || options.map { it.value }.distinct().size != options.size || options.any { it.value.length !in 1..4096 || it.label.length !in 1..4096 }) throw NuphosApi.Failure.InvalidResponse
        return RuntimeLoginStep(kind, text("message"), if (kind == "choose") options else emptyList(), text("placeholder"), kind == "input" && obj["secret"]?.jsonPrimitive?.booleanOrNull == true,
            if (kind == "browser") text("url") else null, text("instructions"), if (kind == "browser") text("paste") else null)
    }
    private suspend fun execute(path: String, method: String, body: String? = null, expected: Int): JsonObject =
        executeResponse(path, method, body, expected).second
    private suspend fun executeResponse(path: String, method: String, body: String? = null, expected: Int, alternate: Int? = null, readTimeoutSeconds: Long? = null): Pair<Int, JsonObject> = withContext(Dispatchers.IO) {
        val request = Request.Builder().url("${NuphosApi.baseUrl(token)}/$path")
            .header("Authorization", "Bearer $token").header("Accept", "application/json")
            .header("x-atlas-client", Http.clientHeader()).method(method, body?.toRequestBody(Http.jsonMedia)).build()
        val callClient = readTimeoutSeconds?.let { client.newBuilder().readTimeout(it, java.util.concurrent.TimeUnit.SECONDS).build() } ?: client
        callClient.newCall(request).execute().use { response ->
            val text = response.body.string()
            if (response.code == 401) throw NuphosApi.Failure.Unauthorized
            if (!response.isSuccessful) {
                val code = runCatching { Http.json.parseToJsonElement(text).jsonObject["error"]?.jsonObject?.get("code")?.jsonPrimitive?.contentOrNull }.getOrNull()
                if (response.code == 404 && code == "runtime_login_not_found") throw RuntimeLoginAbsent()
                val message = runCatching { Http.json.parseToJsonElement(text).jsonObject["error"]?.jsonObject?.get("message")?.jsonPrimitive?.contentOrNull }.getOrNull()
                throw RuntimeHttpFailure(response.code, code, message)
            }
            if (response.code != expected && response.code != alternate) throw NuphosApi.Failure.InvalidResponse
            val result = if (response.code == 204) JsonObject(emptyMap()) else try { Http.json.parseToJsonElement(text).jsonObject }
            catch (_: Exception) { throw NuphosApi.Failure.InvalidResponse }
            response.code to result
        }
    }
}
