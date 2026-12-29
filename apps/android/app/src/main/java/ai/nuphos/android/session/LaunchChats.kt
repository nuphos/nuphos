package ai.nuphos.android.session

import android.content.Context
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.vault.TeamKeys
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import java.io.File

/**
 * The last read of each chat opened lately, so a launch opens a chat on what it showed last time
 * and reads it again behind it (#5221, as iOS `LaunchCache.storeChat`). Only a convenience: a
 * missing or unreadable file means a normal open, and signing out forgets that login's chats.
 * Files sit in the app's cache directory, which is never backed up and which the system may clear.
 * A file is named by a token fingerprint, never the token, so another account never opens on it.
 */
class LaunchChats(private val dir: File, private val waitingDir: File = File(dir, WAITING)) {
    fun detail(token: String, sessionId: String): AgentConversationDetail? =
        read(token, sessionId)?.let { runCatching { Http.json.decodeFromString(AgentConversationDetail.serializer(), it) }.getOrNull() }

    /** The chat's agents without what they were doing then: a turn may have ended since. */
    fun agents(token: String, channelId: String): List<ChannelAgent>? =
        read(token, agentsName(channelId))?.let { runCatching { Http.json.decodeFromString(AGENTS, it) }.getOrNull() }
            ?.map { it.copy(runtimeState = null) }

    fun keep(token: String, teamId: String, sessionId: String, detail: AgentConversationDetail) =
        keep(token, teamId, sessionId, Http.json.encodeToString(AgentConversationDetail.serializer(), detail))

    fun keep(token: String, teamId: String, channelId: String, agents: List<ChannelAgent>) =
        keep(token, teamId, agentsName(channelId), Http.json.encodeToString(AGENTS, agents))

    private fun keep(token: String, teamId: String, name: String, value: String) = synchronized(LOCK) {
        if (keeps(token, teamId)) write(token, name, value)
    }

    /** Whether this team is one [settle] was last given. */
    fun keeps(token: String, teamId: String) = !TeamKeys.encrypts(teamId) && settled(token)?.contains(teamId) == true

    private fun settled(token: String) = runCatching { teamsFile(token).readLines().toSet() }.getOrNull()

    /** One login's chats of one team, for a session that holds no token of its own. */
    inner class Login(private val token: String, private val teamId: String) {
        fun detail(sessionId: String) = this@LaunchChats.detail(token, sessionId)
        fun agents(channelId: String) = this@LaunchChats.agents(token, channelId)
        fun keep(sessionId: String, detail: AgentConversationDetail) = this@LaunchChats.keep(token, teamId, sessionId, detail)
        fun keep(channelId: String, agents: List<ChannelAgent>) = this@LaunchChats.keep(token, teamId, channelId, agents)
    }

    /** Messages on their way to the server queue: the [texts] in order, the first sent as [id] while [after] was the last message in the chat from a person. */
    @Serializable data class Waiting(val id: String, val texts: List<String>, val after: String?)

    /** Unlike a read, this is the only copy: neither the system nor a later chat clears it. */
    fun waiting(token: String, sessionId: String): Waiting? = runCatching {
        Http.json.decodeFromString(Waiting.serializer(), file(token, sessionId, waitingDir).readText()).takeIf { it.texts.isNotEmpty() }
    }.getOrNull()

    fun keepWaiting(token: String, sessionId: String, waiting: Waiting?) {
        runCatching {
            val target = file(token, sessionId, waitingDir)
            if (waiting == null) target.delete() else put(target, Http.json.encodeToString(Waiting.serializer(), waiting))
        }
    }

    /** Every chat this login kept. */
    fun forget(token: String) = synchronized(LOCK) {
        for (folder in listOf(dir, waitingDir)) delete(token, folder)
    }

    private fun delete(token: String, folder: File) {
        val prefix = prefix(token)
        folder.listFiles()?.filter { it.name.startsWith(prefix) }?.forEach { it.delete() }
    }

    /**
     * Chats are kept for these teams from now on. When one kept until now is not among them, this login's
     * chats are forgotten and read again: a file does not name its team. Whether they were forgotten.
     */
    fun settle(token: String, teams: Set<String>): Boolean = synchronized(LOCK) {
        val before = settled(token)
        if (before == teams) return false
        val gone = before == null || !teams.containsAll(before)
        // Only the reads: a waiting message is the only copy.
        if (gone) delete(token, dir)
        runCatching { dir.mkdirs(); teamsFile(token).writeText(teams.joinToString("\n")) }
        return gone
    }

    fun read(token: String, name: String): String? = runCatching { file(token, name).takeIf { it.isFile }?.readText() }.getOrNull()

    fun remove(token: String, name: String) { runCatching { file(token, name).delete() } }

    fun write(token: String, name: String, value: String) {
        runCatching {
            if (!put(file(token, name), value)) return
            // Only the chats opened last keep their read, whichever login opened them.
            dir.listFiles { file -> file.name.endsWith(SUFFIX) }?.sortedByDescending { it.lastModified() }
                ?.drop(CHAT_LIMIT)?.forEach { it.delete() }
        }
    }

    private fun teamsFile(token: String) = File(dir, prefix(token) + "teams")

    /** Whole or not at all: a read never finds half a file. */
    private fun put(target: File, value: String): Boolean {
        val folder = target.parentFile!!.also { it.mkdirs() }
        val partial = File.createTempFile(target.name, ".partial", folder)
        partial.writeText(value)
        if (!partial.renameTo(target)) { partial.delete(); return false }
        target.setLastModified(System.currentTimeMillis())
        return true
    }

    private fun file(token: String, name: String, folder: File = dir) = File(folder, prefix(token) + name.replace(UNSAFE, "_") + SUFFIX)

    companion object {
        /** As on iOS: the 40 chats opened last. */
        const val CHAT_LIMIT = 40
        const val DIRECTORY = "launch-chats"
        private const val WAITING = "waiting-messages"
        /** Held to write or forget chats: each store has its own [LaunchChats] on the same folder. */
        private val LOCK = Any()
        private const val SUFFIX = ".json"
        private val UNSAFE = Regex("[^A-Za-z0-9._-]")
        private val AGENTS = ListSerializer(ChannelAgent.serializer())

        private fun prefix(token: String) = LaunchConsent.fingerprint(token).take(16) + "-"
        private fun agentsName(channelId: String) = "$channelId.agents"

        fun directory(context: Context) = File(context.cacheDir, DIRECTORY)
        fun cache(context: Context) = LaunchChats(directory(context), File(context.noBackupFilesDir, WAITING))
    }
}
