package ai.nuphos.android.vault

import ai.nuphos.android.vault.TeamEnvelope.Place
import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

/** The vectors are Desktop's `envelope.test.ts` and the CLI's: the same bytes must open everywhere. */
class TeamEnvelopeTest {
    private val teamKey = ByteArray(32) { 0x55 }
    private val key = { _: Int -> teamKey }
    private val at = Place("64b5f1c2e4b0a1d2c3e4f501", "message", "m-1", "text")
    private val text = "héllo, team 👋"

    private val cli = "e2e1.3.CBTrd6loKCS_Av2Nzn_gLjOapJjtZdl338f7J-zPBE9r2haB7X81doFC8PVt_v_Mlo2KQfI6J3tr3kRe0A"
    private val desktop = "e2e1.3.Dj6z4ydH9jjLo9HZg_G5nWi0ywV0gytNx9ht5GK6bYkOVF4BMwz22rS0UAn-E9TfxmNKDwFaAsAQ1Gaxnw"

    // Made here for the salt 0x44 x 16 and the nonce 0x66 x 12; Desktop's `openField` opens the same bytes.
    private val android = "e2e1.3.RERERERERERERERERERERGZmZmZmZmZmZmZmZsRceb7lUnDr_qkgIf3Gh3BoA-fgVdxS_6usVOl0ooTtkw"

    @Test fun `opens what Desktop and the CLI sealed`() {
        for (value in listOf(cli, desktop)) {
            assertEquals(3, TeamEnvelope.keyVersion(value))
            assertEquals(text, TeamEnvelope.open(key, at, value))
        }
    }

    @Test fun `seals the bytes Desktop opens`() {
        assertEquals(android, TeamEnvelope.seal(teamKey, 3, at, text, ByteArray(16) { 0x44 }, ByteArray(12) { 0x66 }))
    }

    @Test fun `a field round trips, and legacy text passes through`() {
        val value = TeamEnvelope.seal(teamKey, 1, at, "hi")
        assertEquals(2 + TeamEnvelope.OVERHEAD, Base64.getUrlDecoder().decode(value.removePrefix("e2e1.1.")).size)
        assertEquals("hi", TeamEnvelope.open(key, at, value))
        assertEquals("plain words", TeamEnvelope.open(key, at, "plain words"))
    }

    @Test fun `a value moved, changed or from a later format does not open`() {
        val value = TeamEnvelope.seal(teamKey, 1, at, "hi")
        for (moved in listOf(
            at.copy(teamId = "64b5f1c2e4b0a1d2c3e4f502"), at.copy(kind = "memory"), at.copy(recordId = "m-2"), at.copy(field = "title"),
        )) assertThrows(Exception::class.java) { TeamEnvelope.open(key, moved, value) }
        assertThrows(Exception::class.java) { TeamEnvelope.open({ ByteArray(32) { 0x66 } }, at, value) }
        assertThrows(Exception::class.java) { TeamEnvelope.open(key, at, value.dropLast(4)) }
        for (bad in listOf("e2e2.1.AAAA", "e2e1.01.AAAA", "e2e1.1001.AAAA", "e2e1.1.AA=A", "e2e1.1.AAAA", cli.dropLast(1) + "B"))
            assertThrows(bad, Exception::class.java) { TeamEnvelope.open(key, at, bad) }
        assertThrows(Exception::class.java) { TeamEnvelope.seal(teamKey, 0, at, "hi") }
        assertThrows(Exception::class.java) { TeamEnvelope.seal(teamKey, 1, at.copy(kind = "foo"), "hi") }
        assertThrows(Exception::class.java) { TeamEnvelope.seal(teamKey, 1, at.copy(recordId = "a|b"), "hi") }
    }
}
