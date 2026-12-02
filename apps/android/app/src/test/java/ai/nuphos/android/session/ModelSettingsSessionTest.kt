package ai.nuphos.android.session

import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.RuntimeBinding
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.AgentConversationDetail
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class ModelSettingsSessionTest {
    private val opened = mutableListOf<ChatSession>()
    @org.junit.Before fun setup() { Dispatchers.setMain(UnconfinedTestDispatcher()) }
    @org.junit.After fun cleanup() {
        kotlinx.coroutines.runBlocking {
            opened.forEach { session ->
                session.disposeForConsent()
                val field = ChatSession::class.java.getDeclaredField("scope").also { it.isAccessible = true }
                (field.get(session) as kotlinx.coroutines.CoroutineScope).coroutineContext[kotlinx.coroutines.Job]?.join()
            }
        }
        Dispatchers.resetMain()
    }
    @Test fun switchingAgentProviderResetsModelCapabilityAndInvalidatesOldStore() = runTest {
        var runtime = "old"
        var provider = "codex"
        val session = ChatSession("synthetic", "team", sessionId = "chat", aiAllowed = { true }, readDetail = { _, _, _ ->
            AgentConversationDetail(runtimeId = runtime, agentRuntime = provider, isOwner = true, canManage = true, readOnly = false, messages = emptyList())
        }, moveRuntime = { _, _, _, target ->
            runtime = target.id; provider = target.provider; RuntimeBinding(runtime, provider)
        }).also { opened += it }
        session.activateModelSettings(true); session.load()
        val old = session.modelSettings!!
        old.restorePending(mapOf("model" to "old-provider-model"))
        session.moveAgent(AgentRuntime("new", "claude-code", "New", "active", "external"))
        assertEquals("new", session.runtimeId); assertEquals("claude-code", session.agentRuntime)
        assertNotSame(old, session.modelSettings); assertNull(old.config); assertFalse(old.canEdit)
        assertTrue(session.modelSettings!!.pending.isEmpty())
        session.disposeForConsent(); assertNull(session.modelSettings)
    }
    @Test fun switchingSessionScopeCannotReusePreviousCapability() = runTest {
        val session = ChatSession("synthetic", "team", sessionId = "chat", aiAllowed = { true }, readDetail = { _, _, _ ->
            AgentConversationDetail(runtimeId = "r", agentRuntime = "codex", isOwner = true, messages = emptyList())
        }).also { opened += it }
        session.load(); session.activateModelSettings(true)
        val old = session.modelSettings!!
        old.restorePending(mapOf("model" to "b"))
        session.activateModelSettings(false); assertNull(session.modelSettings); assertFalse(old.canEdit)
        session.activateModelSettings(true); assertNotSame(old, session.modelSettings)
        assertEquals(mapOf("model" to "b"), session.modelSettings!!.pending)
        session.disposeForConsent()
    }
    @Test fun workspaceAwayAndBackRejectsPreviousCapabilityBeforeScreenDisposal() = runTest {
        var workspaceRevision = 1L
        val session = ChatSession("synthetic", "team", sessionId = "chat", aiAllowed = { true }, readDetail = { _, _, _ ->
            AgentConversationDetail(runtimeId = "r", agentRuntime = "codex", isOwner = true, messages = emptyList())
        }).also { opened += it }
        session.load()
        session.activateModelSettings(true) { workspaceRevision == 1L }
        val previous = session.modelSettings!!
        previous.restorePending(mapOf("model" to "b"))
        workspaceRevision = 3L // Away and back, even to the same workspace ID.
        assertFalse(previous.canStart)
        session.activateModelSettings(true) { workspaceRevision == 3L }
        assertNotSame(previous, session.modelSettings)
        session.disposeForConsent()
    }
    @Test fun aPickHeldDuringAReplySurvivesTheAppQuitting() = runTest {
        val kept = LaunchChats(kotlin.io.path.createTempDirectory("held-model").toFile())
        suspend fun open() = ChatSession("synthetic", "team", sessionId = "chat", aiAllowed = { true }, kept = kept, readDetail = { _, _, _ ->
            AgentConversationDetail(runtimeId = "r", agentRuntime = "codex", isOwner = true, messages = emptyList())
        }).also { opened += it; it.load(); it.activateModelSettings(true) }
        // Picked while the agent is replying, then the app is killed before the reply ends (#5613).
        open().modelSettings!!.restorePending(mapOf("model" to "b"))
        val relaunched = open()
        assertEquals(mapOf("model" to "b"), relaunched.modelSettings!!.pending)
        // Once it is no longer held, the next launch does not hold it again.
        relaunched.modelSettings!!.cancelPending()
        assertNull(kept.read("synthetic", "chat.model"))
        assertTrue(open().modelSettings!!.pending.isEmpty())
    }
    @Test fun aPickHeldInANewChatSurvivesTheAppQuitting() = runTest {
        val kept = LaunchChats(kotlin.io.path.createTempDirectory("held-model-new").toFile())
        AiAccess.activate("synthetic"); AiAccess.grant("synthetic")
        try {
            // A new chat is made on its own path, which has its id before the first message is sent (#5636).
            val created = newChat(kept).also { opened += it }
            created.seedFromListRow(AgentConversation(sessionId = created.sessionId, agentRuntime = "codex"))
            created.activateModelSettings(true)
            // Picked while the agent answers the first message, then the app is killed (#5636).
            created.modelSettings!!.restorePending(mapOf("model" to "b"))
            // Reopened from history on the next launch, where it is an ordinary chat.
            val relaunched = ChatSession("synthetic", "team", sessionId = created.sessionId, kept = kept, readDetail = { _, _, _ ->
                AgentConversationDetail(runtimeId = "r", agentRuntime = "codex", isOwner = true, messages = emptyList())
            }).also { opened += it; it.load(); it.activateModelSettings(true) }
            assertEquals(mapOf("model" to "b"), relaunched.modelSettings!!.pending)
        } finally { AiAccess.revoke() }
    }
    @Test fun aNewChatLeftBeforeItExistsHoldsNothingToRestore() = runTest {
        val directory = kotlin.io.path.createTempDirectory("held-model-dropped").toFile()
        val kept = LaunchChats(directory)
        AiAccess.activate("synthetic"); AiAccess.grant("synthetic")
        try {
            // Nothing is kept before the server confirms the chat, so leaving it keeps no orphan.
            val created = newChat(kept).also { opened += it }
            created.activateModelSettings(true)
            assertNull(created.modelSettings)
            created.disposeForConsent()
            assertNull(kept.read("synthetic", "${created.sessionId}.model"))
            assertTrue(directory.listFiles().orEmpty().isEmpty())
        } finally { AiAccess.revoke() }
    }

    /** As `AgentStore.newSession`: a new chat, which keeps what it holds where every chat does. */
    private fun newChat(kept: LaunchChats) = ChatSession.fresh("synthetic", "team", null, kept)
}
