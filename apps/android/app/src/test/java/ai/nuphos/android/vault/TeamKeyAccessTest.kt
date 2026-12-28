package ai.nuphos.android.vault

import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TeamKeyRecipient
import ai.nuphos.android.data.TeamKeyState
import ai.nuphos.android.data.TeamKeyVersion
import ai.nuphos.android.data.TeamKeyWrap
import ai.nuphos.android.data.VaultApi
import ai.nuphos.android.data.VaultDevice
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class TeamKeyAccessTest {
    private val team = "64b5f1c2e4b0a1d2c3e4f501"
    private val phone = VaultCrypto.generateDeviceKey()
    private val laptop = VaultCrypto.generateDeviceKey()
    private val teamKeys = mapOf(1 to ByteArray(32) { 1 }, 2 to ByteArray(32) { 2 })

    private fun recipient(id: String, key: ByteArray, state: String) =
        TeamKeyRecipient(id, "u-$id", "d-$id", id, VaultCrypto.b64(key), state)

    private val asking = recipient("laptop", laptop.publicKey, "pending")
    private val held = TeamKeyState(
        listOf(recipient("phone", phone.publicKey, "approved"), asking),
        teamKeys.map { (v, key) -> TeamKeyVersion(v, listOf(TeamKeyWrap("phone", TeamKey.wrap(key, team, v, phone.publicKey)))) },
    )

    private val calls = mutableListOf<String>()
    private val bodies = mutableListOf<String>()
    private fun api(state: TeamKeyState = held) = VaultApi("token", OkHttpClient.Builder().addInterceptor { chain ->
        val request = chain.request()
        calls += "${request.method} ${request.url.encodedPath}"
        request.body?.let { bodies += okio.Buffer().also { b -> it.writeTo(b) }.readUtf8() }
        val reply = if (request.method == "GET") Http.json.encodeToString(TeamKeyState.serializer(), state) else "{}"
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture").body(reply.toResponseBody(Http.jsonMedia)).build()
    }.build())

    @Test fun `where the phone stands follows its device, its request and its copies`() {
        val devices = listOf(VaultDevice("d-phone", "Phone", "", "enrolled"))
        fun access(state: TeamKeyState, on: List<VaultDevice> = devices, id: String? = "d-phone") = teamKeyAccess(state, on, id)
        val pending = held.copy(recipients = listOf(recipient("phone", phone.publicKey, "pending")))
        assertEquals(TeamKeyAccess.NoTeamKey, access(held.copy(versions = emptyList())))
        assertEquals(TeamKeyAccess.NeedsVault, access(held, id = null))
        assertEquals(TeamKeyAccess.NeedsVault, access(held, on = listOf(VaultDevice("d-phone", "Phone", "", "pending"))))
        assertEquals(TeamKeyAccess.CanRequest, access(held.copy(recipients = listOf(asking))))
        assertEquals(TeamKeyAccess.Waiting, access(pending))
        assertEquals(TeamKeyAccess.Holds, access(held))
        assertEquals(TeamKeyAccess.Incomplete, access(held.copy(versions = held.versions + TeamKeyVersion(3))))
    }

    @Test fun `approving wraps every version for the device that asked`() = runTest {
        api().approveTeamKeyRequest(team, asking, "d-phone", phone.privateKey)
        val base = "/teams/$team/vault/team-key"
        assertEquals(listOf("GET $base", "POST $base/recipients/laptop/approve"), calls)
        val wraps = Http.json.parseToJsonElement(bodies.single()).jsonObject.getValue("wraps").jsonArray.map { it.jsonObject }
        assertEquals(teamKeys.keys.toList(), wraps.map { it.getValue("version").jsonPrimitive.int })
        for (wrap in wraps) {
            val version = wrap.getValue("version").jsonPrimitive.int
            assertArrayEquals(teamKeys[version], TeamKey.unwrap(wrap.getValue("wrapped").jsonPrimitive.content, team, version, laptop.privateKey))
        }
    }

    @Test fun `a request that is no longer the compared one gets nothing`() = runTest {
        val swapped = recipient("laptop", VaultCrypto.generateDeviceKey().publicKey, "pending")
        val approved = asking.copy(state = "approved")
        for (now in listOf(listOf(swapped), listOf(approved), emptyList())) {
            try {
                api(held.copy(recipients = held.recipients.take(1) + now)).approveTeamKeyRequest(team, asking, "d-phone", phone.privateKey)
                fail("approved $now")
            } catch (_: TeamKeyRequestChanged) {}
        }
        assertTrue(bodies.isEmpty())
    }

    @Test fun `a phone that cannot open its copies approves nobody`() = runTest {
        try {
            api().approveTeamKeyRequest(team, asking, "d-phone", laptop.privateKey)
            fail("approved without the key")
        } catch (_: TeamKeyUnusable) {}
        assertTrue(bodies.isEmpty())
    }

    @Test fun `vault and team key routes keep their paths`() = runTest {
        val api = api()
        api.requestTeamKey(team, "d-phone"); api.removeTeamKey(team, "laptop"); api.approve("d1"); api.delete("a b")
        assertEquals(listOf(
            "POST /teams/$team/vault/team-key/recipients", "DELETE /teams/$team/vault/team-key/recipients/laptop",
            "POST /vault/devices/d1/approve", "DELETE /vault/items/a%20b",
        ), calls)
        assertEquals("""{"deviceId":"d-phone"}""", bodies.first())
    }
}
