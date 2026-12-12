package ai.nuphos.android.model

/**
 * The Connectors catalog (#6415): every service the member can connect as themselves (#6414) beside
 * the ones the team shares, each in its category, with one status a row shows as its pill.
 */
object ConnectorDirectory {
    enum class Status { Connect, Connected, Reconnect, AdminOnly }

    sealed interface Row {
        val provider: String
        val title: String
        val category: String
        val status: Status
        val key: String
    }

    /** A service the member signs in to: Reconnect when the provider refused any of its accounts. */
    data class Personal(val entry: PersonalConnectors.Entry, val accounts: List<PersonalCredential>) : Row {
        override val provider get() = entry.provider
        override val title get() = entry.title
        override val category get() = entry.category
        override val key get() = "personal:$provider"
        override val status get() = when {
            accounts.any { it.reconnectRequired } -> Status.Reconnect
            accounts.isNotEmpty() -> Status.Connected
            else -> Status.Connect
        }
    }

    /** A team connector: only an administrator connects one the team has not yet. */
    data class Shared(val connector: ConnectorProvider, val bindings: List<ConnectorBinding>, val administrator: Boolean) : Row {
        override val provider get() = connector.key
        override val title get() = connector.title
        // As Shared with the team groups it: a provider this app does not know goes under Other.
        override val category get() = if (ConnectorCatalog.named(connector.key) == null) "Other" else connector.category
        override val key get() = "team:$provider"
        override val status get() = when {
            bindings.isNotEmpty() -> Status.Connected
            administrator -> Status.Connect
            else -> Status.AdminOnly
        }
    }

    /**
     * Every row in category order. Within a category a row needing Reconnect comes first, then the
     * member's own services, then the team's; a team service the app cannot add appears once bound.
     * Without a loaded [inventory] (null) the team's rows are left out rather than read as unbound.
     */
    fun rows(credentials: List<PersonalCredential>?, teamId: String?, inventory: ConnectorInventory?,
             administrator: Boolean, personal: Boolean): List<Row> {
        val own = if (personal) PersonalConnectors.all.map { Personal(it, PersonalConnectors.accounts(credentials, it.provider, teamId)) } else emptyList()
        if (inventory == null) return order(own)
        val bound = inventory.rows.groupBy { it.provider }
        val shared = ConnectorCatalog.all.mapNotNull { provider ->
            val bindings = bound[provider.key].orEmpty()
            if (bindings.isEmpty() && !provider.canAdd) null else Shared(provider, bindings, administrator)
        } + bound.filterKeys { ConnectorCatalog.named(it) == null }.map { (key, bindings) -> Shared(ConnectorProvider(key, key), bindings, administrator) }
        return order(own + shared)
    }

    private fun order(all: List<Row>) = ConnectorCatalog.categoryOrder.flatMap { category ->
        all.filter { it.category == category }
            .sortedBy { if (it.status == Status.Reconnect) 0 else 1 }
    }

    /** Services listed both as the member's own and as the team's, whose rows must say which is which. */
    fun twins(rows: List<Row>) = rows.groupBy { it.provider }.filterValues { group -> group.any { it is Personal } && group.any { it is Shared } }.keys

    /** The rows a category chip ([category] null for All) and the search box leave. */
    fun filter(rows: List<Row>, category: String?, query: String): List<Row> {
        val needle = query.trim()
        return rows.filter { row ->
            (category == null || row.category == category) &&
                (needle.isEmpty() || row.title.contains(needle, ignoreCase = true) || row.provider.contains(needle, ignoreCase = true))
        }
    }

    /** The categories the chips offer: only those with a row, in catalog order. */
    fun categories(rows: List<Row>) = ConnectorCatalog.categoryOrder.filter { category -> rows.any { it.category == category } }

    /** The chip still offered after [categories] changed: [category], or All (null) once it has no rows. */
    fun kept(category: String?, categories: List<String>) = category?.takeIf { it in categories }

    /**
     * The header's count over [rows]: each of the member's own accounts and each team connection, not each service.
     * Null while either side is unknown (an unloaded [inventory], or own [credentials] not read), not 0.
     */
    fun connectedCount(rows: List<Row>, inventory: ConnectorInventory?, credentials: List<PersonalCredential>?, personal: Boolean): Int? {
        if (inventory == null || (personal && credentials == null)) return null
        return rows.sumOf { row -> when (row) { is Personal -> row.accounts.size; is Shared -> row.bindings.size } }
    }
}
