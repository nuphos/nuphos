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
import org.junit.Assert.assertNull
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

    /** The header's count, over the rows the catalog shows for the same inputs. */
    private fun count(credentials: List<PersonalCredential>?, inventory: ConnectorInventory?, personal: Boolean) =
        ConnectorDirectory.connectedCount(ConnectorDirectory.rows(credentials, "team1", inventory, true, personal), inventory, credentials, personal)

    @Test
    fun personalServicesSitInTheirSpecCategories() {
        val categories = PersonalConnectors.all.associate { it.provider to it.category }
        assertEquals("Source control", categories["github"])
        assertEquals("Project management", categories["linear"])
        assertEquals("Email", categories["gmail"])
        assertEquals("Email", categories["outlook"])
        assertEquals("Document", categories["google-drive"])
        assertEquals("Document", categories["onedrive"])
        assertEquals("Document", categories["google-sheets"])
        assertEquals("Document", categories["google-docs"])
        assertEquals("Document", categories["google-slides"])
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
        assertEquals(inventory.rows.size, count(credentials, inventory, personal = false))
    }

    @Test
    fun connectedCountIsPerAccountAndConnection() {
        // gh1, gh2, gm1 (team1 only) and three team connections.
        assertEquals(6, count(credentials, inventory, personal = true))
        assertEquals(0, count(emptyList(), ConnectorInventory(), personal = true))
    }

    @Test
    fun inventoryNotLoadedNeitherListsTeamRowsNorCounts() {
        val unloaded = ConnectorDirectory.rows(credentials, "team1", null, administrator = true, personal = true)
        assertTrue(unloaded.none { it is ConnectorDirectory.Shared })
        assertEquals(PersonalConnectors.all.size, unloaded.size)
        assertNull(count(credentials, null, personal = true))
        // Own accounts not read yet are unknown too, unless this store lists none.
        assertNull(count(null, inventory, personal = true))
        assertEquals(inventory.rows.size, count(null, inventory, personal = false))
    }

    @Test
    fun servicesListedTwiceAreTwins() {
        assertEquals(setOf("github", "linear"), ConnectorDirectory.twins(rows()))
        assertTrue(ConnectorDirectory.twins(rows(personal = false)).isEmpty())
        assertTrue(ConnectorDirectory.twins(ConnectorDirectory.rows(credentials, "team1", null, administrator = true, personal = true)).isEmpty())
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

    @Test
    fun aChipWithoutRowsFallsBackToAll() {
        // The last "Other" binding removed: its chip goes, and the selection returns to All.
        val categories = ConnectorDirectory.categories(rows().filter { it.provider != "legacy" })
        assertFalse("Other" in categories)
        assertNull(ConnectorDirectory.kept("Other", categories))
        assertEquals("Source control", ConnectorDirectory.kept("Source control", categories))
        assertNull(ConnectorDirectory.kept(null, categories))
    }
}
