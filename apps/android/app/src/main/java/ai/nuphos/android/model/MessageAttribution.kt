package ai.nuphos.android.model

import ai.nuphos.android.data.JsonValue

/** Attribution is read only from the transcript's metadata, never its text parts. */
data class MessageAttribution(
    val id: String,
    val name: String,
    val type: String,
    val source: String,
    val viaName: String? = null,
    val avatarURL: String? = null,
    /** A channel's wake-up: the newest post it brought, for the line people see; null keeps today's line. */
    val channelPost: ChannelPostPreview? = null,
    /** The conversation an `agent.thread` message came from: its avatar is that agent's face. */
    val sourceSessionId: String? = null,
    /** An agent sender's runtime, for its mark when it has no face. */
    val agentRuntime: String? = null,
    val sentAt: String? = null,
) {
    val label: String get() = viaName?.let { "$name · via $it" } ?: name
    val isEvent: Boolean get() = source == "agent.thread" || source == "agent.resource"
    /** A channel's wake-up notice to its agent (`channel-wake.ts`): the channel's id, else null. */
    val channelId: String? get() =
        if (source == "agent.resource" && id.startsWith(CHANNEL_PREFIX)) id.removePrefix(CHANNEL_PREFIX).takeIf { it.isNotEmpty() } else null

    companion object {
        private const val CHANNEL_PREFIX = "channel:"
        private val sources = setOf("nuphos", "slack", "discord", "lark", "whatsapp", "agent.thread", "agent.resource")

        fun parse(metadata: JsonValue?): MessageAttribution? {
            if (metadata?.get("version")?.numberValue != 1.0) return null
            val source = metadata["source"]?.stringValue?.takeIf { it in sources } ?: return null
            val sentAt = metadata["sentAt"]?.stringValue ?: return null
            val sender = metadata["sender"] ?: return null
            val id = sender["id"]?.stringValue?.takeIf { it.isNotEmpty() } ?: return null
            val name = sender["displayName"]?.stringValue ?: return null
            val via = sender["onBehalfOf"]?.takeIf {
                source == "nuphos" && !it["id"]?.stringValue.isNullOrEmpty()
            }
            val expected = when {
                source == "agent.thread" || via != null -> "agent"
                source == "agent.resource" -> "system"
                else -> "user"
            }
            if (sender["type"]?.stringValue != expected) return null
            val viaName = via?.get("displayName")?.stringValue?.takeIf { it.isNotEmpty() }
            val post = if (source == "agent.resource" && id.startsWith(CHANNEL_PREFIX)) ChannelPostPreview.parse(metadata["channelPost"]) else null
            val session = metadata["sourceSessionId"]?.stringValue?.takeIf { source == "agent.thread" && it.isNotEmpty() }
            val runtime = sender["agentRuntime"]?.stringValue?.takeIf { expected == "agent" && it.isNotEmpty() }
            return MessageAttribution(id, name, expected, source, viaName, SenderAvatar.trusted(sender["avatarURL"]?.stringValue), post,
                session, runtime, sentAt)
        }
    }
}

/**
 * A delivered message's text, split from a leading raw `<nuphos_message_metadata>` block that was
 * meant for the agent. The block is only shown folded away; attribution never comes from it.
 */
object MessageEnvelope {
    private val leading = Regex("""\A\s*<nuphos_message_metadata>(.*?)</nuphos_message_metadata>""", RegexOption.DOT_MATCHES_ALL)

    /** The blank lines after the block; the first line with words keeps its indentation, as a code block's does. */
    private val separator = Regex("""\A(?:[ \t]*\r?\n)+""")

    /** The raw block (null when there is none) and the text people read. */
    fun split(text: String): Pair<String?, String> {
        val match = leading.find(text) ?: return null to text
        return match.groupValues[1].trim() to separator.replaceFirst(text.substring(match.range.last + 1), "")
    }

    /** The first line with words on it, for a one-line preview. */
    fun preview(text: String): String = text.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() }.orEmpty()
}

/** The newest post a channel's wake-up brought (`channel-newest-post.ts`): who, its first line or file name, how many more. */
data class ChannelPostPreview(
    val id: String,
    val name: String,
    val avatarURL: String?,
    /** Set for an agent's post: its avatar is the agent's face. */
    val agentId: String?,
    val runtime: String?,
    val text: String,
    val more: Int,
) {
    companion object {
        fun parse(value: JsonValue?): ChannelPostPreview? {
            val id = value?.get("id")?.stringValue?.takeIf { it.isNotEmpty() } ?: return null
            val text = value["text"]?.stringValue ?: return null
            val more = value["more"]?.numberValue ?: return null
            val sender = value["sender"] ?: return null
            val senderId = sender["id"]?.stringValue?.takeIf { it.isNotEmpty() } ?: return null
            val name = sender["displayName"]?.stringValue ?: return null
            val agent = sender["type"]?.stringValue == "agent"
            return ChannelPostPreview(id, name, SenderAvatar.trusted(sender["avatarURL"]?.stringValue),
                senderId.takeIf { agent }, sender["agentRuntime"]?.stringValue?.takeIf { agent }, text, maxOf(0, more.toInt()))
        }
    }
}

/** The post a channel opens at, by channel: set just before a wake-up's line opens it. */
object ChannelPostJump {
    val pending = mutableMapOf<String, String>()
}
