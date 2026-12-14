package ai.nuphos.android.notifications

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Notification identifiers are untrusted input; they never authorize access. */
data class LocalNotificationTarget(val accountId: String, val teamId: String, val sessionId: String) {
    companion object {
        fun from(account: String?, team: String?, session: String?): LocalNotificationTarget? {
            val id = Regex("[A-Za-z0-9_-]{1,128}")
            if (listOf(account, team, session).any { it == null || !id.matches(it) }) return null
            return LocalNotificationTarget(account!!, team!!, session!!)
        }
    }
}

class PendingLocalNotification {
    private val mutable = MutableStateFlow<LocalNotificationTarget?>(null)
    val value = mutable.asStateFlow()
    fun offer(target: LocalNotificationTarget) { mutable.value = target }
    fun clear() { mutable.value = null }
    fun take(account: String?, team: String?, aiAllowed: Boolean, teamsLoaded: Boolean = true): LocalNotificationTarget? {
        val target = mutable.value ?: return null
        // Waits until a workspace is selected; another workspace's target is handed over to switch to, as on iOS.
        if (account == null || team == null) return null
        if (target.accountId != account) { clear(); return null }
        // A transient consent lookup failure is not a denial; explicit revocation clears elsewhere.
        if (!aiAllowed) return null
        // Another workspace's target waits for the membership list, as iOS waits for its teams to load.
        if (target.teamId != team && !teamsLoaded) return null
        clear()
        return target
    }
}
