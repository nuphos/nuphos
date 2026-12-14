package ai.nuphos.android.model

/** One thing a team role may do. [minRole] is the lowest role allowed; each role can do everything the roles below it can. */
data class TeamRoleCapability(val id: String, val minRole: String)

/** Lowest first, so a role's index says which rows it reaches. */
val TEAM_ROLE_ORDER = listOf("VIEWER", "EDITOR", "ADMINISTRATOR")

/**
 * What each role may do, row for row the Desktop table in `apps/desktop/src/types/team-role-capabilities.ts`, which
 * the backend checks against the route gates (#6839). `TeamRoleCapabilitiesTest` fails when the two drift apart.
 */
val TEAM_ROLE_CAPABILITIES = listOf(
    TeamRoleCapability("view-team", "VIEWER"),
    TeamRoleCapability("chat", "VIEWER"),
    TeamRoleCapability("query-databases", "VIEWER"),
    TeamRoleCapability("use-credentials", "EDITOR"),
    TeamRoleCapability("edit-shared-work", "EDITOR"),
    TeamRoleCapability("change-databases", "EDITOR"),
    TeamRoleCapability("change-monitors", "EDITOR"),
    TeamRoleCapability("write-team-knowledge", "EDITOR"),
    TeamRoleCapability("create-triggers", "EDITOR"),
    TeamRoleCapability("rename-team", "EDITOR"),
    TeamRoleCapability("connect-integrations", "ADMINISTRATOR"),
    TeamRoleCapability("manage-members", "ADMINISTRATOR"),
    TeamRoleCapability("manage-team-settings", "ADMINISTRATOR"),
)

/** Whether [role] reaches a row that needs [minRole]; a role the app does not know reaches none. */
fun roleReaches(role: String?, minRole: String): Boolean = TEAM_ROLE_ORDER.indexOf(role) >= TEAM_ROLE_ORDER.indexOf(minRole)

/** What [role] can and can't do, each in table order. */
data class RoleCapabilities(val can: List<TeamRoleCapability>, val cannot: List<TeamRoleCapability>)

fun roleCapabilities(role: String?): RoleCapabilities =
    TEAM_ROLE_CAPABILITIES.partition { roleReaches(role, it.minRole) }.let { (can, cannot) -> RoleCapabilities(can, cannot) }
