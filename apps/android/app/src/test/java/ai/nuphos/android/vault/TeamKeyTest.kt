package ai.nuphos.android.vault

import ai.nuphos.android.vault.TeamKey.Recipient
import ai.nuphos.android.vault.TeamKey.Version
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class TeamKeyTest {
    private val team = "64b5f1c2e4b0a1d2c3e4f501"

    /** Made by Desktop's `wrapTeamKey` for the private key 0x11 x 32, version 2 and the team key 0x77 x 32; the CLI opens it too. */
    @Test fun `opens a team key Desktop wrapped, only for its team and version`() {
        val own = ByteArray(32) { 0x11 }
        val wrapped = "7kvGc4w8myyYAnknak8z7jQscA8GeHBTif1Nh+pd023gLY5nw0pVplgHxMo6NSo3JCDJqCc9tRktb+XEoqzAJZFIFFXfXGVJqPOc8HXgrZg="
        assertArrayEquals(ByteArray(32) { 0x77 }, TeamKey.unwrap(wrapped, team, 2, own))
        assertThrows(Exception::class.java) { TeamKey.unwrap(wrapped, team, 1, own) }
        assertThrows(Exception::class.java) { TeamKey.unwrap(wrapped, "64b5f1c2e4b0a1d2c3e4f502", 2, own) }
        assertFalse(VaultCrypto.validName("nuphos-team-key/v1|$team|2"))
    }

    @Test fun `a device opens every version only once approved`() {
        val device = VaultCrypto.generateDeviceKey()
        val versions = (1..2).map { v -> Version(v, mapOf("r1" to TeamKey.wrap(ByteArray(32) { v.toByte() }, team, v, device.publicKey))) }
        val recipients = listOf(Recipient("r1", "d1", approved = true), Recipient("r2", "d2", approved = false))
        val keys = TeamKey.open(team, "d1", recipients, versions, device.privateKey)
        assertEquals(listOf(1, 2), keys.keys.toList())
        assertArrayEquals(ByteArray(32) { 2 }, keys[2])
        for (other in listOf("d2", "d3")) assertThrows(Exception::class.java) { TeamKey.open(team, other, recipients, versions, device.privateKey) }
        assertThrows(Exception::class.java) { TeamKey.open("64b5f1c2e4b0a1d2c3e4f502", "d1", recipients, versions, device.privateKey) }
    }

    @Test fun `a device's code is read back however it is typed`() {
        val device = ByteArray(32) { 0xd0.toByte() }
        val secret = byteArrayOf(1, 2, 3, 4, 5)
        assertEquals("2PRD-4PP1-9E5J-638F-0410-6105", TeamKey.code(device, secret))
        for (typed in listOf("2PRD-4PP1-9E5J-638F-0410-6105", " 2prd4ppl 9e5j638f\nO4iO 6lo5 ")) {
            val bytes = checkNotNull(TeamKey.codeBytes(typed))
            assertArrayEquals(secret, TeamKey.secretIn(bytes, device))
            assertNull(TeamKey.secretIn(bytes, ByteArray(32) { 0xd1.toByte() }))
        }
        for (typed in listOf("", "2PRD-4PP1-9E5J-638F-0410-610", "2PRD-4PP1-9E5J-638F-0410-61055", "2PRD-4PP1-9E5J-638F-0410-610U"))
            assertNull(TeamKey.codeBytes(typed))
    }
}
