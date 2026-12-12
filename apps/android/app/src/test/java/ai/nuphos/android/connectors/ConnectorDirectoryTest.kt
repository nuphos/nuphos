package ai.nuphos.android.connectors

import ai.nuphos.android.model.ConnectorBinding
import ai.nuphos.android.model.ConnectorCatalog
import ai.nuphos.android.model.ConnectorDirectory
import ai.nuphos.android.model.ConnectorDirectory.Status
import ai.nuphos.android.model.ConnectorInventory
import ai.nuphos.android.model.PersonalConnectors
import ai.nuphos.android.model.PersonalCredential
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The Connectors catalog (#6415): the member's own services sit in their categories beside the
 * team's, a row needing Reconnect leads its category, and the header counts accounts, not services.
 */
class ConnectorDirectoryTest {
    private val credentials = listOf(
        PersonalCredential("gh1", "github", "octo-ada", null),
        PersonalCredential("gh2", "github", "octo-work", null),
        PersonalCredential("gm1", "gmail", "ada@example.com", "team1", reconnectRequired = true),
        PersonalCredential("gm2", "gmail", "ada@other.example", "team2"))
    private val inventory = ConnectorInventory(listOf(
        ConnectorBinding("aws", "123", "aws:123", "Production"),
        ConnectorBinding("aws", "456", "aws:456", "Staging"),
        ConnectorBinding("legacy", "x1", "legacy:x1", "Old tool")))

    private fun rows(administrator: Boolean = true, personal: Boolean = true) =
        ConnectorDirectory.rows(credentials, "team1", inventory, administrator, personal)

    @Test
    fun personalServicesSitInTheirSpecCategories() {
        val categories = PersonalConnectors.all.associate { it.provider to it.category }
        assertEquals("Source control", categories["github"])
        assertEquals("Project management", categories["linear"])
        assertEquals("Email", categories["gmail"])
        assertEquals("Email", categories["outlook"])
        assertEquals("Document", categories["google-drive"])
        assertEquals("Document", categories["onedrive"])
        assertEquals("Messaging", categories["microsoft-teams"])
        assertEquals("Project management", categories["google-calendar"])
        assertEquals("Project management", categories["outlook-calendar"])
        assertTrue(categories.values.all { it in ConnectorCatalog.categoryOrder })
    }

    @Test
    fun rowsFollowCategoryOrderWithReconnectFirst() {
        val all = rows()
        val order = all.map { ConnectorCatalog.categoryOrder.indexOf(it.category) }
        assertFalse(-1 in order)
        assertEquals(order.sorted(), order)
        val email = all.filter { it.category == "Email" }
        assertEquals("personal:gmail", email.first().key)
        assertEquals(Status.Reconnect, email.first().status)
    }

    @Test
    fun personalStatusCountsOnlyThisTeamsGoogleAccounts() {
        val byKey = rows().associateBy { it.key }
        assertEquals(Status.Connected, byKey.getValue("personal:github").status)
        assertEquals(2, (byKey.getValue("personal:github") as ConnectorDirectory.Personal).accounts.size)
        assertEquals(listOf("gm1"), (byKey.getValue("personal:gmail") as ConnectorDirectory.Personal).accounts.map { it.id })
        assertEquals(Status.Connect, byKey.getValue("personal:linear").status)
    }

    @Test
    fun teamStatusDependsOnBindingsAndRole() {
        val admin = rows().associateBy { it.key }
        assertEquals(Status.Connected, admin.getValue("team:aws").status)
        assertEquals(Status.Connect, admin.getValue("team:linode").status)
        // A provider the app does not know still lists once bound, under Other.
        assertEquals(Status.Connected, admin.getValue("team:legacy").status)
        assertEquals("Other", admin.getValue("team:legacy").category)
        val member = rows(administrator = false).associateBy { it.key }
        assertEquals(Status.AdminOnly, member.getValue("team:linode").status)
        assertEquals(Status.Connected, member.getValue("team:aws").status)
    }

    @Test
    fun withoutPersonalCredentialsOnlyTeamRowsShow() {
        assertTrue(rows(personal = false).none { it is ConnectorDirectory.Personal })
        assertEquals(inventory.rows.size, ConnectorDirectory.connectedCount(credentials, "team1", inventory, personal = false))
    }

    @Test
    fun connectedCountIsPerAccountAndConnection() {
        // gh1, gh2, gm1 (team1 only) and three team connections.
        assertEquals(6, ConnectorDirectory.connectedCount(credentials, "team1", inventory, personal = true))
        assertEquals(0, ConnectorDirectory.connectedCount(null, "team1", ConnectorInventory(), personal = true))
    }

    @Test
    fun chipAndSearchNarrowTheRows() {
        val all = rows()
        val email = ConnectorDirectory.filter(all, "Email", "")
        assertTrue(email.isNotEmpty())
        assertTrue(email.all { it.category == "Email" })
        assertEquals(listOf("personal:outlook"), ConnectorDirectory.filter(all, "Email", "outl").map { it.key })
        assertEquals(all, ConnectorDirectory.filter(all, null, "  "))
        assertTrue(ConnectorDirectory.filter(all, null, "no such service").isEmpty())
    }

    @Test
    fun chipsOfferOnlyCategoriesWithRows() {
        val categories = ConnectorDirectory.categories(rows(personal = false).filter { it.category != "Email" })
        assertFalse("Email" in categories)
        assertEquals(ConnectorCatalog.categoryOrder.filter { it in categories }, categories)
    }
}
