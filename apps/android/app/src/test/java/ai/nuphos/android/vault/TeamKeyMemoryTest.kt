package ai.nuphos.android.vault

import ai.nuphos.android.vault.TeamKeyProof.Confirm
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class TeamKeyMemoryTest {
    @get:Rule val folder = TemporaryFolder()
    private val team = "64b5f1c2e4b0a1d2c3e4f501"
    private val device = ByteArray(32) { 0xd0.toByte() }
    private val file by lazy { folder.root.resolve("team-keys.json") }
    private val memory by lazy { TeamKeyMemory(file) }

    private fun keys(vararg bytes: Int) = bytes.withIndex().associate { (i, b) -> i + 1 to ByteArray(32) { b.toByte() } }
    private fun accept(held: Map<Int, ByteArray>, confirm: Confirm? = null, link: String? = TeamKeyProof.link(held, team)) =
        memory.accept(held, team, device, link, confirm)
    private fun answer(held: Map<Int, ByteArray>, secret: ByteArray, to: ByteArray = device) =
        Confirm(held.size, TeamKeyProof.confirm(held, team, to, secret))
    private fun refused(block: () -> Unit) { assertThrows(TeamKeyUnproven::class.java) { block() } }

    /** The values every client computes alike: Desktop, iOS and the CLI check the same ones. */
    @Test fun `the proofs are the same on every client`() {
        val team = "64b000000000000000000001"
        val secret = byteArrayOf(1, 2, 3, 4, 5)
        assertEquals("54dh4apB7qqAxL5J8arKZbwfZmgWqYshHo0xo/ijZ74=", TeamKeyProof.link(keys(1, 2, 3), team))
        assertEquals("dpgI1NAi6a+8b9EXma4p9qi9Xggm9XvIIOVr0Y1c3IA=", TeamKeyProof.link(keys(1), team))
        assertEquals("+d138FV5cm1gd8M4OYoFirDKVH5Ujj0hlG9Es36rmO4=", TeamKeyProof.holder(keys(1, 2, 3), team, device))
        assertEquals("cZx4lyQ2SRdIddNlw8hzZlReYNAlT+QC7tAEGA6nW1Y=", TeamKeyProof.confirm(keys(1, 2, 3), team, device, secret))
        for (short in listOf(emptyMap(), mapOf(2 to ByteArray(32)), mapOf(1 to ByteArray(31)))) refused { TeamKeyProof.link(short, team) }
    }

    @Test fun `a phone takes the keys that answer its code`() {
        val first = memory.secret(team)
        assertEquals(5, first.size)
        assertArrayEquals(first, memory.secret(team))
        refused { accept(keys(1, 2)) }
        assertArrayEquals(first, memory.secret(team))

        // A wrong answer uses the code up.
        refused { accept(keys(1, 2), answer(keys(1, 2), first, to = ByteArray(32) { 1 })) }
        assertEquals(TeamKeyMemory.Team(), memory.team(team))
        refused { accept(keys(1, 2), answer(keys(1, 2), first)) }

        // The link has to be the one of these versions.
        val late = memory.secret(team)
        refused { accept(keys(1, 2, 3), answer(keys(1, 2), late), link = TeamKeyProof.link(keys(1, 2), team)) }

        // The answer counts also after a later version, but only with the versions it ties.
        val second = memory.secret(team)
        assertFalse(first.contentEquals(second))
        accept(keys(1, 2, 3), answer(keys(1, 2), second))
        assertEquals(TeamKeyMemory.Team(accepted = TeamKeyProof.accepted(keys(1, 2, 3))), memory.team(team))
        assertEquals(TeamKeyMemory.Team(), memory.team("another team"))
    }

    @Test fun `after that it takes only what continues from them`() {
        val confirm = answer(keys(1, 2), memory.secret(team))
        accept(keys(1, 2), confirm)
        accept(keys(1, 2, 3, 4))
        for (other in listOf(keys(1, 2, 3), keys(1, 2, 3, 9), keys(1, 2, 3, 9, 5))) refused { accept(other, confirm) }
        refused { accept(keys(1, 2, 3, 4, 5), link = TeamKeyProof.link(keys(9, 2, 3, 4, 5), team)) }
        refused { accept(keys(1, 2, 3, 4), link = null) }
        assertEquals(TeamKeyProof.accepted(keys(1, 2, 3, 4)), TeamKeyMemory(file).team(team).accepted)
    }

    @Test fun `an unreadable file counts as none`() {
        accept(keys(1), answer(keys(1), memory.secret(team)))
        file.writeText("{")
        assertEquals(TeamKeyMemory.Team(), memory.team(team))
        refused { accept(keys(1)) }
    }
}
