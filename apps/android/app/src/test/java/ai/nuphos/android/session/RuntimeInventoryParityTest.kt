package ai.nuphos.android.session
import ai.nuphos.android.R
import ai.nuphos.android.data.*
import ai.nuphos.android.model.Words
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class RuntimeInventoryParityTest {
    private val cloud = AgentRuntime("cloud", "codex", "Cloud", "active", "external")
    private val local = cloud.copy(id="local", kind="local", local=RuntimeHost("host", "Computer", true))
    private val host = RuntimeDevice("host", "Box", true, RuntimeDevice.Box("running"), "unavailable", null, null, null, "manage")
    @Test fun destinationsRespectExplicitBoxAccessAndWorkspaceRole() {
        assertEquals(InventoryDestination.ProviderSignIn, inventoryDestination(cloud,true,emptyList()))
        assertEquals(InventoryDestination.AdministratorInstructions, inventoryDestination(cloud,false,emptyList()))
        // Whoever a running computer is listed for signs its runtime in (#7535).
        for (h in listOf(host,host.copy(box=null),host.copy(box=null,access="owner"),host.copy(access="use"),host.copy(access=null),host.copy(box=null,access="use")))
            assertEquals(InventoryDestination.ProviderSignIn, inventoryDestination(local,false,listOf(h)))
        assertEquals(InventoryDestination.HostInstructions, inventoryDestination(local,true,emptyList()))
        for (h in listOf(host.copy(online=false),host.copy(box=null,online=false),host.copy(box=RuntimeDevice.Box("paused"))))
            assertEquals(InventoryDestination.HostInstructions,inventoryDestination(local,true,listOf(h)))
        assertEquals(InventoryDestination.Unavailable,inventoryDestination(cloud.copy(deleting=true),true,emptyList()))
    }
    @Test fun signInHelpDoesNotLimitSignInToTheComputer() {
        // The Runtimes page signs a runtime in from the phone too (#5878), so no help text sends people to the computer.
        for (text in listOf(Words(R.string.agent_teammate_sign_in_body, "Studio Mac"), Words(R.string.agent_host_sign_in_body, "Studio Mac"),
                Words(R.string.agent_admin_sign_in_body))) {
            assertTrue(text, text.contains("Runtimes page"))
            assertFalse(text, text.contains("open Nuphos") || text.contains("on their computer"))
        }
    }
    private class Fake(var rows: List<AgentRuntime>) : RuntimeTransport {
        var starts=0; var codes=0
        var held: CompletableDeferred<Unit>?=null
        var attempt=RuntimeLogin("00000000-0000-4000-8000-000000000001","awaiting_authorization",100000,
            step=RuntimeLoginStep("choose",options=listOf(RuntimeLoginOption("a","Option A"))))
        override suspend fun catalog()=rows
        override suspend fun start(runtimeId:String):RuntimeLogin { starts++; held?.await(); return attempt }
        override suspend fun login(runtimeId:String)=attempt
        override suspend fun code(runtimeId:String,attemptId:String,code:String):RuntimeLogin { codes++; return attempt.copy(codeSubmitted=true) }
        override suspend fun cancel(runtimeId:String,attemptId:String) {}
    }
    @Test fun boxLoginPreservesSelectionAndLateRevocationHidesAttempt()=runTest {
        val api=Fake(listOf(cloud,local)); val selection=RuntimeSelections().bind("a","t")
        selection.saveCatalog(api.rows);selection.select(cloud.id)
        var allowed=true
        val store=RuntimeSetupStore(api,this,{true},{false},selection,{},now={0},loginAllowed={allowed && it.id==local.id})
        store.open();runCurrent();assertTrue(store.focusSignIn(local.id))
        api.held=CompletableDeferred();store.startLogin();runCurrent();allowed=false
        api.held!!.complete(Unit);runCurrent()
        assertNull(store.state.attempt);assertFalse(store.canSignIn);assertEquals(cloud.id,selection.selectedId)
        store.submitCode("a");runCurrent();assertEquals(0,api.codes);store.close()
    }
    @Test fun deniedRefreshRemovesCachedCatalogWithoutSigningOut()=runTest {
        var denied=false;var expired=0;var usageReads=0
        val store=RuntimesStore(this,{true},{if(denied)throw RuntimeHttpFailure(403,null) else listOf(cloud)},
            {usageReads++;emptyMap()},{emptyList()},{expired++})
        store.refresh();runCurrent();assertEquals(1,store.runtimes.size)
        denied=true;store.refresh();runCurrent()
        assertTrue(store.runtimes.isEmpty());assertFalse(store.loaded);assertFalse(store.loading)
        assertEquals(0,expired);assertEquals(1,usageReads);store.close()
    }
    @Test fun answersAreBoundToTheCurrentStep() {
        val attempt=Fake(emptyList()).attempt
        assertTrue(validRuntimeAnswer(attempt,"a"));assertFalse(validRuntimeAnswer(attempt,"b"))
        assertTrue(validRuntimeAnswer(attempt.copy(step=RuntimeLoginStep("input",secret=true)),"synthetic value"))
        assertFalse(validRuntimeAnswer(attempt.copy(step=RuntimeLoginStep("input")),"line1\nline2"))
        assertFalse(validRuntimeAnswer(attempt.copy(step=RuntimeLoginStep("browser")),"reply"))
        assertTrue(validRuntimeAnswer(attempt.copy(step=RuntimeLoginStep("browser",paste="address")),"http://localhost/callback?code=fixture"))
        assertFalse(validRuntimeAnswer(attempt.copy(step=null,authorizationUrl="https://example.invalid"),"unbound"))
        val legacy=attempt.copy(step=null,authorizationUrl="https://example.invalid")
        assertTrue(validRuntimeAnswer(legacy,"code_1#state"));assertTrue(validRuntimeAnswer(legacy,"4/0Ab-c_d"))
        assertTrue(validRuntimeAnswer(legacy,"http://127.0.0.1:41234/?state=s&code=4/abc"))
        assertFalse(validRuntimeAnswer(legacy,"4/"));assertFalse(validRuntimeAnswer(legacy,"4/0Ab c"))
        assertFalse(validRuntimeAnswer(legacy,"https://example.com/?code=x"))
    }
}
