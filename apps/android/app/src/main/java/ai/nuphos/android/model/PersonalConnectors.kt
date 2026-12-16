package ai.nuphos.android.model

import ai.nuphos.android.R
import ai.nuphos.android.data.JsonValue
import androidx.annotation.StringRes

/**
 * The member's own accounts the Connectors page lists under My connections, as Desktop's
 * `PERSONAL_CONNECTORS`: the list lives in the app, so a provider added there is added here too.
 */
object PersonalConnectors {
    /** [category] is one of [ConnectorCatalog.categoryOrder], so the catalog lists the service beside the team's. */
    class Entry(val provider: String, val title: String, @StringRes val summary: Int, val category: String)

    val all = listOf(
        Entry("github", "GitHub", R.string.connectors_personal_summary_github, "Source control"),
        Entry("linear", "Linear", R.string.connectors_personal_summary_linear, "Project management"),
        Entry("gmail", "Gmail", R.string.connectors_personal_summary_gmail, "Email"),
        Entry("google-drive", "Google Drive", R.string.connectors_personal_summary_google_drive, "Document"),
        Entry("google-calendar", "Google Calendar", R.string.connectors_personal_summary_google_calendar, "Project management"),
        Entry("google-sheets", "Google Sheets", R.string.connectors_personal_summary_google_sheets, "Document"),
        Entry("google-docs", "Google Docs", R.string.connectors_personal_summary_google_docs, "Document"),
        Entry("google-slides", "Google Slides", R.string.connectors_personal_summary_google_slides, "Document"),
        Entry("outlook", "Outlook", R.string.connectors_personal_summary_outlook, "Email"),
        Entry("outlook-calendar", "Outlook Calendar", R.string.connectors_personal_summary_outlook_calendar, "Project management"),
        Entry("onedrive", "OneDrive", R.string.connectors_personal_summary_onedrive, "Document"),
        Entry("microsoft-teams", "Microsoft Teams", R.string.connectors_personal_summary_microsoft_teams, "Messaging"),
    )

    private val google = setOf("gmail", "google-drive", "google-calendar", "google-sheets", "google-docs", "google-slides")
    private val microsoft = setOf("outlook", "outlook-calendar", "onedrive", "microsoft-teams")

    /** Only these keep several accounts side by side; a Google or Microsoft grant is one per team. */
    val multiAccount = setOf("github", "linear")

    fun named(provider: String) = all.firstOrNull { it.provider == provider }

    /** The disconnect confirmation's text, as Desktop's `disconnectCopy`: GitHub and Linear name the account, Google explains its shared grant. */
    @StringRes fun disconnectDescription(provider: String) = when {
        provider in multiAccount -> R.string.connectors_personal_disconnect_account
        isGoogle(provider) -> R.string.connectors_personal_disconnect_google
        else -> R.string.connectors_personal_disconnect_neutral
    }
    fun isGoogle(provider: String) = provider in google

    /** Google and Microsoft accounts belong to the team they were connected through. */
    fun isTeamScoped(provider: String) = provider in google || provider in microsoft

    /** Every account of [provider] that applies in [teamId], as Desktop's `credentialsFor`. */
    fun accounts(credentials: List<PersonalCredential>?, provider: String, teamId: String?) =
        credentials.orEmpty().filter { it.provider == provider && (!isTeamScoped(provider) || it.teamId == teamId) }
}

/** One of the member's own accounts from `GET /personal-credentials`. */
data class PersonalCredential(
    val id: String,
    val provider: String,
    val login: String,
    val teamId: String?,
    val reconnectRequired: Boolean = false,
    val workspaceName: String? = null,
) {
    companion object {
        fun decode(json: JsonValue): List<PersonalCredential> = json["credentials"]?.arrayValue.orEmpty().mapNotNull { row ->
            val id = row["id"]?.stringValue ?: return@mapNotNull null
            val provider = row["provider"]?.stringValue ?: return@mapNotNull null
            PersonalCredential(id, provider, row["login"]?.stringValue.orEmpty(), row["teamId"]?.stringValue,
                row["status"]?.stringValue == "reconnect_required", row["workspaceName"]?.stringValue)
        }
    }
}
