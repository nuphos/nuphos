package ai.nuphos.android.session

import ai.nuphos.android.data.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class RuntimeSetupStoreTest {
    private val runtime = AgentRuntime("saved-id", "codex", "Saved", "active", "external")
    private val attempt = RuntimeLogin("00000000-0000-4000-8000-000000000001", "starting", 100_000)
    private class Fixture(val runtime: AgentRuntime, val attempt: RuntimeLogin) : RuntimeTransport {
        var starts = 0; var reads = 0; var codes = 0; var cancels = 0
        var catalog = listOf(runtime); var login = attempt
        var error: Exception? = null; var codeError: Exception? = null; var readError: Exception? = null
        var held: CompletableDeferred<Unit>? = null
        override suspend fun catalog(): List<AgentRuntime> { reads++; readError?.let { throw it }; return catalog }
        override suspend fun start(runtimeId: String): RuntimeLogin { starts++; held?.await(); error?.let { throw it }; return login }
        var logins = 0; var loginHeld: CompletableDeferred<Unit>? = null
        override suspend fun login(runtimeId: String): RuntimeLogin { logins++; loginHeld?.await(); readError?.let { throw it }; return login }
        override suspend fun code(runtimeId: String, attemptId: String, code: String): RuntimeLogin { codes++; answers += code; codeError?.let { throw it }; return answered.removeFirstOrNull()?.also { login = next ?: it } ?: login }
        val answers = mutableListOf<String>(); val answered = mutableListOf<RuntimeLogin>()
        /** The sign-in that follows an answered one. */
        var next: RuntimeLogin? = null
        override suspend fun cancel(runtimeId: String, attemptId: String) { cancels++ }
        var checks = 0; var wakes = 0; var onlineAfter = 0; var statusError: Exception? = null
        override suspend fun online(runtimeId: String, wake: Boolean): Boolean {
            checks++; if (wake) wakes++; statusError?.let { throw it }; return checks > onlineAfter
        }
    }
    private fun fixture() = Fixture(runtime, attempt)
    private fun TestScope.signInStore(api: Fixture): Pair<RuntimeSetupStore, RuntimeSelections.Selection> {
        val selection = RuntimeSelections().bind("a", "t"); selection.saveCatalog(listOf(runtime)); selection.select(runtime.id)
        return RuntimeSetupStore(api, this, { true }, { true }, selection, {}, { 0 }) to selection
    }
    private val second = attempt.copy(attemptId = "00000000-0000-4000-8000-000000000002", state = "awaiting_authorization")
    /** Signs in on [runtime] (A) with [first], then moves the sheet to a second runtime (B), as the runtimes page does. */
    private fun TestScope.signInThenFocusOther(api: Fixture, first: RuntimeLogin, cancel: Boolean = false): Triple<RuntimeSetupStore, RuntimeSelections.Selection, AgentRuntime> {
        val other = runtime.copy(id = "other", label = "Other"); api.catalog = listOf(runtime, other); api.login = first
        val selection = RuntimeSelections().bind("a", "t"); selection.saveCatalog(api.catalog); selection.select(runtime.id)
        val store = RuntimeSetupStore(api, this, { true }, { true }, selection, {}, { 0 })
        store.open(); advanceUntilIdle()
        store.startLogin(); advanceUntilIdle(); assertEquals(runtime.id, selection.loginRuntimeId)
        if (cancel) { store.cancelLogin(); advanceUntilIdle(); assertEquals("cancelled", store.state.attempt?.state) }
        assertTrue(store.focusSignIn(other.id)); api.login = second
        return Triple(store, selection, other)
    }
    private fun assertSignsInOnOther(api: Fixture, store: RuntimeSetupStore, selection: RuntimeSelections.Selection, other: AgentRuntime, scope: TestScope) {
        store.startLogin(); scope.advanceUntilIdle()
        assertEquals(2, api.starts); assertTrue(selection.loginReview); assertEquals(other.id, selection.loginRuntimeId)
        assertEquals(second.attemptId, selection.loginAttemptId); assertEquals(second.attemptId, store.state.attempt?.attemptId)
        store.close()
    }
    private val waiting = attempt.copy(state = "awaiting_authorization")
    private val openAiKey = "sk-" + "a".repeat(24)
    @Test fun aKeyIsSentOnceTheRuntimeWaitsForIt() = runTest {
        val api = fixture(); val (store, _) = signInStore(api); api.held = CompletableDeferred()
        api.login = waiting; api.answered += waiting.copy(state = "connected")
        store.signInWithKey(" $openAiKey\n"); runCurrent()
        assertTrue(store.answerQueued); assertTrue(api.answers.isEmpty())
        api.held!!.complete(Unit); advanceUntilIdle()
        assertEquals(listOf(openAiKey), api.answers); assertFalse(store.answerQueued)
        assertEquals("connected", store.state.attempt?.state)
        store.close()
    }
    @Test fun aRefusedKeyIsNotSentAgainAndAnotherCanFollow() = runTest {
        val api = fixture(); val (store, _) = signInStore(api)
        api.login = waiting; api.answered += waiting.copy(state = "failed", error = "Not a valid key.")
        store.signInWithKey(openAiKey); advanceUntilIdle()
        assertEquals("Not a valid key.", store.state.attempt?.error); assertEquals(1, api.answers.size)
        api.login = second; api.answered += second.copy(state = "connected")
        store.signInWithKey("sk-" + "b".repeat(24)); advanceUntilIdle()
        assertEquals(2, api.starts); assertEquals("sk-" + "b".repeat(24), api.answers.last()); assertEquals("connected", store.state.attempt?.state)
        store.close()
    }
    @Test fun anotherKeyFollowsARefusedOneWhoseReadFailed() = runTest {
        val api = fixture(); val (store, _) = signInStore(api)
        api.login = waiting; api.answered += waiting.copy(state = "failed", error = "Not a valid key.")
        store.signInWithKey(openAiKey); advanceUntilIdle()
        api.readError = IOException(); store.refreshLogin(); advanceUntilIdle(); api.readError = null
        assertEquals("Not a valid key.", store.state.attempt?.error)
        api.login = second; api.answered += second.copy(state = "connected")
        store.signInWithKey("sk-" + "b".repeat(24)); advanceUntilIdle()
        assertEquals(2, api.starts); assertEquals("sk-" + "b".repeat(24), api.answers.last()); assertEquals("connected", store.state.attempt?.state)
        store.close()
    }
    @Test fun aSentKeyIsReadAgainAfterTwoFailedReads() = runTest {
        val api = fixture(); val (store, _) = signInStore(api); store.setForeground(true)
        api.login = waiting; api.answered += waiting.copy(codeSubmitted = true)
        store.signInWithKey(openAiKey); runCurrent(); assertTrue(store.state.attempt!!.codeSubmitted)
        api.login = waiting.copy(state = "connected"); api.readError = IOException(); val reads = api.logins; advanceUntilIdle()
        assertEquals("The poll and one more read", reads + 2, api.logins); assertFalse(store.state.loginReconciled); assertTrue(store.state.attempt!!.pending)
        api.readError = null; store.retryLogin(); advanceUntilIdle()
        assertEquals("connected", store.state.attempt?.state); assertEquals(1, api.starts); assertEquals(1, api.answers.size)
        store.close()
    }
    @Test fun aKeyStillQueuedWhenItsSignInExpiresIsForgotten() = runTest {
        val api = fixture(); val selection = RuntimeSelections().bind("a", "t"); selection.saveCatalog(listOf(runtime)); selection.select(runtime.id)
        val store = RuntimeSetupStore(api, this, { true }, { true }, selection, {}, { testScheduler.currentTime })
        store.open(); store.setForeground(true); advanceTimeBy(1)
        store.signInWithKey(openAiKey); advanceTimeBy(50_000); assertTrue(store.answerQueued)
        advanceTimeBy(60_000); assertFalse(store.answerQueued); assertEquals("failed", store.state.attempt?.state); assertTrue(api.answers.isEmpty())
        store.close()
    }
    @Test fun aQueuedKeyCanBeCancelled() = runTest {
        val api = fixture(); val (store, _) = signInStore(api); store.open(); runCurrent()
        store.signInWithKey(openAiKey); runCurrent(); assertTrue(store.answerQueued)
        store.cancelLogin(); runCurrent()
        assertFalse(store.answerQueued); assertEquals(1, api.cancels); assertEquals("cancelled", store.state.attempt?.state); assertTrue(api.answers.isEmpty())
        store.close()
    }
    @Test fun closingForgetsAQueuedKey() = runTest {
        val api = fixture(); val (store, _) = signInStore(api); api.held = CompletableDeferred(); api.login = waiting
        store.signInWithKey(openAiKey); runCurrent(); store.close(); assertFalse(store.answerQueued)
        api.held!!.complete(Unit); advanceUntilIdle(); assertTrue(api.answers.isEmpty())
    }
    @Test fun removingAKeySignsOutAndStartsOver() = runTest {
        val api = fixture(); val (store, selection) = signInStore(api)
        api.login = waiting; api.answered += waiting.copy(state = "signed_out")
        store.removeKey(); runCurrent(); advanceUntilIdle()
        assertEquals(listOf("sign-out"), api.answers); assertFalse(store.removingKey); assertNull(store.state.attempt); assertFalse(selection.loginReview)
        assertEquals("Its sign-in is not started for it", 1, api.starts)
        store.close()
    }
    @Test fun switchingToTheAccountRemovesTheKeyThenSignsIn() = runTest {
        val api = fixture(); val (store, selection) = signInStore(api)
        api.login = waiting; api.answered += waiting.copy(state = "signed_out"); api.next = second
        store.removeKey(thenAccount = true); runCurrent()
        assertEquals(listOf("sign-out"), api.answers); assertEquals(2, api.starts); assertEquals(second.attemptId, store.state.attempt?.attemptId); assertFalse(store.removingKey)
        store.close()
    }
    @Test fun aConnectedSignInDoesNotBlockAnotherRuntime() = runTest {
        val api = fixture(); val (store, selection, other) = signInThenFocusOther(api, attempt.copy(state = "connected"))
        assertSignsInOnOther(api, store, selection, other, this)
    }
    @Test fun aCancelledSignInDoesNotBlockAnotherRuntime() = runTest {
        val api = fixture(); val (store, selection, other) = signInThenFocusOther(api, attempt.copy(state = "awaiting_authorization"), cancel = true)
        assertEquals(1, api.cancels); assertSignsInOnOther(api, store, selection, other, this)
    }
    @Test fun aFailedSignInDoesNotBlockAnotherRuntime() = runTest {
        val api = fixture(); val (store, selection, other) = signInThenFocusOther(api, attempt.copy(state = "failed"))
        assertSignsInOnOther(api, store, selection, other, this)
    }
    @Test fun aPendingSignInDoesNotBlockAnotherRuntime() = runTest {
        val api = fixture(); val (store, selection, other) = signInThenFocusOther(api, attempt.copy(state = "awaiting_authorization"))
        assertSignsInOnOther(api, store, selection, other, this)
    }
    @Test fun returningToARuntimeAfterAnotherSignedInStartsItFresh() = runTest {
        val api = fixture(); val (store, selection, other) = signInThenFocusOther(api, attempt.copy(state = "awaiting_authorization"))
        store.startLogin(); advanceUntilIdle(); assertEquals(other.id, selection.loginRuntimeId)
        // The first runtime's earlier attempt is no longer the one under review, so it is not read back.
        val reads = api.logins
        assertTrue(store.focusSignIn(runtime.id)); advanceUntilIdle()
        assertEquals(reads, api.logins); assertNull(store.state.attempt)
        api.login = attempt.copy(attemptId = "00000000-0000-4000-8000-000000000003", state = "awaiting_authorization")
        store.startLogin(); advanceUntilIdle()
        assertEquals(3, api.starts); assertEquals(runtime.id, selection.loginRuntimeId); assertEquals(api.login.attemptId, store.state.attempt?.attemptId)
        store.close()
    }
    @Test fun tryAgainAfterAFinishedAttemptWaitsForTheRuntimeAndStartsANewOne() = runTest {
        val api = fixture(); api.login = attempt.copy(state = "failed")
        val (store, selection) = signInStore(api)
        store.startLogin(); advanceUntilIdle()
        assertEquals(1, api.starts); assertTrue(selection.loginReview); assertEquals("failed", store.state.attempt?.state)
        val second = attempt.copy(attemptId = "00000000-0000-4000-8000-000000000002", state = "awaiting_authorization")
        api.login = second; api.onlineAfter = api.checks + 1
        store.retryLogin(); runCurrent()
        assertEquals(1, api.starts); assertTrue(store.state.waking) // The wake check comes first.
        advanceUntilIdle()
        assertEquals(2, api.starts); assertEquals(second.attemptId, selection.loginAttemptId); assertEquals(second.attemptId, store.state.attempt?.attemptId)
        store.close()
    }
    @Test fun tryAgainWithAPendingOrUnknownAttemptOnlyReadsItAgain() = runTest {
        val pendingApi = fixture(); pendingApi.login = attempt.copy(state = "awaiting_authorization")
        val (pending, _) = signInStore(pendingApi)
        pending.startLogin(); advanceUntilIdle(); val reads = pendingApi.logins
        pending.retryLogin(); advanceUntilIdle()
        assertEquals(1, pendingApi.starts); assertEquals(reads + 1, pendingApi.logins)
        pending.close()
        // After a restart the saved review knows only the runtime, not the attempt.
        val unknownApi = fixture(); unknownApi.login = attempt.copy(state = "awaiting_authorization")
        val (unknown, selection) = signInStore(unknownApi)
        selection.loginReview = true; selection.loginRuntimeId = runtime.id; selection.loginProvider = runtime.provider
        assertNull(unknown.state.attempt)
        unknown.retryLogin(); advanceUntilIdle()
        assertEquals(0, unknownApi.starts); assertEquals(1, unknownApi.logins); assertEquals(attempt.attemptId, unknown.state.attempt?.attemptId)
        unknown.close()
    }
    @Test fun reopeningRequiresFreshCatalogAcknowledgmentAndRejectsRemovedRuntime() = runTest {
        val api = fixture()
        var gate: CompletableDeferred<Unit>? = null
        val transport = object : RuntimeTransport by api {
            override suspend fun catalog(): List<AgentRuntime> { gate?.await(); return api.catalog() }
        }
        val selection = RuntimeSelections().bind("a", "t")
        val store = RuntimeSetupStore(transport, this, { true }, { true }, selection, {})
        store.open(); advanceUntilIdle()
        val firstRevision = store.state.catalogRevision
        assertTrue(store.state.catalogLoaded)
        store.close()
        assertFalse(store.state.catalogLoaded)
        gate = CompletableDeferred(); api.catalog = emptyList()
        store.open(); runCurrent()
        assertFalse(store.state.catalogLoaded)
        assertEquals(firstRevision, store.state.catalogRevision)
        assertFalse(store.focusSignIn(runtime.id))
        assertEquals(runtime, selection.catalog.single()) // Cached data cannot authorize entry.
        gate!!.complete(Unit); advanceUntilIdle()
        assertTrue(store.state.catalogLoaded)
        assertTrue(store.state.catalogRevision > firstRevision)
        assertTrue(selection.catalog.isEmpty())
        assertFalse(store.focusSignIn(runtime.id))
        store.close(); api.readError = IOException("fresh read failed")
        store.open(); advanceUntilIdle()
        assertFalse(store.state.catalogLoaded)
        assertFalse(store.focusSignIn(runtime.id))
        store.close()
    }
    @Test fun detailSigninFocusPreservesDefaultAndNeverFallsBackWhenTargetDisappears() = runTest {
        val api = fixture(); val other = runtime.copy(id = "external", kind = "external")
        api.catalog = listOf(runtime, other)
        val selection = RuntimeSelections().bind("a", "t")
        selection.saveCatalog(api.catalog); selection.select(runtime.id)
        val store = RuntimeSetupStore(api, this, { true }, { true }, selection, {}, { 0 })
        store.open(); advanceUntilIdle()
        assertTrue(store.focusSignIn(other.id)); assertEquals(runtime.id, selection.selectedId)
        assertEquals(other.id, store.signInRuntime?.id)
        store.startLogin(); advanceUntilIdle(); assertEquals(other.id, selection.loginRuntimeId)
        api.catalog = listOf(runtime); store.refresh(); advanceUntilIdle()
        assertNull(store.signInRuntime); store.startLogin(); advanceUntilIdle(); assertEquals(1, api.starts)
        store.clearSignInFocus(); assertEquals(runtime.id, store.signInRuntime?.id)
        assertEquals(runtime.id, selection.selectedId)
    }
    @Test fun leavingDetailSigninFocusIgnoresPendingAttempt() = runTest {
        val api = fixture(); val other = runtime.copy(id = "other")
        api.catalog = listOf(runtime, other)
        val selection = RuntimeSelections().bind("a", "t"); selection.saveCatalog(api.catalog); selection.select(runtime.id)
        val store = RuntimeSetupStore(api, this, { true }, { true }, selection, {}, { 0 })
        store.open(); advanceUntilIdle(); assertTrue(store.focusSignIn(other.id))
        api.held = CompletableDeferred(); store.startLogin(); runCurrent()
        store.clearSignInFocus(); api.held!!.complete(Unit); advanceUntilIdle()
        assertNull(store.state.attempt); assertFalse(store.state.busy)
        assertTrue(selection.loginReview); assertEquals(other.id, selection.loginRuntimeId)
        assertEquals(runtime.id, selection.selectedId)
    }
    @Test fun selectionRetainsMissingIdAndNeverFallsBack() {
        val owner = RuntimeSelections(); val a = owner.bind("a", "t")
        a.saveCatalog(listOf(runtime)); assertTrue(a.select(runtime.id))
        assertEquals(runtime, owner.bind("a", "t").selected)
        a.saveCatalog(listOf(runtime.copy(id = "other")))
        assertTrue(a.reselectionRequired); assertNull(a.selected)
        assertNull(owner.bind("a", "other").selected); owner.clear(); assertNull(owner.bind("a", "t").selected)
    }
    @Test fun disabledUnknownAndDeletingCannotSelect() {
        val selected = RuntimeSelections().bind("a", "t")
        for (item in listOf(runtime.copy(status = "disabled"), runtime.copy(provider = "unknown"), runtime.copy(deleting = true), runtime.copy(kind = "unknown"))) {
            selected.saveCatalog(listOf(item)); assertFalse(selected.select(item.id))
        }
    }
    @Test fun unknownLoginStartReadsBeforeExplicitRestartAnd404DoesNotConnect() = runTest {
        val api = fixture(); api.error = IOException(); api.readError = RuntimeLoginAbsent()
        val selection = RuntimeSelections().bind("a", "t"); selection.saveCatalog(listOf(runtime)); selection.select(runtime.id)
        val store = RuntimeSetupStore(api, this, { true }, { true }, selection, {}, { 0 })
        store.startLogin(); advanceUntilIdle(); store.startLogin(); advanceUntilIdle()
        assertEquals(1, api.starts); assertTrue(selection.loginReview); assertNull(store.state.attempt)
        assertFalse(store.state.loginReconciled)
    }
    @Test fun wrongAttemptCannotReplaceSubmitOrCancel() = runTest {
        val api = fixture(); val selection = RuntimeSelections().bind("a", "t"); selection.saveCatalog(listOf(runtime)); selection.select(runtime.id)
        val store = RuntimeSetupStore(api, this, { true }, { true }, selection, {}, { 0 })
        store.startLogin(); advanceUntilIdle()
        api.login = attempt.copy(attemptId = "00000000-0000-4000-8000-000000000002", state = "awaiting_authorization", authorizationUrl = "https://example.test/auth")
        store.refreshLogin(); advanceUntilIdle(); store.submitCode("code#state"); store.cancelLogin(); advanceUntilIdle()
        assertEquals(attempt.attemptId, store.state.attempt?.attemptId); assertEquals(0, api.codes); assertEquals(0, api.cancels)
    }
    @Test fun codeExpiryAndDismissalStopWork() = runTest {
        val api = fixture(); api.login = attempt.copy(state = "awaiting_authorization", authorizationUrl = "https://example.test/auth")
        var now = 0L; val selection = RuntimeSelections().bind("a", "t"); selection.saveCatalog(listOf(runtime)); selection.select(runtime.id)
        val store = RuntimeSetupStore(api, this, { true }, { true }, selection, {}, { now })
        store.startLogin(); advanceUntilIdle(); store.submitCode("missing-state"); advanceUntilIdle(); assertEquals(0, api.codes)
        now = attempt.expiresAt; store.submitCode("code#state"); store.cancelLogin(); advanceUntilIdle()
        assertEquals(0, api.codes); assertEquals(0, api.cancels)
        store.close(); assertNull(store.state.attempt)
    }
    private fun TestScope.selected(api: Fixture): RuntimeSetupStore {
        val selection = RuntimeSelections().bind("a", "t"); selection.saveCatalog(listOf(runtime)); selection.select(runtime.id)
        return RuntimeSetupStore(api, this, { true }, { true }, selection, {}, { 0 })
    }
    @Test fun offlineRuntimeIsWokenAndAwaitedBeforeSignInStarts() = runTest {
        val api = fixture(); api.onlineAfter = 3
        val store = selected(api)
        store.startLogin(); runCurrent()
        assertTrue(store.state.waking); assertEquals(1, api.checks); assertEquals(0, api.starts)
        advanceTimeBy(RuntimeSetupStore.WAKE_INTERVAL_MS); runCurrent(); assertEquals(2, api.checks); assertEquals(0, api.starts)
        advanceUntilIdle()
        assertEquals(4, api.checks); assertEquals(4, api.wakes); assertEquals(1, api.starts); assertFalse(store.state.waking)
    }
    @Test fun wakeWaitGivesUpAfterBoundAndStillStartsSignIn() = runTest {
        val api = fixture(); api.onlineAfter = Int.MAX_VALUE
        val store = selected(api)
        store.startLogin(); advanceUntilIdle()
        assertEquals(RuntimeSetupStore.WAKE_ATTEMPTS, api.checks); assertEquals(1, api.starts); assertFalse(store.state.waking)
        assertEquals(RuntimeSetupStore.WAKE_ATTEMPTS * RuntimeSetupStore.WAKE_INTERVAL_MS, currentTime)
    }
    @Test fun closingDuringWakeWaitNeverStartsSignIn() = runTest {
        val api = fixture(); api.onlineAfter = Int.MAX_VALUE
        val store = selected(api)
        store.startLogin(); runCurrent(); assertTrue(store.state.waking)
        store.close(); advanceUntilIdle()
        assertEquals(0, api.starts); assertFalse(store.state.waking); assertTrue(api.checks < RuntimeSetupStore.WAKE_ATTEMPTS)
    }
    @Test fun loginRequiredCountsAsReadyAndMissingRuntimeIsFatal() = runTest {
        val api = fixture(); api.statusError = RuntimeHttpFailure(409, "runtime_login_required")
        selected(api).also { it.startLogin(); advanceUntilIdle() }
        assertEquals(1, api.checks); assertEquals(1, api.starts)
        val missing = fixture(); missing.statusError = RuntimeHttpFailure(404, "runtime_not_found")
        val store = selected(missing); store.startLogin(); advanceUntilIdle()
        assertEquals(1, missing.checks); assertEquals(0, missing.starts); assertNotNull(store.state.error)
        val flaky = fixture(); flaky.statusError = IOException(); selected(flaky).also { it.startLogin(); runCurrent() }
        assertEquals(0, flaky.starts); flaky.statusError = null; advanceUntilIdle(); assertEquals(1, flaky.starts)
    }
    @Test fun connectedRefreshesCatalogButDoesNotAssertReadiness() = runTest {
        val api = fixture(); api.login = attempt.copy(state = "connected")
        val selection = RuntimeSelections().bind("a", "t"); selection.saveCatalog(listOf(runtime)); selection.select(runtime.id)
        val store = RuntimeSetupStore(api, this, { true }, { true }, selection, {}, { 0 })
        store.startLogin(); advanceUntilIdle(); assertEquals(1, api.reads); assertEquals("connected", store.state.attempt?.state)
    }
    @Test fun selectionChangeStartsTheOtherRuntimeAndLeavesTheFirstUnread() = runTest {
        // Like iOS, a sign-in still running on one runtime does not hold another back; the server keeps one per runtime.
        val api = fixture(); val other = runtime.copy(id = "other")
        val selection = RuntimeSelections().bind("a", "t"); selection.saveCatalog(listOf(runtime, other)); selection.select(runtime.id)
        val store = RuntimeSetupStore(api, this, { true }, { true }, selection, {}, { 0 })
        store.startLogin(); advanceUntilIdle(); selection.select(other.id); api.login = second; store.startLogin(); advanceUntilIdle()
        assertEquals(2, api.starts); assertEquals(other.id, selection.loginRuntimeId); assertEquals(second.attemptId, selection.loginAttemptId)
        // The first runtime's attempt is no longer under review, so a refresh there reads nothing.
        val logins = api.logins
        selection.select(runtime.id); store.refreshLogin(); advanceUntilIdle()
        assertEquals(logins, api.logins); assertEquals(other.id, selection.loginRuntimeId)
    }
    @Test fun overlappingRefreshCannotEraseAcceptedCatalogState() = runTest {
        val api = fixture(); val selection = RuntimeSelections().bind("a", "t")
        val store = RuntimeSetupStore(api, this, { true }, { true }, selection, {}, { 0 })
        store.open(); advanceUntilIdle(); assertTrue(store.state.catalogLoaded)
        selection.select(runtime.id)
        api.held = CompletableDeferred(); store.startLogin(); runCurrent()
        store.refresh(); assertTrue(store.state.catalogLoaded)
        api.held!!.complete(Unit); advanceUntilIdle()
    }

    @Test fun browserRechecksExpiryRoleAndSelectedAttemptAtClickTime() = runTest {
        val api = fixture(); api.login = attempt.copy(state = "awaiting_authorization", authorizationUrl = "https://example.test/auth")
        var clock = 0L; var admin = true
        val selection = RuntimeSelections().bind("a", "t"); selection.saveCatalog(listOf(runtime, runtime.copy(id = "other"))); selection.select(runtime.id)
        val store = RuntimeSetupStore(api, this, { true }, { admin }, selection, {}, { clock })
        store.startLogin(); advanceUntilIdle()
        assertEquals("https://example.test/auth", store.authorizationUrlFor(attempt.attemptId))
        assertNull(store.authorizationUrlFor("wrong")); admin = false; assertNull(store.authorizationUrlFor(attempt.attemptId))
        admin = true; clock = attempt.expiresAt; assertNull(store.authorizationUrlFor(attempt.attemptId))
        clock = 0; selection.select("other"); assertNull(store.authorizationUrlFor(attempt.attemptId))
        store.close(); assertNull(store.authorizationUrlFor(attempt.attemptId))
    }
    @Test fun foregroundPollingStopsAtPauseDismissalAndExpiry() = runTest {
        val api = fixture(); var clock = 0L
        val selection = RuntimeSelections().bind("a", "t"); selection.saveCatalog(listOf(runtime)); selection.select(runtime.id)
        val store = RuntimeSetupStore(api, this, { true }, { true }, selection, {}, { clock })
        store.startLogin(); advanceUntilIdle(); store.setForeground(true); runCurrent()
        store.setForeground(false); advanceTimeBy(10_000); runCurrent(); assertFalse(store.state.busy)
        clock = attempt.expiresAt; store.setForeground(true); runCurrent()
        assertEquals("failed", store.state.attempt?.state); store.close(); advanceUntilIdle(); assertNull(store.state.attempt)
    }

    @Test fun backgroundPollingKeepsTheAnswerFieldEditable() = runTest {
        val api = fixture(); api.login = attempt.copy(state = "awaiting_authorization", authorizationUrl = "https://example.test/auth")
        val (store, _) = signInStore(api)
        store.startLogin(); runCurrent(); store.setForeground(true); runCurrent()
        val reads = api.logins; val held = CompletableDeferred<Unit>(); api.loginHeld = held
        advanceTimeBy(3_001)
        // The poll is in flight, yet the sheet is not busy, so the field keeps its focus and keyboard.
        assertEquals(reads + 1, api.logins); assertFalse(store.state.busy); assertTrue(store.state.loginReconciled)
        api.loginHeld = null; held.complete(Unit); runCurrent(); assertFalse(store.state.busy)
        advanceTimeBy(3_001); assertEquals(reads + 2, api.logins); assertFalse(store.state.busy)
        // A changed attempt still goes through the regular path, which adopts the poll's read rather than reading again.
        api.login = api.login.copy(state = "connected"); val before = api.logins; advanceTimeBy(3_001); runCurrent()
        assertEquals("connected", store.state.attempt?.state); assertFalse(store.state.busy); assertEquals(before + 1, api.logins)
        store.close()
    }

    @Test fun sameIdProviderChangeCannotReusePendingAuthorization() = runTest {
        val api = fixture(); api.login = attempt.copy(state = "awaiting_authorization", authorizationUrl = "https://example.test/auth")
        val selection = RuntimeSelections().bind("a", "t"); selection.saveCatalog(listOf(runtime)); selection.select(runtime.id)
        val store = RuntimeSetupStore(api, this, { true }, { true }, selection, {}, { 0 })
        store.startLogin(); advanceUntilIdle()
        selection.saveCatalog(listOf(runtime.copy(provider = "claude-code")))
        assertNull(store.authorizationUrlFor(attempt.attemptId))
        store.submitCode("code#state"); store.cancelLogin(); advanceUntilIdle()
        assertEquals(0, api.codes); assertEquals(0, api.cancels)
    }

    @Test fun uncertainCodeMustReadStatusBeforeAnyFurtherCodeWrite() = runTest {
        val api = fixture(); api.login = attempt.copy(state = "awaiting_authorization", authorizationUrl = "https://example.test/auth")
        val selection = RuntimeSelections().bind("a", "t"); selection.saveCatalog(listOf(runtime)); selection.select(runtime.id)
        val store = RuntimeSetupStore(api, this, { true }, { true }, selection, {}, { 0 })
        store.startLogin(); advanceUntilIdle(); api.codeError = IOException()
        store.submitCode("code#state"); advanceUntilIdle(); store.submitCode("code#state"); advanceUntilIdle()
        assertEquals(1, api.codes); assertFalse(store.state.loginReconciled)
        api.login = api.login.copy(codeSubmitted = true); store.refreshLogin(); advanceUntilIdle()
        store.submitCode("code#state"); advanceUntilIdle(); assertEquals(1, api.codes)
    }

    @Test fun pollingKeepsTheShownAttemptUntilAReadFails() = runTest {
        val api = fixture(); api.login = attempt.copy(state = "awaiting_authorization", step = RuntimeLoginStep("choose", options = listOf(RuntimeLoginOption("a", "A"))))
        val selection = RuntimeSelections().bind("a", "t"); selection.saveCatalog(listOf(runtime)); selection.select(runtime.id)
        val store = RuntimeSetupStore(api, this, { true }, { true }, selection, {}, { 0 })
        store.startLogin(); advanceUntilIdle(); assertTrue(store.state.loginReconciled)
        // While a read is in flight, the steps on screen stay and every action waits.
        api.loginHeld = CompletableDeferred(); store.refreshLogin(); runCurrent()
        assertTrue(store.state.busy); assertTrue(store.state.loginReconciled); assertEquals("choose", store.state.attempt?.step?.kind)
        store.submitCode("a"); assertEquals(0, api.codes)
        api.loginHeld!!.complete(Unit); advanceUntilIdle(); assertTrue(store.state.loginReconciled)
        // A failed read leaves the attempt unconfirmed, as before.
        api.loginHeld = null; api.readError = IOException(); store.refreshLogin(); advanceUntilIdle()
        assertFalse(store.state.loginReconciled); store.submitCode("a"); advanceUntilIdle(); assertEquals(0, api.codes)
        store.close()
    }

    /** Each reported sign-in failure: the request's error, or "attempt" when the attempt itself failed. */
    private fun TestScope.reporting(api: Fixture, failures: MutableList<String>, now: () -> Long = { 0 }): RuntimeSetupStore {
        val selection = RuntimeSelections().bind("a", "t"); selection.saveCatalog(listOf(runtime)); selection.select(runtime.id)
        return RuntimeSetupStore(api, this, { true }, { true }, selection, {}, now, signInFailed = {
            failures += when (it) { null -> "attempt"; is RuntimeHttpFailure -> "${it.status}"; else -> it.javaClass.simpleName }
        })
    }
    private val awaiting = attempt.copy(state = "awaiting_authorization", authorizationUrl = "https://example.test/auth")
    @Test fun aRefusedStartAndARefusedCodeAreOneFailureEach() = runTest {
        val api = fixture(); api.login = awaiting; val failures = mutableListOf<String>(); val store = reporting(api, failures)
        api.error = RuntimeHttpFailure(409, null); store.startLogin(); advanceUntilIdle()
        assertEquals(listOf("409"), failures)
        api.error = null; store.startLogin(); advanceUntilIdle()
        api.codeError = IOException(); store.submitCode("code#state"); advanceUntilIdle()
        assertEquals(listOf("409", "IOException"), failures)
        // The same attempt then reads as failed: that code was already counted.
        api.login = attempt.copy(state = "failed"); store.refreshLogin(); advanceUntilIdle()
        assertEquals("failed", store.state.attempt?.state); assertEquals(listOf("409", "IOException"), failures)
        // Try again is a new start, and may fail on its own.
        store.retryLogin(); advanceUntilIdle(); assertEquals(listOf("409", "IOException", "attempt"), failures)
        store.close()
    }
    @Test fun aRuntimeThatIsGoneBeforeSignInStartsIsAFailure() = runTest {
        val api = fixture(); api.statusError = RuntimeHttpFailure(404, null); val failures = mutableListOf<String>()
        val store = reporting(api, failures); store.startLogin(); advanceUntilIdle()
        assertEquals(0, api.starts); assertEquals(listOf("404"), failures); store.close()
    }
    @Test fun anUnclearStartIsAFailureOnlyWhenItCannotBeReadBack() = runTest {
        val api = fixture(); api.login = awaiting; api.error = RuntimeHttpFailure(503, null)
        val started = mutableListOf<String>(); val store = reporting(api, started)
        store.startLogin(); advanceUntilIdle()
        assertEquals("awaiting_authorization", store.state.attempt?.state); assertEquals(emptyList<String>(), started); store.close()
        val lost = mutableListOf<String>(); val other = reporting(api, lost); api.readError = IOException()
        other.startLogin(); advanceUntilIdle(); assertEquals(listOf("503"), lost)
        api.readError = null; api.login = attempt.copy(state = "failed"); other.retryLogin(); advanceUntilIdle()
        assertEquals("failed", other.state.attempt?.state); assertEquals(listOf("503"), lost); other.close()
    }
    @Test fun anAttemptThatFailsOrExpiresIsOneFailureHoweverOftenItIsRead() = runTest {
        val api = fixture(); api.login = awaiting; var now = 0L; val failures = mutableListOf<String>()
        val store = reporting(api, failures) { now }
        store.startLogin(); advanceUntilIdle(); assertEquals(emptyList<String>(), failures)
        now = attempt.expiresAt
        repeat(2) { store.refreshLogin(); advanceUntilIdle() }
        assertEquals("failed", store.state.attempt?.state); assertEquals(listOf("attempt"), failures); store.close()
    }
    @Test fun backgroundReadsAndCancellingAreNotFailures() = runTest {
        val api = fixture(); api.login = awaiting; val failures = mutableListOf<String>(); val store = reporting(api, failures)
        store.startLogin(); advanceUntilIdle(); val reads = api.logins
        store.setForeground(true); runCurrent() // Reads once, then again every few seconds.
        api.readError = IOException(); advanceUntilIdle()
        assertTrue(api.logins > reads + 1); assertNotNull(store.state.error); assertEquals(emptyList<String>(), failures)
        store.setForeground(false); api.readError = null; store.refreshLogin(); advanceUntilIdle()
        store.cancelLogin(); advanceUntilIdle()
        assertEquals("cancelled", store.state.attempt?.state); assertEquals(emptyList<String>(), failures); store.close()
    }
    @Test fun aSignInThatConnectedIsNotAFailureWhenTheCatalogCannotBeRead() = runTest {
        val api = fixture(); api.login = attempt.copy(state = "connected"); api.readError = IOException(); val failures = mutableListOf<String>()
        val store = reporting(api, failures); store.startLogin(); advanceUntilIdle()
        assertEquals("connected", store.state.attempt?.state); assertNotNull(store.state.error); assertEquals(emptyList<String>(), failures); store.close()
    }
}
