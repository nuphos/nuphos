package ai.nuphos.android.data

private typealias Request = suspend (String, String, String, List<Pair<String, String>>, JsonValue?) -> String
private typealias Upload = suspend (String, String, String, List<Pair<String, String>>, ByteArray) -> String

/** Creating Bots and their 1:1 chats, and turning a Task into a Bot and back. */
object BotActions {
    /** `POST /agent/bots`: a Bot with the picked name and face, on the runtime a new chat would use. */
    suspend fun create(token: String, team: String, title: String, avatar: String,
        runtimeId: String? = null, agentRuntime: String? = null, runtimeLabel: String? = null,
        request: Request = AgentChatApi::send,
    ): String {
        val name = requireNotNull(ConversationActions.validTitle(title)) { "A Bot's name must contain 1–120 characters." }
        // The server rejects a null here, so a value that isn't known is left out.
        val fields = listOfNotNull(
            "title" to JsonValue.Str(name),
            "avatar" to JsonValue.Str(avatar),
            runtimeId?.let { "runtimeId" to JsonValue.Str(it) },
            agentRuntime?.let { "agentRuntime" to JsonValue.Str(it) },
            runtimeLabel?.let { "runtimeLabel" to JsonValue.Str(it) },
        )
        return sessionId(request("POST", "agent/bots", token, listOf("teamId" to team), JsonValue.obj(*fields.toTypedArray())))
    }

    /**
     * `POST /agent/channels`: a chat. Unnamed, it is called by who is in it, so a Bot's 1:1 chat
     * is called by the Bot. A [group] chat stays a group chat with only one Bot in it (#5825).
     */
    suspend fun createChannel(token: String, team: String, group: Boolean = false, title: String = "",
        request: Request = AgentChatApi::send,
    ): String {
        val fields = listOfNotNull(
            ("group" to JsonValue.Bool(true)).takeIf { group },
            ("title" to JsonValue.Str(title)).takeIf { title.isNotEmpty() },
        )
        return sessionId(request("POST", "agent/channels", token, listOf("teamId" to team), JsonValue.obj(*fields.toTypedArray())))
    }

    /** The rest of it: the Bot in the chat. A retry adds to the same chat instead of making another. */
    suspend fun addBot(token: String, team: String, channel: String, botId: String, request: Request = AgentChatApi::send) {
        request("POST", "agent/conversations/${ConversationActions.segment(channel)}/agents", token,
            listOf("teamId" to team), JsonValue.obj("sessionId" to JsonValue.Str(botId)))
    }

    /** `DELETE …/agents/<id>`: the chat's owner, or the Bot's, takes it out of the chat. */
    suspend fun removeBot(token: String, team: String, channel: String, botId: String, request: Request = AgentChatApi::send) {
        request("DELETE", "agent/conversations/${ConversationActions.segment(channel)}/agents/${ConversationActions.segment(botId)}", token,
            listOf("teamId" to team), null)
    }

    /** Make a Task a Bot, which also asks it to name itself, or take the face away to turn it back. */
    suspend fun setBot(token: String, team: String, session: String, bot: Boolean, request: Request = AgentChatApi::send) {
        val conversation = "agent/conversations/${ConversationActions.segment(session)}"
        val query = listOf("teamId" to team)
        if (bot) request("POST", "$conversation/bot", token, query, JsonValue.obj())
        else request("PATCH", "$conversation/avatar", token, query, JsonValue.obj("avatar" to JsonValue.Null))
    }

    /** `PATCH …/avatar`: a Bot's face and the tint it sits on; `none` clears the tint. */
    suspend fun setAvatar(
        token: String,
        team: String,
        session: String,
        avatar: String,
        background: String,
        request: Request = AgentChatApi::send,
    ) {
        request(
            "PATCH",
            "agent/conversations/${ConversationActions.segment(session)}/avatar",
            token,
            listOf("teamId" to team),
            JsonValue.obj("avatar" to JsonValue.Str(avatar), "background" to JsonValue.Str(background)),
        )
    }

    /**
     * `PUT …/avatar/image`: a photo for a Bot's face, as Desktop uploads it. The backend re-encodes it
     * to a 256px WebP; this returns the URL it now serves it from.
     */
    suspend fun uploadPhoto(
        token: String,
        team: String,
        session: String,
        image: ByteArray,
        upload: Upload = { method, path, bearer, query, bytes -> AgentChatApi.send(method, path, bearer, query, image = bytes, timeoutSeconds = 60) },
    ): String {
        val response = upload("PUT", "agent/conversations/${ConversationActions.segment(session)}/avatar/image", token,
            listOf("teamId" to team), image)
        return JsonValue.parse(response)?.get("avatar")?.stringValue?.takeIf { it.isNotEmpty() } ?: throw NuphosApi.Failure.InvalidResponse
    }

    /** `GET agent/bot-faces`: the faces this team can pick, by name without `.svg`. */
    suspend fun faces(token: String, team: String, request: Request = AgentChatApi::send): Set<String> {
        val response = request("GET", "agent/bot-faces", token, listOf("teamId" to team), null)
        val names = JsonValue.parse(response)?.get("faces")?.arrayValue ?: throw NuphosApi.Failure.InvalidResponse
        return names.mapNotNull { it.stringValue }.toSet()
    }

    /**
     * [faces], read up to [attempts] times a second apart, or null when they still can't be read. The Bot
     * pickers then list every bundled face; the onboarding claim page offers none.
     */
    suspend fun pickableFaces(token: String, team: String, attempts: Int = 1, request: Request = AgentChatApi::send): Set<String>? {
        repeat(attempts) { attempt ->
            try { return faces(token, team, request) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
                if (attempt < attempts - 1) kotlinx.coroutines.delay(1_000)
            }
        }
        return null
    }

    /** `PATCH …/instructions`: the owner rewrites a Bot's standing instructions; returns them as saved. */
    suspend fun setInstructions(token: String, team: String, session: String, instructions: String,
        request: Request = AgentChatApi::send,
    ): String {
        val response = request("PATCH", "agent/conversations/${ConversationActions.segment(session)}/instructions", token,
            listOf("teamId" to team), JsonValue.obj("instructions" to JsonValue.Str(instructions)))
        return JsonValue.parse(response)?.get("instructions")?.stringValue ?: throw NuphosApi.Failure.InvalidResponse
    }

    private fun sessionId(response: String): String =
        JsonValue.parse(response)?.get("sessionId")?.stringValue?.takeIf { it.isNotEmpty() } ?: throw NuphosApi.Failure.InvalidResponse
}
