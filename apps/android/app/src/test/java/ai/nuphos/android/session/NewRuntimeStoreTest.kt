package ai.nuphos.android.session

import ai.nuphos.android.data.*
import kotlinx.coroutines.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException

@OptIn(ExperimentalCoroutinesApi::class)
class NewRuntimeStoreTest {
    private val host = RuntimeDevice("host", "Laptop", true, null, "unavailable", null, null, null, "manage")
    private fun runtime(name: String = "Codex", signedIn: Boolean = true, provider: String = "codex") = AgentRuntime("old", provider, "Codex on Laptop", "active", "local", signedIn = signedIn,
        local = RuntimeHost("host", "Laptop", true, name))
    private class Api : RuntimeCreationTransport {
        val ids = mutableListOf<String>(); val removed = mutableListOf<String>()
        var failure: Exception? = null
        var gate: CompletableDeferred<Unit>? = null
        var discardFailure: Exception? = null
        override suspend fun create(deviceId: String, provider: String, instanceId: String, label: String): CreatedRuntime {
            ids += instanceId; gate?.await(); failure?.let { throw it }
            return CreatedRuntime(instanceId, "made", label)
        }
        val acps = mutableListOf<Pair<String, CustomAcpDraft>>()
        override suspend fun createCustomAcp(deviceId: String, label: String, draft: CustomAcpDraft): String { failure?.let { throw it }; acps += label to draft; return "acp" }
        override suspend fun discard(deviceId: String, instanceId: String) { discardFailure?.let { throw it }; removed += instanceId }
    }
    @Test fun providersReuseSignedOutAndAddAnotherAntigravity() {
        assertEquals(listOf("claude-code", "codex", "grok", "antigravity", "opencode", "dsh", "hermes", "pi", "cursor", "codebuddy", "minimax", "copilot", "omp"), NewRuntime.providers)
        assertEquals(setOf("dsh", "pi", "cursor", "codebuddy", "minimax", "copilot", "omp"), NewRuntime.previews)
        assertTrue(NewRuntime.action(listOf(runtime(signedIn = false)), "codex") is NewRuntime.Action.SignIn)
        // Each Antigravity has a home and an account of its own, so one already signed in
        // leaves room for another, as with every other provider.
        assertEquals("A computer without Antigravity can add it", NewRuntime.Action.Create, NewRuntime.action(emptyList(), "antigravity"))
        assertEquals(NewRuntime.Action.Create, NewRuntime.action(listOf(runtime()), "antigravity"))
        assertEquals("A computer with a signed-in Antigravity can add a second one",
            NewRuntime.Action.Create, NewRuntime.action(listOf(runtime(provider = "antigravity")), "antigravity"))
        assertTrue(NewRuntime.action(listOf(runtime(provider = "antigravity", signedIn = false)), "antigravity") is NewRuntime.Action.SignIn)
        assertEquals("Codex 3", NewRuntime.defaultName(listOf(runtime(), runtime("codex 2")), "codex"))
        assertTrue(NewRuntime.nameTaken(listOf(runtime()), " codEX "))
    }
    @Test fun aWindowsComputerLeavesOutMacAndLinuxOnlyProviders() {
        assertEquals(listOf("claude-code", "codex", "grok", "antigravity", "opencode", "dsh", "hermes", "pi", "omp"), NewRuntime.providersOn("win32"))
        listOf("darwin", "linux", null).forEach { assertEquals(NewRuntime.providers, NewRuntime.providersOn(it)) }
    }
    @Test fun aComputerThatReportsWindowsRefusesCursor() = runTest {
        val device = decodeRuntimeDevices(Json.parseToJsonElement("""{"devices":[{"deviceId":"pc","label":"PC","access":"owner","online":true,"platform":"win32"}]}""").jsonObject).single()
        val store = NewRuntimeStore(Api(), this, device, { emptyList() }, { true }, {}, {})
        store.choose("cursor"); assertNull(store.provider)
        store.choose("codex"); assertEquals("codex", store.provider)
    }
    @Test fun anyoneARunningComputerIsListedForCanAddAndEmptyHostsAreListed() {
        assertTrue(host.canAddRuntime)
        assertTrue(host.copy(access = "owner").canAddRuntime)
        assertFalse(host.copy(online = false).canAddRuntime)
        assertFalse(host.copy(box = RuntimeDevice.Box("paused")).canAddRuntime)
        assertTrue(host.copy(box = RuntimeDevice.Box("running")).canAddRuntime)
        assertTrue(runtimeGroups(emptyList(), listOf(host)).isEmpty())
        assertEquals(host, runtimeGroups(emptyList(), listOf(host), includeEmptyDevices = true).single().device)
    }
    @Test fun aFailedCreationIsReportedOnceAndOnlyWhileOpen() = runTest {
        val api = Api(); val failures = mutableListOf<Exception>()
        val store = NewRuntimeStore(api, this, host, { emptyList() }, { true }, {}, {}, createFailed = { failures += it })
        val refused = RuntimeHttpFailure(409, "refused")
        api.failure = refused
        store.choose("codex"); store.create(); advanceUntilIdle()
        assertEquals(listOf<Exception>(refused), failures)
        api.failure = null
        store.create(); advanceUntilIdle()
        assertEquals("made", store.runtime?.id); assertEquals(1, failures.size)
        // Closed while the request was out: nobody is looking at a failure any more.
        val late = Api().apply { gate = CompletableDeferred(); failure = IOException("offline") }
        val closing = NewRuntimeStore(late, this, host, { emptyList() }, { true }, {}, {}, createFailed = { failures += it })
        closing.choose("codex"); closing.create(); runCurrent(); closing.close(); late.gate!!.complete(Unit); advanceUntilIdle()
        assertEquals(1, failures.size)
    }
    private val ownComputer get() = host.copy(access = "owner", customAgentRemote = true)
    private val program = CustomAcpDraft("/opt/agent", "--acp\n\n--fast", "TOKEN=a=b")
    @Test fun customAcpIsOnlyForTheOwnerOfAComputerThatAllowsItAndHasNone() = runTest {
        fun offered(device: RuntimeDevice, existing: List<AgentRuntime> = emptyList()): Boolean {
            val store = NewRuntimeStore(Api(), this, device, { existing }, { true }, {}, {})
            store.choose("custom")
            assertEquals(store.offersCustomAcp, store.provider == "custom")
            return store.offersCustomAcp
        }
        assertTrue(offered(ownComputer))
        assertFalse(offered(ownComputer.copy(customAgentRemote = false)))
        assertFalse(offered(ownComputer.copy(access = "manage")))
        assertFalse(offered(ownComputer.copy(access = null)))
        assertFalse(offered(ownComputer, listOf(runtime(provider = "custom"))))
    }
    @Test fun customAcpIsAddedOnceAndForgotten() = runTest {
        val api = Api(); var done = 0
        val store = NewRuntimeStore(api, this, ownComputer, { emptyList() }, { true }, {}, { done++ })
        store.choose("custom"); assertFalse(store.canCreate)
        store.acp = program; assertTrue(store.canCreate)
        store.create(); advanceUntilIdle()
        assertEquals(listOf("Custom ACP" to program), api.acps); assertEquals(1, done)
        assertEquals("The form is cleared", CustomAcpDraft(), store.acp)
        store.close(); advanceUntilIdle()
        assertTrue("An added runtime is kept", api.removed.isEmpty()); assertTrue(api.ids.isEmpty())
    }
    @Test fun aRefusedCustomAcpSaysWhyAndReloadsTheList() = runTest {
        val api = Api(); api.failure = RuntimeHttpFailure(504, "agent_instance_timeout", "The computer did not answer."); var reloads = 0
        val store = NewRuntimeStore(api, this, ownComputer, { emptyList() }, { true }, {}, {}, { reloads++ })
        store.choose("custom"); store.acp = program; store.create(); advanceUntilIdle()
        assertEquals("The computer did not answer.", store.error); assertEquals(1, reloads); assertEquals(program, store.acp); assertFalse(store.busy)
        store.cancel(); assertEquals(CustomAcpDraft(), store.acp)
    }
    @Test fun existingSignInNeverDeletesAnInstance() = runTest {
        val api = Api(); var done = 0
        val store = NewRuntimeStore(api, this, host, { listOf(runtime(signedIn = false)) }, { true }, {}, { done++ })
        store.choose("codex"); assertEquals("old", store.runtime?.id)
        store.cancel(); advanceUntilIdle()
        assertEquals(1, done); assertTrue(api.ids.isEmpty()); assertTrue(api.removed.isEmpty())
    }
    @Test fun cancellationDeletesOnlyCreatedReceiptAndSuccessKeepsIt() = runTest {
        val api = Api(); var done = 0
        val store = NewRuntimeStore(api, this, host, { emptyList() }, { true }, {}, { done++ })
        store.choose("codex"); store.create(); advanceUntilIdle()
        assertEquals("made", store.runtime?.id)
        store.cancel(); advanceUntilIdle(); assertEquals(api.ids, api.removed); assertEquals(1, done)
        val keep = Api()
        val complete = NewRuntimeStore(keep, this, host, { emptyList() }, { true }, {}, {})
        complete.choose("codex"); complete.create(); advanceUntilIdle(); complete.complete(); complete.close(); advanceUntilIdle()
        assertTrue(keep.removed.isEmpty())
    }
    @Test fun lostResponseRetryUsesSameInstanceAndServer409IsVisible() = runTest {
        val api = Api(); api.failure = IOException()
        val store = NewRuntimeStore(api, this, host, { emptyList() }, { true }, {}, {})
        store.choose("codex"); store.create(); advanceUntilIdle()
        api.failure = RuntimeHttpFailure(409, "agent_instances_unavailable", "Update Nuphos on this computer.")
        store.create(); advanceUntilIdle()
        assertEquals(1, api.ids.distinct().size); assertEquals("Update Nuphos on this computer.", store.error)
    }
    @Test fun uncertainCreationIsCleanedOnCancelAndCleanupFailureCanBeRetried() = runTest {
        val api = Api(); api.failure = IOException(); var done = 0
        val store = NewRuntimeStore(api, this, host, { emptyList() }, { true }, {}, { done++ })
        store.choose("codex"); store.create(); advanceUntilIdle()
        assertFalse(store.canEditName)
        api.discardFailure = IOException(); store.cancel(); advanceUntilIdle()
        assertEquals(0, done); assertNotNull(store.error)
        api.discardFailure = null; store.cancel(); advanceUntilIdle()
        assertEquals(api.ids, api.removed); assertEquals(1, done)
    }
    @Test fun antigravityIsNamedThenCreatedAndRemovedWhenItsSignInIsLeft() = runTest {
        val api = Api(); var done = 0
        val store = NewRuntimeStore(api, this, host, { emptyList() }, { true }, {}, { done++ })
        store.choose("antigravity"); advanceUntilIdle()
        assertTrue("Antigravity was created before it was named", api.ids.isEmpty())
        assertEquals("Antigravity", store.name)
        store.name = "Work"; store.create(); advanceUntilIdle()
        assertEquals("made", store.runtime?.id)
        store.cancel(); advanceUntilIdle()
        assertEquals("Leaving a new Antigravity's sign-in kept its instance", api.ids, api.removed); assertEquals(1, done)
        // A lost answer is cleaned up with the exact instance asked for, as for any other runtime.
        val lost = Api(); lost.failure = IOException(); var closed = 0
        val retry = NewRuntimeStore(lost, this, host, { emptyList() }, { true }, {}, { closed++ })
        retry.choose("antigravity"); retry.create(); advanceUntilIdle()
        retry.cancel(); advanceUntilIdle()
        assertEquals("A lost Antigravity creation was not removed", lost.ids, lost.removed); assertEquals(1, closed)
    }
    @Test fun sourceInvalidatedBeforeDispatchNeverCreates() = runTest {
        val api = Api(); var current = true
        val store = NewRuntimeStore(api, this, host, { emptyList() }, { current }, {}, {})
        store.choose("codex"); store.create(); current = false; store.close(); advanceUntilIdle()
        assertTrue(api.ids.isEmpty()); assertTrue(api.removed.isEmpty()); assertNull(store.runtime)
    }
    @Test fun accountChangeWhileCreateIsInFlightCleansUpWithoutPublishing() = runTest {
        val api = Api(); api.gate = CompletableDeferred(); var current = true
        val store = NewRuntimeStore(api, this, host, { emptyList() }, { current }, {}, {})
        store.choose("codex"); store.create(); runCurrent(); current = false; store.close()
        api.gate!!.complete(Unit); advanceUntilIdle()
        assertNull(store.runtime); assertEquals(api.ids, api.removed)
    }
}
