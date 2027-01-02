package ai.nuphos.android.data

import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.AgentConversationsPage
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.ChannelAgentsEnvelope
import ai.nuphos.android.model.ConversationScope
import ai.nuphos.android.model.CredentialCatalog
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.Team
import ai.nuphos.android.model.TeamDirectoryEnvelope
import ai.nuphos.android.model.TeamDirectoryMember
import ai.nuphos.android.model.TeamMember
import ai.nuphos.android.model.TeamMembersEnvelope
import ai.nuphos.android.model.TeamsEnvelope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

object NuphosApi {
    val BASE_URL: String get() = BackendOrigin.current

    fun baseUrl(token: String): String = BackendOrigin.forToken(token)

    sealed class Failure : Exception() {
        data object Unauthorized : Failure() {
            private fun readResolve(): Any = Unauthorized
            override val message = "Your session has expired. Please sign in again."
        }

        data class Http(val code: Int, val serverMessage: String?, val errorCode: String? = null) : Failure() {
            override val message = serverMessage ?: "Nuphos returned an unexpected response ($code)."
        }

        /** Two-factor authentication: the sign-in continues with this challenge and a code. */
        data class MfaRequired(val challenge: String) : Failure() {
            override val message = "Enter the code from your authenticator app."
        }

        data object InvalidResponse : Failure() {
            private fun readResolve(): Any = InvalidResponse
            override val message = "Nuphos returned something we could not read."
        }
    }

    suspend fun currentUser(token: String): NuphosUser =
        get("auth/me", token, timeoutSeconds = 10)

    suspend fun teams(token: String): List<Team> =
        get<TeamsEnvelope>("teams", token, timeoutSeconds = 60).teams

    /** `teams` is required here, so a reply without it fails instead of reading as no workspace. */
    @Serializable
    private data class RequiredTeamsEnvelope(val teams: List<Team>)

    /** `GET /teams` for the onboarding gate. As on iOS, a malformed reply throws, and the account goes Home. */
    suspend fun onboardingTeams(token: String, timeoutSeconds: Long): List<Team> =
        get<RequiredTeamsEnvelope>("teams", token, timeoutSeconds = timeoutSeconds).teams

    @Serializable
    private data class Invitation(val acceptedAt: String? = null, val rejectedAt: String? = null)

    @Serializable
    private data class InvitationsEnvelope(val invitations: List<Invitation>? = null)

    /** `GET /invitations`: how many invitations to a workspace this account has not answered yet, as iOS reads it. */
    suspend fun pendingInvitations(token: String, timeoutSeconds: Long = 20): Int =
        get<InvitationsEnvelope>("invitations", token, timeoutSeconds = timeoutSeconds).invitations.orEmpty()
            .count { it.acceptedAt == null && it.rejectedAt == null }

    suspend fun teamMembers(token: String, teamId: String, includeRemoved: Boolean = true): List<TeamMember> {
        val query = if (includeRemoved) listOf("includeRemoved" to "true") else emptyList()
        return get<TeamMembersEnvelope>("teams/$teamId/members", token, query, timeoutSeconds = 20).members
    }

    /** The team's people with the Bots they may be reached through; a teammate's private Bot is not in it. */
    suspend fun teamDirectory(token: String, teamId: String): List<TeamDirectoryMember> =
        get<TeamDirectoryEnvelope>("agent/team-directory", token, listOf("teamId" to teamId), timeoutSeconds = 20).members

    suspend fun conversations(
        token: String,
        teamId: String,
        cursor: String? = null,
        limit: Int = 30,
        scope: ConversationScope = ConversationScope.Mine,
        includeArchived: Boolean = false,
        channels: Boolean = false,
        bots: Boolean = false,
        pendingDecision: Boolean = false,
        includeOnboarding: Boolean = false,
        archived: Boolean = false,
        timeoutSeconds: Long = 20,
    ): AgentConversationsPage {
        val query = conversationQuery(teamId, cursor, limit, scope, includeArchived, channels, bots, pendingDecision, includeOnboarding, archived)
        return get("agent/conversations", token, query, timeoutSeconds = timeoutSeconds)
    }

