package ai.nuphos.android
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.ext.junit.runners.AndroidJUnit4
import ai.nuphos.android.data.*
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.agent.*
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
@RunWith(AndroidJUnit4::class)
class RuntimeInventoryDestinationDeviceTest {
    @get:Rule val compose=createComposeRule()
    private val cloud=AgentRuntime("cloud","codex","Synthetic current","active","external")
    private val box=AgentRuntime("box","opencode","Synthetic Box runtime","active","local",local=RuntimeHost("host","Synthetic Box",true))
    private var creates=0;private var starts=0;private var answers=0;private var cancels=0;private var closes=0
        private var lastStart="";private var lastAnswerRuntime="";private var lastAnswer="";private var lastAttempt=""
    private var slowReads=false
    private var step=RuntimeLoginStep("choose",message="Choose a method",options=listOf(RuntimeLoginOption("fixture","Synthetic method")))
    private lateinit var store:RuntimeSetupStore
    private lateinit var selection:RuntimeSelections.Selection
    private val api=object:RuntimeTransport {
        override suspend fun catalog()=listOf(cloud,box)
        override suspend fun start(runtimeId:String):RuntimeLogin {starts++;lastStart=runtimeId;return login()}
        override suspend fun login(runtimeId:String):RuntimeLogin {if(slowReads)kotlinx.coroutines.delay(1000);return login()}
        private fun login()=RuntimeLogin("00000000-0000-4000-8000-000000000001","awaiting_authorization",4102444800000L,step=step)
        override suspend fun code(runtimeId:String,attemptId:String,code:String):RuntimeLogin {answers++;lastAnswerRuntime=runtimeId;lastAttempt=attemptId;lastAnswer=code;return login().copy(codeSubmitted=true)}
        override suspend fun cancel(runtimeId:String,attemptId:String){cancels++}
    }
    private fun render(boxSignIn:Boolean=false,pickerMode:Boolean=false) {
        compose.setContent {
            val scope=rememberCoroutineScope()
            selection=remember {RuntimeSelections().bind("fixture-account","fixture-team").apply {saveCatalog(listOf(cloud,box));select(cloud.id)}}
            store=remember {RuntimeSetupStore(api,scope,{true},{!boxSignIn},selection,{},now={0},loginAllowed={if(boxSignIn)it.id==box.id else it.kind=="external"},useSelectedRuntime=pickerMode)}
            RuntimeFixtureTheme {
                RuntimeSetupSheet(store,{closes++},initialManaging=!pickerMode,initialSignInRuntimeId=if(boxSignIn)box.id else null,inventoryMode=!pickerMode)
            }
        }
        compose.waitUntil(5000) {store.state.catalogLoaded}
        compose.runOnIdle { blockRuntimeFixtureAutofillWindows() }
    }
    @Test fun boxManagerGetsSignInWithoutCreationAndCanCancelOnce() {
        render(true)
        compose.waitUntil(5000) {store.signInRuntime?.id==box.id}
        compose.onNodeWithText("Create runtime").assertDoesNotExist()
        compose.onNodeWithTag("runtime-sign-in-start").performScrollTo().performClick()
        compose.onNodeWithText("Synthetic method").assertExists()
        compose.onNodeWithText("Cancel").performScrollTo().performClick()
        compose.waitUntil(5000) {cancels==1}
        assertEquals(box.id,lastStart);assertEquals(0,creates);assertEquals(cloud.id,selection.selectedId)
    }
    @Test fun longSignInChoicesKeepTheirScrollWhileTheAttemptPolls() {
        // Real status reads take a moment; the steps must stay put while one is in flight (#6289).
        slowReads=true
        step=RuntimeLoginStep("choose",message="Choose a method",options=(1..14).map{RuntimeLoginOption("m$it","Synthetic method $it")})
        render(true);compose.waitUntil(5000){store.signInRuntime?.id==box.id}
        compose.onNodeWithTag("runtime-sign-in-start").performScrollTo().performClick()
        compose.waitUntil(5000){compose.onAllNodesWithText("Synthetic method 14").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText("Cancel").assertIsNotDisplayed()
        repeat(4){ compose.onNode(hasScrollAction() and hasAnyDescendant(hasText("Synthetic method 1"))).performTouchInput{ swipeUp(startY=bottom*0.9f,endY=top+bottom*0.1f,durationMillis=600) }; compose.waitForIdle() }
        compose.onNodeWithText("Cancel").assertIsDisplayed()
        // Polls run every 3 s; watch through two of them, including the time each read is in flight.
        // The list must neither vanish nor jump back to the top.
        repeat(16){ Thread.sleep(500); compose.onNodeWithText("Synthetic method 14").assertIsDisplayed(); compose.onNodeWithText("Synthetic method 1").assertIsNotDisplayed() }
    }
    @Test fun secretInputIsStepBoundAndClearedAfterSubmit() {
        step=RuntimeLoginStep("input",message="Synthetic secret",secret=true)
        render(true);compose.waitUntil(5000){store.signInRuntime?.id==box.id}
        compose.onNodeWithTag("runtime-sign-in-start").performScrollTo().performClick()
        compose.runOnIdle { blockRuntimeFixtureAutofillWindows() }
        // Exercise the field's real accessibility edit action without offering a fake secret to the device password manager.
        compose.onNodeWithText("Synthetic secret").assertExists()
        // The prompt is the heading above the field, so find the field by its edit action.
        compose.onNode(hasSetTextAction()).performScrollTo().performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.SetText) {
            assertTrue(it(androidx.compose.ui.text.AnnotatedString("synthetic-value")))
        }
        compose.onNodeWithText("Continue").performScrollTo().performClick()
        compose.waitUntil(5000){answers==1}
        compose.onNodeWithText("synthetic-value").assertDoesNotExist()
        assertEquals(box.id,lastStart);assertEquals(box.id,lastAnswerRuntime);assertEquals("synthetic-value",lastAnswer);assertEquals("00000000-0000-4000-8000-000000000001",lastAttempt)
        assertEquals(cloud.id,selection.selectedId)
    }
    @Test fun sharedPickerManagementAndBackPreserveSelectionWithoutWrites() {
        render(pickerMode=true)
        compose.onNodeWithText("Manage computers and runtimes").performScrollTo().performClick()
        compose.onNodeWithText("Create runtime").assertDoesNotExist()
        assertEquals(cloud.id,selection.selectedId)
        compose.onNodeWithText("Back to runtimes").performScrollTo().performClick()
        compose.onNodeWithText("Choose runtime").assertIsDisplayed()
        compose.onNodeWithText("Create runtime").assertDoesNotExist()
        assertEquals(cloud.id,selection.selectedId);assertEquals(0,creates);assertEquals(0,starts)
        compose.onNodeWithContentDescription("Close runtime picker").performClick()
        // The sheet slides closed before it reports the close.
        compose.waitUntil(5_000) { closes == 1 }
        assertEquals(1,closes)
    }
    @Test fun localInstructionsAreReadableAtLargeFontAndOnlyClose() {
        compose.setContent {
            val density=LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density,2f)) {
                RuntimeFixtureTheme {Surface {
                    RuntimeInventoryInstructions(box,InventoryDestination.HostInstructions,{closes++})
                }}
            }
        }
        compose.onNodeWithText("Sign in on Synthetic Box").assertExists()
        compose.onNodeWithText("Done").performScrollTo().performClick()
        assertEquals(1,closes);assertEquals(0,creates);assertEquals(0,starts)
    }
}

