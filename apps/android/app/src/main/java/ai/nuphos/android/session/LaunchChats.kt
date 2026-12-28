package ai.nuphos.android.session

import android.content.Context
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChannelAgent
import kotlinx.serialization.builtins.ListSerializer
import java.io.File

/**
 * The last read of each chat opened lately, so a launch opens a chat on what it showed last time
 * and reads it again behind it (#5221, as iOS `LaunchCache.storeChat`). Only a convenience: a
 * missing or unreadable file means a normal open, and signing out forgets that login's chats.
 * Files sit in the app's cache directory, which is never backed up and which the system may clear.
 * A file is named by a token fingerprint, never the token, so another account never opens on it.
 */
class LaunchChats(private val dir: File) {
    fun detail(token: String, sessionId: String): AgentConversationDetail? =
        read(token, sessionId)?.let { runCatching { Http.json.decodeFromString(AgentConversationDetail.serializer(), it) }.getOrNull() }

    /** The chat's agents without what they were doing then: a turn may have ended since. */
    fun agents(token: String, channelId: String): List<ChannelAgent>? =
        read(token, agentsName(channelId))?.let { runCatching { Http.json.decodeFromString(AGENTS, it) }.getOrNull() }
            ?.map { it.copy(runtimeState = null) }

    fun keep(token: String, sessionId: String, detail: AgentConversationDetail) =
        write(token, sessionId, Http.json.encodeToString(AgentConversationDetail.serializer(), detail))

    fun keep(token: String, channelId: String, agents: List<ChannelAgent>) =
        write(token, agentsName(channelId), Http.json.encodeToString(AGENTS, agents))

    /** One login's chats, for a session that holds no token of its own. */
    inner class Login(private val token: String) {
        fun detail(sessionId: String) = this@LaunchChats.detail(token, sessionId)
        fun agents(channelId: String) = this@LaunchChats.agents(token, channelId)
        fun keep(sessionId: String, detail: AgentConversationDetail) = this@LaunchChats.keep(token, sessionId, detail)
        fun keep(channelId: String, agents: List<ChannelAgent>) = this@LaunchChats.keep(token, channelId, agents)
    }

    /** Every chat this login kept. */
    fun forget(token: String) {
        val prefix = prefix(token)
        dir.listFiles()?.filter { it.name.startsWith(prefix) }?.forEach { it.delete() }
    }

    /**
     * Keeps this login's chats only while every team they may be from is still in [teams], the ones whose
     * chats may be kept. Whether they were forgotten: a file does not name its team, so all of them go.
     */
    fun settle(token: String, teams: Set<String>): Boolean {
        val known = File(dir, prefix(token) + "teams")
        val before = runCatching { known.readLines().toSet() }.getOrNull()
        if (before == teams) return false
        val gone = before == null || !teams.containsAll(before)
        if (gone) forget(token)
        runCatching { dir.mkdirs(); known.writeText(teams.joinToString("\n")) }
        return gone
    }

    fun read(token: String, name: String): String? = runCatching { file(token, name).takeIf { it.isFile }?.readText() }.getOrNull()

    fun remove(token: String, name: String) { runCatching { file(token, name).delete() } }

    fun write(token: String, name: String, value: String) {
        runCatching {
            dir.mkdirs()
            val target = file(token, name)
            // Whole or not at all: a read never finds half a file.
            val partial = File.createTempFile(target.name, ".partial", dir)
            partial.writeText(value)
            if (!partial.renameTo(target)) { partial.delete(); return }
            target.setLastModified(System.currentTimeMillis())
            // Only the chats opened last keep their read, whichever login opened them.
            dir.listFiles { file -> file.name.endsWith(SUFFIX) }?.sortedByDescending { it.lastModified() }
                ?.drop(CHAT_LIMIT)?.forEach { it.delete() }
        }
    }

    private fun file(token: String, name: String) = File(dir, prefix(token) + name.replace(UNSAFE, "_") + SUFFIX)

    companion object {
        /** As on iOS: the 40 chats opened last. */
        const val CHAT_LIMIT = 40
        const val DIRECTORY = "launch-chats"
        private const val SUFFIX = ".json"
        private val UNSAFE = Regex("[^A-Za-z0-9._-]")
        private val AGENTS = ListSerializer(ChannelAgent.serializer())

        private fun prefix(token: String) = LaunchConsent.fingerprint(token).take(16) + "-"
        private fun agentsName(channelId: String) = "$channelId.agents"

        fun directory(context: Context) = File(context.cacheDir, DIRECTORY)
        fun cache(context: Context) = LaunchChats(directory(context))
    }
}
