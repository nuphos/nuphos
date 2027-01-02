package ai.nuphos.android

import android.content.Context
import androidx.activity.compose.setContent
import androidx.compose.material3.Text
import androidx.compose.runtime.key
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performFirstLinkClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.session.MobileOnboardingSwitch
import ai.nuphos.android.ui.onboarding.CloudOnboardingTour
import ai.nuphos.android.ui.onboarding.MobileOnboardingEntry
import ai.nuphos.android.ui.onboarding.NotificationsPage
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The cloud tour's pages (#5679), written for the smallest supported phone: a 320 x 640 dp
 * screen at density 1 (API 34). Each page's button must come up whole on screen and work, and system
 * back must walk back through the pages.
 */
@RunWith(AndroidJUnit4::class)
class CloudOnboardingTourDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val app = InstrumentationRegistry.getInstrumentation().targetContext
    private var finished = 0

    init {
        InstrumentationRegistry.getInstrumentation().uiAutomation
            .grantRuntimePermission(app.packageName, android.Manifest.permission.POST_NOTIFICATIONS)
    }

    @After fun tearDown() {
        MobileOnboardingSwitch.enabledForTests = false
    }

    private fun showTour(startPage: Int = 0, push: Boolean = true) {
        compose.runOnIdle {
            compose.activity.setContent {
                NuphosTheme { CloudOnboardingTour(more = {}, onFinish = { finished++ }, startPage = startPage, push = push) }
            }
        }
    }

    private fun waitForTag(tag: String, timeout: Long = 15_000) {
        compose.waitUntil(timeout) { compose.onAllNodesWithTagCount(tag) > 0 }
    }

    private fun androidx.compose.ui.test.junit4.ComposeTestRule.onAllNodesWithTagCount(tag: String): Int =
        onAllNodes(androidx.compose.ui.test.hasTestTag(tag)).fetchSemanticsNodes().size

    /** Wholly on screen, not only partly: a clipped button on a small phone fails here. */
    private fun SemanticsNodeInteraction.assertWhollyOnScreen(): SemanticsNodeInteraction {
        assertIsDisplayed()
        val bounds = fetchSemanticsNode().boundsInRoot
        val root = compose.onRoot().fetchSemanticsNode().boundsInRoot
        assertTrue("$bounds lies outside $root", bounds.left >= root.left && bounds.top >= root.top &&
            bounds.right <= root.right && bounds.bottom <= root.bottom)
        return this
    }

    private fun pressBack() {
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
    }

    @Test fun continueComesUpAfterThePlayAndBackReturns() {
        showTour()
        compose.onNodeWithTag("onboarding.page.0").assertIsDisplayed()
        compose.onNodeWithText(app.getString(R.string.onboarding_app_title)).assertIsDisplayed()
        waitForTag("onboarding.continue")
        compose.onNodeWithTag("onboarding.continue").assertWhollyOnScreen().performClick()
        waitForTag("onboarding.page.1")
        compose.onNodeWithText(app.getString(R.string.onboarding_computer_title)).assertIsDisplayed()
        pressBack()
        waitForTag("onboarding.page.0")
        compose.waitUntil(5_000) { compose.onAllNodesWithTagCount("onboarding.page.1") == 0 }
        // Coming back plays the page again, and its button comes up again.
        waitForTag("onboarding.continue")
        compose.onNodeWithTag("onboarding.continue").assertWhollyOnScreen()
    }

    @Test fun tappingATabEndsThePlay() {
        showTour()
        compose.onNodeWithText(app.getString(R.string.onboarding_app_tab_inbox)).performClick()
        waitForTag("onboarding.continue", timeout = 2_000)
        compose.onNodeWithText(app.getString(R.string.onboarding_app_inbox_replies)).assertIsDisplayed()
        compose.onNodeWithTag("onboarding.continue").assertWhollyOnScreen()
    }

    @Test fun theComputerPageGoesToTheTools() {
        showTour(startPage = 1)
        waitForTag("onboarding.next", timeout = 30_000)
        compose.onNodeWithTag("onboarding.next").assertWhollyOnScreen().performClick()
        waitForTag("onboarding.page.2")
        compose.onNodeWithText(app.getString(R.string.onboarding_tools_title)).assertIsDisplayed()
        compose.runOnIdle { assertEquals(0, finished) }
    }

    @Test fun toolPicksTurnSkipIntoContinueAndOutliveThePage() {
        showTour(startPage = 2)
        waitForTag("onboarding.next")
        compose.onNodeWithTag("onboarding.next").assertWhollyOnScreen().assert(hasText(app.getString(R.string.onboarding_skip)))
        // Only tools the phone can connect are offered (OnboardingConnectors.isConnectable): the
        // member's own Google tools are (#5851), Slack is not.
        compose.onNodeWithTag("onboarding.tool.gmail").performScrollTo().assertIsOff().performClick().assertIsOn()
        compose.onNodeWithTag("onboarding.tool.gmail").performClick().assertIsOff()
        assertEquals(1, compose.onAllNodesWithTagCount("onboarding.tool.google-calendar"))
        assertEquals(0, compose.onAllNodesWithTagCount("onboarding.tool.slack"))
        compose.onNodeWithTag("onboarding.tool.linear").performScrollTo().assertIsOff().performClick().assertIsOn()
        compose.onNodeWithTag("onboarding.tool.jira").performScrollTo().performClick().assertIsOn()
        compose.onNodeWithTag("onboarding.tool.jira").performClick().assertIsOff()
        compose.onNodeWithTag("onboarding.next").assertWhollyOnScreen().assert(hasText(app.getString(R.string.onboarding_continue)))
            .performClick()
        waitForTag("onboarding.page.3")
        compose.onNodeWithText(app.getString(R.string.onboarding_notifications_title)).assertIsDisplayed()
        // Back on the tools page, played again, with the picks kept.
        pressBack()
        waitForTag("onboarding.page.2")
        compose.waitUntil(5_000) { compose.onAllNodesWithTagCount("onboarding.page.3") == 0 }
        compose.onNodeWithTag("onboarding.tool.linear").assertIsOn()
        compose.onNodeWithTag("onboarding.tool.jira").assertIsOff()
        waitForTag("onboarding.next")
        compose.onNodeWithTag("onboarding.next").assertWhollyOnScreen().assert(hasText(app.getString(R.string.onboarding_continue)))
    }

    @Test fun theLastToolIsReachableOnASmallPhone() {
        showTour(startPage = 2)
        waitForTag("onboarding.next")
        compose.onNodeWithTag("onboarding.tool.sentry").performScrollTo().assertIsDisplayed().performClick().assertIsOn()
        compose.onNodeWithTag("onboarding.next").assertWhollyOnScreen()
    }

    @Test fun withoutPushTheToolsPageGoesToTheClaim() {
        showTour(startPage = 2, push = false)
        waitForTag("onboarding.next")
        compose.onNodeWithTag("onboarding.next").performClick()
        waitForTag("onboarding.page.4")
        assertEquals(0, compose.onAllNodesWithTagCount("onboarding.page.3"))
    }

    @Test fun theNotificationsPageGoesToTheClaim() {
        // Notifications are allowed (see init), so the page says so and offers Continue.
        showTour(startPage = 3)
        waitForTag("onboarding.next", timeout = 15_000)
        compose.onNodeWithText(app.getString(R.string.onboarding_notifications_on)).assertIsDisplayed()
        compose.onNodeWithTag("onboarding.next").assertWhollyOnScreen().assert(hasText(app.getString(R.string.onboarding_continue)))
            .performClick()
        waitForTag("onboarding.page.4")
        compose.onNodeWithText(app.getString(R.string.onboarding_claim_title_offer)).assertIsDisplayed()
        compose.runOnIdle { assertEquals(0, finished) }
    }

    @Test fun laterMovesOnAndLeavesTheSystemPromptForHome() {
        // As iOS: Later only moves on. Home still shows the system prompt, and the page still offers
        // Turn On, not the refused state. Notifications are not allowed here (the suite allows them).
        compose.runOnIdle { compose.activity.getPreferences(Context.MODE_PRIVATE).edit().remove("notification_permission_asked").commit() }
        var nexts = 0
        fun showPage(round: Int) = compose.runOnIdle {
            compose.activity.setContent {
                NuphosTheme { key(round) { NotificationsPage(animate = false, next = { nexts++ }, allowed = { false }) } }
            }
        }
        val turnOn = app.getString(R.string.onboarding_notifications_turn_on)
        showPage(1)
        waitForTag("onboarding.later")
        compose.onNodeWithTag("onboarding.next").assertWhollyOnScreen().assert(hasText(turnOn))
        compose.onNodeWithTag("onboarding.later").assertWhollyOnScreen().performClick()
        compose.runOnIdle {
            assertEquals(1, nexts)
            assertFalse("Later must not use up the system prompt", compose.activity.notificationPermissionAsked)
        }
        // Shown again, as after Back: still never asked.
        showPage(2)
        waitForTag("onboarding.later")
        compose.onNodeWithTag("onboarding.next").assert(hasText(turnOn))
        compose.onAllNodesWithText(app.getString(R.string.onboarding_notifications_off)).assertCountEquals(0)
    }

    private fun waitForButton(text: String, timeout: Long = 30_000) {
        compose.waitUntil(timeout) {
            compose.onAllNodes(androidx.compose.ui.test.hasTestTag("onboarding.next") and hasText(text) and
                androidx.compose.ui.test.isEnabled()).fetchSemanticsNodes().isNotEmpty()
        }
    }

    /** The keyboard's top, in root pixels: what lies below it is covered. */
    private fun keyboardTop(): Float {
        var ime = 0
        compose.runOnUiThread {
            val view = compose.activity.window.decorView
            ime = androidx.core.view.ViewCompat.getRootWindowInsets(view)
                ?.getInsets(androidx.core.view.WindowInsetsCompat.Type.ime())?.bottom ?: 0
        }
        return compose.onRoot().fetchSemanticsNode().boundsInRoot.bottom - ime
    }

    @Test fun theInstaBoxPanelLinksToNoWebsite() {
        showTour(startPage = 4)
        waitForButton(app.getString(R.string.onboarding_claim_claim), timeout = 10_000)
        compose.onNodeWithText("Powered by InstaBox").performFirstLinkClick()
        waitForTag("onboarding.claim.instabox")
        compose.onAllNodesWithText("instabox.sh", substring = true).assertCountEquals(0)
        compose.waitForIdle()
        InstrumentationRegistry.getInstrumentation().uiAutomation
            .executeShellCommand("screencap -p /sdcard/Download/instabox-panel.png")
            .let { fd -> android.os.ParcelFileDescriptor.AutoCloseInputStream(fd).use { it.readBytes() } }
    }

    @Test fun theClaimOffersAFreeComputerOrYourOwn() {
        showTour(startPage = 4)
        waitForButton(app.getString(R.string.onboarding_claim_claim), timeout = 10_000)
        compose.onNodeWithText(app.getString(R.string.onboarding_claim_title_offer)).assertIsDisplayed()
        compose.onNodeWithTag("onboarding.next").assertWhollyOnScreen()
        // Skip goes on to Home with nothing claimed.
        compose.onNodeWithTag("onboarding.claim.skip").assertWhollyOnScreen().performClick()
        compose.runOnIdle { assertEquals(1, finished) }
    }

    @Test fun aClaimedComputerIsNamedAboveTheKeyboardAndBackStaysPut() {
        showTour(startPage = 4)
        waitForButton(app.getString(R.string.onboarding_claim_claim), timeout = 10_000)
        compose.onNodeWithTag("onboarding.next").performClick()
        // Claimed: there is no going back to the tour.
        compose.waitUntil(5_000) { compose.onAllNodesWithTagCount("onboarding.back") == 0 }
        pressBack()
        compose.onNodeWithTag("onboarding.page.4").assertIsDisplayed()
        // The computer comes up after its play, about fourteen seconds.
        waitForButton(app.getString(R.string.onboarding_continue), timeout = 30_000)
        compose.onNodeWithText(app.getString(R.string.onboarding_claim_title_ready)).assertIsDisplayed()
        compose.onNodeWithTag("onboarding.claim.faces").assertIsDisplayed()
        compose.onNodeWithTag("onboarding.next").assertWhollyOnScreen().performClick()
        waitForButton(app.getString(R.string.onboarding_claim_create), timeout = 5_000)
        compose.onNodeWithTag("onboarding.claim.name").performClick().performTextInput("Ada")
        // Create stays above the keyboard while it is open.
        compose.waitUntil(5_000) { keyboardTop() < compose.onRoot().fetchSemanticsNode().boundsInRoot.bottom }
        compose.waitForIdle()
        val create = compose.onNodeWithTag("onboarding.next").assertWhollyOnScreen().fetchSemanticsNode().boundsInRoot
        assertTrue("$create lies under the keyboard at ${keyboardTop()}", create.bottom <= keyboardTop())
        compose.onNodeWithTag("onboarding.next").performClick()
        waitForButton(app.getString(R.string.onboarding_claim_start_chatting), timeout = 5_000)
        compose.onNodeWithText(app.getString(R.string.onboarding_claim_title_created, "Ada")).assertIsDisplayed()
        pressBack()
        compose.onNodeWithTag("onboarding.page.4").assertIsDisplayed()
        compose.runOnIdle { assertEquals(0, finished) }
        compose.onNodeWithTag("onboarding.next").assertWhollyOnScreen().performClick()
        compose.runOnIdle { assertEquals(1, finished) }
    }

    @Test fun backWalksFromTheNotificationsToTheFirstPage() {
        showTour(startPage = 3)
        compose.onNodeWithTag("onboarding.page.3").assertIsDisplayed()
        pressBack()
        waitForTag("onboarding.page.2")
        compose.waitUntil(5_000) { compose.onAllNodesWithTagCount("onboarding.page.3") == 0 }
        compose.onNodeWithTag("onboarding.back").performClick()
        waitForTag("onboarding.page.1")
        compose.waitUntil(5_000) { compose.onAllNodesWithTagCount("onboarding.page.2") == 0 }
        pressBack()
        waitForTag("onboarding.page.0")
        compose.waitUntil(5_000) { compose.onAllNodesWithTagCount("onboarding.back") == 0 }
    }

    @Test fun theDockOpensAndClosesByHand() {
        showTour(startPage = 1)
        compose.onNodeWithContentDescription(app.getString(R.string.onboarding_computer_work_tools)).performClick()
        waitForTag("onboarding.dock", timeout = 3_000)
        // Taking over ends the play: the button comes up once the Dock has had its turn.
        // The Calendar chip, not the window title of the same name.
        compose.onNode(hasText(app.getString(R.string.onboarding_computer_calendar)) and
            SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab)).performClick()
        compose.onNodeWithContentDescription(app.getString(R.string.onboarding_computer_close)).performClick()
        compose.waitUntil(3_000) { compose.onAllNodesWithTagCount("onboarding.dock") == 0 }
        waitForTag("onboarding.next", timeout = 3_000)
        compose.onNodeWithText(app.getString(R.string.onboarding_computer_booked)).assertIsDisplayed()
        compose.onNodeWithTag("onboarding.next").assertWhollyOnScreen()
    }

    @Test fun backFromAPageOpenedDirectlyGoesToTheFirst() {
        showTour(startPage = 1)
        compose.onNodeWithTag("onboarding.back").performClick()
        waitForTag("onboarding.page.0")
        compose.waitUntil(5_000) { compose.onAllNodesWithTagCount("onboarding.back") == 0 }
    }

    @Test fun theEntryOffGoesStraightHome() {
        MobileOnboardingSwitch.enabledForTests = false
        compose.runOnIdle {
            compose.activity.setContent {
                NuphosTheme {
                    MobileOnboardingEntry(NuphosUser(id = "onboarding-off"), token = "token-onboarding-off",
                        currentToken = { "token-onboarding-off" }, onSignOut = {}) { _ -> Text("home") }
                }
            }
        }
        compose.onNodeWithText("home").assertIsDisplayed()
        assertEquals(0, compose.onAllNodesWithTagCount("onboarding.checking"))
    }
}
