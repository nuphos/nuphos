package ai.nuphos.android.vault

import ai.nuphos.android.R
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TeamKeyRecipient
import ai.nuphos.android.data.TeamKeyServerTooOld
import ai.nuphos.android.data.TeamKeyState
import ai.nuphos.android.data.TeamKeyVersion
import ai.nuphos.android.data.TeamKeyWrap
import ai.nuphos.android.data.VaultApi
import ai.nuphos.android.data.VaultDevice
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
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
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class TeamKeyAccessTest {
    @get:Rule val folder = TemporaryFolder()
    private val team = "64b5f1c2e4b0a1d2c3e4f501"
    private val phone = VaultCrypto.generateDeviceKey()
    private val laptop = VaultCrypto.generateDeviceKey()
    private val teamKeys = mapOf(1 to ByteArray(32) { 1 }, 2 to ByteArray(32) { 2 })

    private val secret = byteArrayOf(1, 2, 3, 4, 5)
    private val code = TeamKey.code(laptop.publicKey, secret)
    private val memory by lazy { TeamKeyMemory(folder.root.resolve("team-keys.json")) }

    private fun recipient(id: String, key: ByteArray, state: String) =
        TeamKeyRecipient(id, "u-$id", "d-$id", id, VaultCrypto.b64(key), state)

    private val asking = recipient("laptop", laptop.publicKey, "pending")
    private val held = TeamKeyState(
        listOf(recipient("phone", phone.publicKey, "approved"), asking),
        teamKeys.map { (v, key) -> TeamKeyVersion(v, listOf(TeamKeyWrap("phone", TeamKey.wrap(key, team, v, phone.publicKey)))) },
        link = TeamKeyProof.link(teamKeys, team),
    )

    /** The phone took the first version before. */
    private fun holding() {
        val first = mapOf(1 to teamKeys.getValue(1))
        val confirm = TeamKeyProof.Confirm(1, TeamKeyProof.confirm(first, team, phone.publicKey, memory.secret(team)))
        memory.accept(first, team, phone.publicKey, TeamKeyProof.link(first, team), confirm)
    }

    private val calls = mutableListOf<String>()
    private val bodies = mutableListOf<String>()
    private fun json(state: TeamKeyState) =
        JsonObject(mapOf("link" to JsonPrimitive(state.link)) + Http.json.encodeToJsonElement(TeamKeyState.serializer(), state).jsonObject).toString()
    private fun api(state: TeamKeyState = held, reply: String = json(state)) = VaultApi("token", OkHttpClient.Builder().addInterceptor { chain ->
        val request = chain.request()
        calls += "${request.method} ${request.url.encodedPath}"
        request.body?.let { bodies += okio.Buffer().also { b -> it.writeTo(b) }.readUtf8() }
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture").body((if (request.method == "GET") reply else "{}").toResponseBody(Http.jsonMedia)).build()
    }.build())

    @Test fun `where the phone stands follows its device, its request and its copies`() {
        val devices = listOf(VaultDevice("d-phone", "Phone", "", "enrolled"))
        val accepted = TeamKeyMemory.Team(accepted = TeamKeyProof.accepted(teamKeys))
        fun access(state: TeamKeyState, on: List<VaultDevice> = devices, id: String? = "d-phone", remembered: TeamKeyMemory.Team = accepted) =
            teamKeyAccess(state, on, id, remembered)
        val pending = held.copy(recipients = listOf(recipient("phone", phone.publicKey, "pending")))
        assertEquals(TeamKeyAccess.NoTeamKey, access(held.copy(versions = emptyList())))
        assertEquals(TeamKeyAccess.NeedsVault, access(held, id = null))
        assertEquals(TeamKeyAccess.NeedsVault, access(held, on = listOf(VaultDevice("d-phone", "Phone", "", "pending"))))
        assertEquals(TeamKeyAccess.CanRequest, access(held.copy(recipients = listOf(asking))))
        assertEquals(TeamKeyAccess.Waiting, access(pending))
        assertEquals(TeamKeyAccess.Holds, access(held))
        assertEquals(TeamKeyAccess.Unchecked, access(held, remembered = TeamKeyMemory.Team(secret = "AQIDBAU=")))
        assertEquals(TeamKeyAccess.Incomplete, access(held, remembered = TeamKeyMemory.Team()))
        assertEquals(TeamKeyAccess.NeedsVersion, access(held.copy(link = null)))
        // A version after the one it took has to be checked, and one it did not take leaves it without the key.
        val first = TeamKeyMemory.Team(accepted = TeamKeyProof.accepted(mapOf(1 to teamKeys.getValue(1))))
        assertEquals(TeamKeyAccess.Unchecked, access(held, remembered = first))
        assertEquals(TeamKeyAccess.Unchecked, access(held, remembered = first.copy(refused = 1)))
        for (team in listOf(first, accepted)) assertEquals(TeamKeyAccess.Incomplete, access(held, remembered = team.copy(refused = 2)))
        assertEquals(TeamKeyAccess.Incomplete, access(held.copy(versions = held.versions + TeamKeyVersion(3))))
    }

    @Test fun `approving wraps every version for the device that asked and answers its code`() = runTest {
        holding()
        api().approveTeamKeyRequest(team, asking, code.lowercase(), "d-phone", phone.privateKey, memory)
        val base = "/teams/$team/vault/team-key"
        assertEquals(listOf("GET $base", "POST $base/recipients/laptop/approve"), calls)
        val sent = Http.json.parseToJsonElement(bodies.single()).jsonObject
        val wraps = sent.getValue("wraps").jsonArray.map { it.jsonObject }
        assertEquals(teamKeys.keys.toList(), wraps.map { it.getValue("version").jsonPrimitive.int })
        for (wrap in wraps) {
            val version = wrap.getValue("version").jsonPrimitive.int
            assertArrayEquals(teamKeys[version], TeamKey.unwrap(wrap.getValue("wrapped").jsonPrimitive.content, team, version, laptop.privateKey))
        }
        assertEquals(
            mapOf(
                "holder" to TeamKeyProof.holder(teamKeys, team, laptop.publicKey),
                "confirm" to TeamKeyProof.confirm(teamKeys, team, laptop.publicKey, secret),
            ),
            sent.getValue("proofs").jsonObject.mapValues { it.value.jsonPrimitive.content },
        )
        assertEquals(TeamKeyProof.accepted(teamKeys), memory.team(team).accepted)
    }

    private suspend fun refused(api: VaultApi, code: String = this.code): Int {
        try { api.approveTeamKeyRequest(team, asking, code, "d-phone", phone.privateKey, memory) } catch (e: TeamKeyRefused) { return e.reason }
        throw AssertionError("approved")
    }

    @Test fun `a request that is gone, or a code that is not its own, gets nothing`() = runTest {
        holding()
        fun now(vararg other: TeamKeyRecipient) = api(held.copy(recipients = held.recipients.take(1) + other))
        assertEquals(R.string.team_key_request_changed, refused(now()))
        assertEquals(R.string.team_key_request_changed, refused(now(asking.copy(state = "approved"))))
        assertEquals(R.string.team_key_code_other, refused(now(recipient("laptop", VaultCrypto.generateDeviceKey().publicKey, "pending"))))
        assertEquals(R.string.team_key_code_other, refused(api(), TeamKey.code(phone.publicKey, secret)))
        assertEquals(R.string.team_key_code_invalid, refused(api(), code.dropLast(1)))
        assertTrue(bodies.isEmpty())
    }

    @Test fun `a phone that cannot open or check its copies approves nobody`() = runTest {
        try {
            api().approveTeamKeyRequest(team, asking, code, "d-phone", phone.privateKey, memory)
            fail("approved without checking the key")
        } catch (_: TeamKeyUnproven) {}
        holding()
        try {
            api().approveTeamKeyRequest(team, asking, code, "d-phone", laptop.privateKey, memory)
            fail("approved without the key")
        } catch (_: TeamKeyUnusable) {}
        assertTrue(bodies.isEmpty())
    }

    @Test fun `keys it does not take are remembered until it takes some or asks anew`() {
        fun open(state: TeamKeyState) = state.open(team, "d-phone", phone.privateKey, memory)
        fun refused(state: TeamKeyState) {
            try { open(state); fail("took them") } catch (_: TeamKeyUnproven) {} catch (_: TeamKeyUnusable) {}
            assertEquals(2, memory.team(team).refused)
        }
        holding()
        val first = memory.team(team)
        refused(held.copy(link = "another"))
        assertEquals(first.accepted, memory.team(team).accepted)
        open(held)
        assertEquals(TeamKeyMemory.Team(accepted = TeamKeyProof.accepted(teamKeys)), memory.team(team))
        refused(held.copy(versions = held.versions.take(1) + TeamKeyVersion(2, listOf(TeamKeyWrap("phone", "AAAA")))))
        memory.secret(team)
        assertEquals(null, memory.team(team).refused)
    }

    @Test fun `a server without the link is too old, and one without a link yet is not`() = runTest {
        assertEquals(null, api(held.copy(link = null)).teamKey(team).link)
        try {
            api(reply = """{"recipients":[],"versions":[]}""").teamKey(team)
            fail("read an old server")
        } catch (_: TeamKeyServerTooOld) {}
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
