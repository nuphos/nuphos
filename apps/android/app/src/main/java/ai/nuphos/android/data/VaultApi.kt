package ai.nuphos.android.data

import ai.nuphos.android.vault.TeamKeyProof
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.URLEncoder

@Serializable
/** [computer] is whether a computer holds the key; null from a backend that does not say yet. */
data class VaultDevice(val id: String, val name: String, val publicKey: String, val state: String, val computer: Boolean? = null) {
    val enrolled get() = state == "enrolled"
}

@Serializable
data class VaultItemSummary(val name: String, val updatedAt: String, val deviceIds: List<String> = emptyList())

@Serializable
data class VaultKey(val deviceId: String, val wrapped: String)

@Serializable
data class VaultItem(val ciphertext: String, val keys: List<VaultKey>, val updatedAt: String)

/** A device or computer that asked for a team's key; [state] is `pending` or `approved`. */
@Serializable
data class TeamKeyRecipient(
    val id: String, val userId: String, val deviceId: String, val name: String, val publicKey: String, val state: String,
    val computer: Boolean = false,
    /** The answer to the code this device showed. */
    val confirm: TeamKeyProof.Confirm? = null,
) {
    val approved get() = state == "approved"
}

@Serializable
data class TeamKeyWrap(val recipientId: String, val wrapped: String)

/** [wraps] holds only the ones for the caller's own approved recipients. */
@Serializable
data class TeamKeyVersion(val version: Int, val wraps: List<TeamKeyWrap> = emptyList())

/** [link] ties the versions together; null while the newest has none. */
@Serializable
data class TeamKeyState(
    val recipients: List<TeamKeyRecipient>, val versions: List<TeamKeyVersion>, val rotationRequired: Boolean = false,
    val link: String? = null,
)

/** The server is older than what this phone needs to check a team key. */
class TeamKeyServerTooOld : Exception()

@Serializable
private data class Devices(val devices: List<VaultDevice>)

@Serializable
private data class Device(val device: VaultDevice)

@Serializable
private data class Items(val items: List<VaultItemSummary>)

@Serializable
private data class ItemEnvelope(val item: VaultItem)

/**
 * The signed-in user's Vault routes (`apps/backend/src/routes/vault.ts`) and a team's key
 * (`apps/backend/src/routes/teams/vault-team-key.ts`). The backend stores only
 * ciphertext, wrapped item keys and device public keys; nothing here sees a plaintext value.
 */
class VaultApi internal constructor(private val token: String, private val client: OkHttpClient) {
    constructor(token: String) : this(token, Http.client)

    private val origin = BackendOrigin.forToken(token)

    suspend fun devices() = call<Devices>("GET", "vault/devices").devices

    suspend fun addDevice(name: String, publicKey: String) =
        call<Device>("POST", "vault/devices", buildJsonObject { put("name", name); put("publicKey", publicKey) }).device

    suspend fun approve(id: String) { call<Unit>("POST", "vault/devices/${segment(id)}/approve") }

    suspend fun removeDevice(id: String) { call<Unit>("DELETE", "vault/devices/${segment(id)}") }

    suspend fun items() = call<Items>("GET", "vault/items").items

    suspend fun item(name: String) = call<ItemEnvelope>("GET", "vault/items/${segment(name)}").item

    /** [seen] is the item's `updatedAt` as last read, null for a new one: a changed item is refused. */
    suspend fun put(name: String, ciphertext: String, keys: List<VaultKey>, seen: String?) {
        val body = buildJsonObject {
            put("ciphertext", ciphertext)
            putJsonArray("keys") { keys.forEach { add(buildJsonObject { put("deviceId", it.deviceId); put("wrapped", it.wrapped) }) } }
            put("updatedAt", seen)
        }
        call<Unit>("PUT", "vault/items/${segment(name)}", body)
    }

    suspend fun delete(name: String) { call<Unit>("DELETE", "vault/items/${segment(name)}") }

    suspend fun teamKey(teamId: String): TeamKeyState {
        val reply = call<JsonObject>("GET", teamKeyPath(teamId))
        if ("link" !in reply) throw TeamKeyServerTooOld()
        return Http.json.decodeFromJsonElement(reply)
    }

    /** Asks for the team key for [deviceId], one of the user's own enrolled devices. */
    suspend fun requestTeamKey(teamId: String, deviceId: String) {
        call<Unit>("POST", "${teamKeyPath(teamId)}/recipients", buildJsonObject { put("deviceId", deviceId) })
    }

    /**
     * [wraps] is every version of the key, by number, wrapped for that recipient. [confirm] lets it check its
     * copies, and [holder] every holder that it got them.
     */
    suspend fun approveTeamKey(teamId: String, recipientId: String, wraps: Map<Int, String>, holder: String, confirm: String) {
        val body = buildJsonObject {
            putJsonArray("wraps") { wraps.forEach { (version, wrapped) -> add(buildJsonObject { put("version", version); put("wrapped", wrapped) }) } }
            putJsonObject("proofs") { put("holder", holder); put("confirm", confirm) }
        }
        call<Unit>("POST", "${teamKeyPath(teamId)}/recipients/${segment(recipientId)}/approve", body)
    }

    /** Declines or cancels a request, or takes an approved device off later versions. */
    suspend fun removeTeamKey(teamId: String, recipientId: String) {
        call<Unit>("DELETE", "${teamKeyPath(teamId)}/recipients/${segment(recipientId)}")
    }

    private fun teamKeyPath(teamId: String) = "teams/${segment(teamId)}/vault/team-key"

    private fun segment(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    private suspend inline fun <reified T> call(method: String, path: String, body: JsonObject? = null): T =
        withContext(Dispatchers.IO) {
            val request = Request.Builder().url("$origin/$path")
                .header("Accept", "application/json")
                .header("x-atlas-client", Http.clientHeader())
                .header("Authorization", "Bearer $token")
                .method(method, if (method == "GET" || method == "DELETE") null
                    else (body?.toString() ?: "{}").toRequestBody(Http.jsonMedia))
                .build()
            client.newCall(request).execute().use { response ->
                val text = response.body.string()
                if (response.code == 401) throw NuphosApi.Failure.Unauthorized
                if (!response.isSuccessful) {
                    val error = runCatching { Http.json.parseToJsonElement(text).jsonObject["error"]?.jsonObject }.getOrNull()
                    throw NuphosApi.Failure.Http(response.code,
                        error?.get("message")?.jsonPrimitive?.contentOrNull, error?.get("code")?.jsonPrimitive?.contentOrNull)
                }
                if (T::class == Unit::class) return@use Unit as T
                try { Http.json.decodeFromString<T>(text) } catch (_: Exception) { throw NuphosApi.Failure.InvalidResponse }
            }
        }
}
