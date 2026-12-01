package ai.nuphos.android.notifications

/**
 * A computer alert from FCM data. `collapseId` names which posted alert it replaces, as the APNs
 * collapse ID does on iOS: the computer's online/offline state is one alert, the later replacing
 * the earlier, and each agent's sign-out is its own until that agent's next alert (#5529).
 */
data class ComputerAlert(val computerId: String, val title: String, val body: String, val collapseId: String?) {
    /**
     * The notification ID among the computer alerts. Only a sign-out of this computer gets its own;
     * the presence alert keeps the `computerId` hash it always had, so alerts from an older backend,
     * which sends no collapse ID, and alerts already shown still replace one another.
     */
    val notificationId: Int
        get() = collapseId?.takeIf { it.startsWith("computer:$computerId:") }?.hashCode() ?: computerId.hashCode()

    companion object {
        fun from(data: Map<String, String>): ComputerAlert? {
            val computerId = data["computerId"] ?: return null
            val title = data["title"] ?: return null
            return ComputerAlert(computerId, title, data["body"].orEmpty(), data["collapseId"])
        }
    }
}
