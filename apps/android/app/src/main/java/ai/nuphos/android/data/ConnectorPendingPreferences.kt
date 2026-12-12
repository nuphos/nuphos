package ai.nuphos.android.data

import android.content.Context
import androidx.core.content.edit
import ai.nuphos.android.session.ConnectorPending
import ai.nuphos.android.session.ConnectorPendingStorage
import ai.nuphos.android.session.PersonalPending
import ai.nuphos.android.session.PersonalPendingStorage

class ConnectorPendingPreferences(context: Context, userId: String) : ConnectorPendingStorage {
    private val preferences = context.getSharedPreferences("connector_pending_$userId", Context.MODE_PRIVATE)
    override fun read(): ConnectorPending? {
        val team = preferences.getString("team", null) ?: return null
        val provider = preferences.getString("provider", null) ?: return null
        val state = preferences.getString("state", null) ?: return null
        val expiry = preferences.getLong("expiry", 0)
        return ConnectorPending(team, provider, state, expiry)
    }
    override fun write(pending: ConnectorPending?) {
        preferences.edit().clear().apply {
            if (pending != null) {
                putString("team", pending.teamId)
                putString("provider", pending.provider)
                putString("state", pending.state)
                putLong("expiry", pending.expiresAt)
            }
        }.commit()
    }
}

/** The member's own sign-in away in the browser, kept apart from the team sign-in. */
class PersonalPendingPreferences(context: Context, userId: String) : PersonalPendingStorage {
    private val preferences = context.getSharedPreferences("personal_credential_pending_$userId", Context.MODE_PRIVATE)
    override fun read(): PersonalPending? {
        val team = preferences.getString("team", null) ?: return null
        val provider = preferences.getString("provider", null) ?: return null
        val state = preferences.getString("state", null) ?: return null
        return PersonalPending(team, provider, state, preferences.getLong("expiry", 0))
    }
    override fun write(pending: PersonalPending?) {
        preferences.edit(commit = true) {
            clear()
            if (pending != null) {
                putString("team", pending.teamId)
                putString("provider", pending.provider)
                putString("state", pending.state)
                putLong("expiry", pending.expiresAt)
            }
        }
    }
}