/** Fixtures never offer to save synthetic provider answers into a real password manager. */
@Composable
internal fun RuntimeFixtureTheme(dark:Boolean=InstrumentationRegistry.getArguments().getString("fixtureDark")=="true",content:@Composable ()->Unit) {
    val context=androidx.compose.ui.platform.LocalContext.current
    val view=androidx.compose.ui.platform.LocalView.current
    DisposableEffect(view) {
        val root=view.rootView;val previous=root.importantForAutofill
        val manager=context.getSystemService(android.view.autofill.AutofillManager::class.java)
        manager?.cancel();root.importantForAutofill=android.view.View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        onDispose {manager?.cancel();root.importantForAutofill=previous}
    }
    CompositionLocalProvider(androidx.compose.ui.platform.LocalAutofillManager provides null) {
        NuphosTheme(darkTheme=dark,content=content)
    }
}

/** Modal sheets own another Android window; excluding only the Activity root is insufficient. */
internal fun blockRuntimeFixtureAutofillWindows() {
    fun exclude(view:android.view.View) {
        view.importantForAutofill=android.view.View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        if(view is android.view.ViewGroup) for(i in 0 until view.childCount) exclude(view.getChildAt(i))
    }
    android.view.inspector.WindowInspector.getGlobalWindowViews().forEach { root ->
        exclude(root)
        root.context.getSystemService(android.view.autofill.AutofillManager::class.java)?.cancel()
    }
}