    fun conversationQuery(
        teamId: String,
        cursor: String? = null,
        limit: Int = 30,
        scope: ConversationScope = ConversationScope.Mine,
        includeArchived: Boolean = false,
        channels: Boolean = false,
        bots: Boolean = false,
        pendingDecision: Boolean = false,
        includeOnboarding: Boolean = false,
        archived: Boolean = false,
    ): List<Pair<String, String>> {
        return buildList {
            add("teamId" to teamId)
            add("limit" to limit.toString())
            // Same fixed order as iOS: most recent activity first. The Archived list reads only
            // archived conversations, the most recently archived first.
            add("sort" to if (archived) "archived" else "activity")
            add("scope" to scope.raw)
            if (cursor != null) add("cursor" to cursor)
            if (!includeArchived && !archived) add("archived" to "exclude")
            // Chats are their own listing: the server never mixes them with agents.
            if (channels) add("kind" to "channel")
            // Only Bots, wherever they fall in the history.
            if (bots) add("bots" to "true")
            // Only conversations with an open question, each with every parent above it.
            if (pendingDecision) add("pendingDecision" to "true")
            if (includeOnboarding) add("includeOnboarding" to "true")
        }
    }

    /** The agents brought into a chat. */
    suspend fun channelAgents(token: String, teamId: String, channelId: String, transport: OkHttpClient = Http.client): List<ChannelAgent> =
        get<ChannelAgentsEnvelope>("agent/conversations/${requirePathId(channelId)}/agents", token,
            listOf("teamId" to teamId), timeoutSeconds = 20, forbiddenIsUnauthorized = false, transport = transport).agents

    /** A file group posted in a chat, readable by anyone who can read the chat. */
    suspend fun channelAttachment(token: String, teamId: String, channelId: String, groupId: String,
                                  transport: OkHttpClient = Http.client): TransferDownloadGroup {
        require(groupId.matches(Regex("[A-Za-z0-9_-]{1,64}")))
        return get("agent/conversations/${requirePathId(channelId)}/attachments/$groupId", token,
            listOf("teamId" to teamId), timeoutSeconds = 20, forbiddenIsUnauthorized = false, transport = transport)
    }

    private val PATH_ID = Regex("[A-Za-z0-9_-]{1,128}")

    internal fun isValidPathId(id: String): Boolean = PATH_ID.matches(id)

    internal fun requirePathId(id: String): String {
        require(isValidPathId(id)) { "Invalid path id." }
        return id
    }

    /**
     * Refuses request paths with dot segments, encoded dots or slashes, backslashes, `?`, or `#`
     * before OkHttp builds the URL. Callers pass query parameters separately; assumes the backend
     * decodes each path segment at most once (`%25`-prefixed forms are not decoded twice).
     */
    internal fun isSafeRequestPath(path: String): Boolean =
        path.isNotEmpty() && path.split('/').all { segment ->
            val lower = segment.lowercase()
            lower != "." &&
                lower != ".." &&
                !lower.contains("%2e") &&
                !lower.contains("%2f") &&
                !lower.contains("%5c") &&
                segment.none { it == '\\' || it == '?' || it == '#' }
        }

    internal fun requireSafeRequestPath(path: String): String {
        require(isSafeRequestPath(path)) { "Invalid request path." }
        return path
    }

    /** `runtimeState = false` for a read that never shows the runtime: with it, a read is about 10x slower. */
    suspend fun conversationDetail(
        token: String,
        teamId: String,
        sessionId: String,
        tail: Int = 100,
        runtimeState: Boolean = true,
    ): AgentConversationDetail = conversationDetail(Http.client, token, teamId, sessionId, tail, runtimeState)

