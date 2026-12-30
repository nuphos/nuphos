package ai.nuphos.android.session

import android.content.Context
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.vault.TeamKeys
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import java.io.File
import java.util.concurrent.ConcurrentHashMap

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

    private class Counted(val modified: Long, val length: Long, val messages: Int?)
    private val counted = ConcurrentHashMap<String, Counted>()

    /** How many messages the chat had at the read kept of it; null when none is. A file is decoded once, until it is written again. */
    fun messageCount(token: String, sessionId: String): Int? {
        val file = file(token, sessionId)
        val modified = file.lastModified(); val length = file.length()
        if (!file.isFile) { counted.remove(file.name); return null }
        counted[file.name]?.takeIf { it.modified == modified && it.length == length }?.let { return it.messages }
        return detail(token, sessionId)?.messageCount.also { counted[file.name] = Counted(modified, length, it) }
    }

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
        fun messageCount(sessionId: String) = this@LaunchChats.messageCount(token, sessionId)
        fun detail(sessionId: String) = this@LaunchChats.detail(token, sessionId)
        fun agents(channelId: String) = this@LaunchChats.agents(token, channelId)
        fun keep(sessionId: String, detail: AgentConversationDetail) = this@LaunchChats.keep(token, teamId, sessionId, detail)
        fun keep(channelId: String, agents: List<ChannelAgent>) = this@LaunchChats.keep(token, teamId, channelId, agents)
    }

    /** Messages on their way to the server queue: the [texts] in order, the first sent as [id] while [after] was the last message in the chat from a person. */
    @Serializable data class Waiting(val id: String, val texts: List<String>, val after: String?, val teamId: String)

    /** Unlike a read, this is the only copy: neither the system nor a later chat clears it. */
    fun waiting(token: String, sessionId: String): Waiting? = waitingIn(file(token, sessionId, waitingDir))

    private fun waitingIn(file: File): Waiting? = runCatching {
        Http.json.decodeFromString(Waiting.serializer(), file.readText()).takeIf { it.texts.isNotEmpty() }
    }.getOrNull()

    /** An encrypted team's text is not written to the device, nor is that of a team [settle] was last given without. */
    fun keepWaiting(token: String, sessionId: String, waiting: Waiting?): Unit = synchronized(LOCK) {
        runCatching {
            val target = file(token, sessionId, waitingDir)
            if (waiting == null || TeamKeys.encrypts(waiting.teamId) || settled(token)?.contains(waiting.teamId) == false) target.delete()
            else put(target, Http.json.encodeToString(Waiting.serializer(), waiting))
        }
    }

    /** A write the app did not live to finish leaves its text behind. For a launch only, before anything writes. */
    fun dropPartialWaiting() {
        waitingDir.listFiles { file -> file.name.endsWith(PARTIAL) }?.forEach { it.delete() }
    }

    /** Every chat this login kept. */
    fun forget(token: String) = synchronized(LOCK) {
        for (folder in listOf(dir, waitingDir)) files(token, folder).forEach { it.delete() }
    }

    private fun files(token: String, folder: File): List<File> {
        val prefix = prefix(token)
        return folder.listFiles()?.filter { it.name.startsWith(prefix) }.orEmpty()
    }

    /**
     * Chats are kept for these teams from now on. When one kept until now is not among them, this login's
     * chats are forgotten and read again: a kept read does not name its team. Whether they were forgotten.
     * A waiting message is the only copy and names its team, so it goes only when that team is not among them.
     */
    fun settle(token: String, teams: Set<String>): Boolean = synchronized(LOCK) {
        val before = settled(token)
        if (before == teams) return false
        val gone = before == null || !teams.containsAll(before)
        if (gone) files(token, dir).forEach { it.delete() }
        files(token, waitingDir).filter { it.name.endsWith(SUFFIX) && waitingIn(it)?.teamId !in teams }.forEach { it.delete() }
        runCatching { put(teamsFile(token), teams.joinToString("\n")) }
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
        val partial = File.createTempFile(target.name, PARTIAL, folder)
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
        private const val PARTIAL = ".partial"
        private val UNSAFE = Regex("[^A-Za-z0-9._-]")
        private val AGENTS = ListSerializer(ChannelAgent.serializer())

        private fun prefix(token: String) = LaunchConsent.fingerprint(token).take(16) + "-"
        private fun agentsName(channelId: String) = "$channelId.agents"

        fun directory(context: Context) = File(context.cacheDir, DIRECTORY)
        fun cache(context: Context) = LaunchChats(directory(context), File(context.noBackupFilesDir, WAITING))
    }
}