    internal suspend fun conversationDetail(
        client: OkHttpClient,
        token: String,
        teamId: String,
        sessionId: String,
        tail: Int = 100,
        runtimeState: Boolean = true,
    ): AgentConversationDetail = get(
        "agent/conversations/$sessionId",
        token,
        listOf("teamId" to teamId, "tail" to tail.toString()) + if (runtimeState) emptyList<Pair<String, String>>() else listOf("runtimeState" to "omit"),
        timeoutSeconds = 20,
        forbiddenIsUnauthorized = false,
        transport = client,
    )

    /** The [limit] messages before the index [before]: only the messages and the index of the first are set. */
    suspend fun messagesBefore(token: String, teamId: String, sessionId: String, before: Int, limit: Int = 100): AgentConversationDetail {
        val page: MessagesPage = get(
            "agent/conversations/$sessionId/messages", token, listOf("teamId" to teamId, "before" to before.toString(), "limit" to limit.toString()),
            timeoutSeconds = 20, forbiddenIsUnauthorized = false,
        )
        return AgentConversationDetail(messages = page.messages, messagesFirstIndex = page.firstIndex)
    }

    @kotlinx.serialization.Serializable
    private data class MessagesPage(
        @kotlinx.serialization.Serializable(with = ai.nuphos.android.model.ReadableChatMessagesSerializer::class)
        val messages: List<ai.nuphos.android.model.ChatMessage>,
        val firstIndex: Int,
    )

    /** Same endpoint and team scope as iOS; a denial must not sign out the chat. */
    suspend fun sessionResources(token: String, teamId: String, sessionId: String): List<ai.nuphos.android.model.SessionResource> =
        get<ai.nuphos.android.model.SessionResourcesEnvelope>(
            "agent/conversations/$sessionId/resources", token, listOf("teamId" to teamId),
            timeoutSeconds = 12, forbiddenIsUnauthorized = false,
        ).resources

    suspend fun credentialOptions(token: String, teamId: String): CredentialCatalog {
        val json: JsonValue = get("agent/credential-options", token, listOf("teamId" to teamId), timeoutSeconds = 20)
        return CredentialCatalog(json["options"] ?: json, CredentialCatalog.NEW_CONVERSATION_PROVIDERS)
    }

    @Serializable
    private data class ErrorEnvelope(val error: Inner? = null) {
        @Serializable
        data class Inner(val message: String? = null, val code: String? = null)
    }

    private suspend inline fun <reified T> get(
        path: String,
        token: String,
        query: List<Pair<String, String>> = emptyList(),
        timeoutSeconds: Long,
        forbiddenIsUnauthorized: Boolean = true,
        transport: OkHttpClient = Http.client,
    ): T = withContext(Dispatchers.IO) {
        requireSafeRequestPath(path)
        val url = baseUrl(token).toHttpUrl().newBuilder().addPathSegments(path).apply {
            query.forEach { (k, v) -> addQueryParameter(k, v) }
        }.build()
        val client = transport.newBuilder()
            .callTimeout(timeoutSeconds, TimeUnit.SECONDS)
            .readTimeout(timeoutSeconds, TimeUnit.SECONDS)
            .build()
        val request = Request.Builder()
            .url(url)
            .get()
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .header("x-atlas-client", Http.clientHeader())
            .build()
        client.newCall(request).execute().use { response ->
            val body = response.body.string()
            when {
                response.isSuccessful -> runCatching {
                    Http.json.decodeFromString<T>(body)
                }.getOrElse { throw Failure.InvalidResponse }
                // A step-up refusal the user cancelled (StepUp.kt) is not a signed-out session.
                response.code == 401 || (response.code == 403 && forbiddenIsUnauthorized && StepUp.method(body) == null) ->
                    throw Failure.Unauthorized
                else -> {
                    val error = runCatching { Http.json.decodeFromString<ErrorEnvelope>(body).error }.getOrNull()
                    throw Failure.Http(response.code, error?.message, error?.code)
                }
            }
        }
    }
}
