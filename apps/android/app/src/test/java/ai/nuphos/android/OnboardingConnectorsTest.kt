package ai.nuphos.android

import ai.nuphos.android.R
import ai.nuphos.android.model.CredentialCatalog
import ai.nuphos.android.model.OnboardingConnectors
import ai.nuphos.android.model.Words
import ai.nuphos.android.ui.chats.OnboardingConnectorItem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The tour's tools and the first chat's buttons, from one table, as iOS `OnboardingConnectorsTests`. */
class OnboardingConnectorsTest {
    @Test fun theTourListsOnlyToolsThePhoneCanConnectInGroups() {
        val groups = OnboardingConnectors.tourGroups()
        assertEquals(listOf(R.string.onboarding_tools_personal, R.string.onboarding_tools_projects, R.string.onboarding_tools_docs,
            R.string.onboarding_tools_code, R.string.onboarding_tools_monitoring), groups.map { it.first })
        // Gmail, Google Drive, Calendar, Sheets, Docs and Slides sign in to the member's own Google account (#5851), as iOS.
        assertEquals(listOf("gmail", "google-drive", "google-calendar", "google-sheets", "google-docs", "google-slides", "linear", "jira", "asana", "trello", "plaud", "github", "sentry"),
            groups.flatMap { it.second }.map { it.key })
    }

    @Test fun onlyPicksThePhoneCanConnectGetAButtonInTableOrder() {
        val picks = listOf("sentry", "gmail", "slack", "github", "linear")
        assertEquals(listOf("gmail", "linear", "github", "sentry"), OnboardingConnectors.connectable(picks).map { it.key })
        // A connector the server cannot select drops out; the member's own account needs no team connect key.
        val withoutLinear = CredentialCatalog.CONNECT_KEYS - "linear"
        assertEquals(listOf("gmail", "github", "sentry"), OnboardingConnectors.connectable(picks, withoutLinear).map { it.key })
    }

    @Test fun googlePicksSayTheySignInWithTheMembersOwnAccount() {
        val gmail = OnboardingConnectors.connectable(listOf("gmail"))
        assertTrue(OnboardingConnectors.greeting(false, gmail).endsWith(
            "You picked Gmail. Tap Connect Gmail below, sign in with your own Google account, and I can use your trial credit to sum up your recent mail."))
        assertTrue(OnboardingConnectors.greeting(true, gmail).endsWith("你剛才選了 Gmail。點下方的「連接 Gmail」，用你自己的 Google 帳號登入，我就能用試用額度幫你整理最近的信。"))
        val mixed = OnboardingConnectors.connectable(listOf("linear", "google-calendar"))
        assertTrue(OnboardingConnectors.greeting(false, mixed).endsWith(" Google tools sign in with your own Google account."))
        assertTrue(OnboardingConnectors.greeting(true, mixed).endsWith("Google 的工具會用你自己的 Google 帳號登入。"))
        assertTrue(OnboardingConnectors.instructions(mixed).contains(
            "Google Calendar use their own Google account (a Personal Credential, not a team connector)."))
        // No Google pick, no Google note.
        val linear = OnboardingConnectors.connectable(listOf("linear"))
        assertFalse(OnboardingConnectors.greeting(false, linear).contains("Google"))
        assertFalse(OnboardingConnectors.instructions(linear).contains("Google"))
    }

    @Test fun googleButtonsSelectAPersonalCredentialAndTeamOnesTheirConnectKey() {
        val gmail = OnboardingConnectorItem.of("gmail")!!
        assertNull(gmail.connector)
        assertEquals("Gmail", gmail.title)
        assertEquals("personalCredentialIds", gmail.selectionKey)
        val linear = OnboardingConnectorItem.of("linear")!!
        assertEquals("linear", linear.connector?.key)
        assertEquals(CredentialCatalog.CONNECT_KEYS["linear"], linear.selectionKey)
        assertNull(OnboardingConnectorItem.of("not-a-tool"))
    }

    @Test fun namesReadAsASentence() {
        assertEquals("Linear", OnboardingConnectors.list(listOf("Linear"), traditionalChinese = false))
        assertEquals("Linear and Jira", OnboardingConnectors.list(listOf("Linear", "Jira"), traditionalChinese = false))
        assertEquals("Linear, Jira, and Sentry", OnboardingConnectors.list(listOf("Linear", "Jira", "Sentry"), traditionalChinese = false))
        assertEquals("Linear、Jira 和 Sentry", OnboardingConnectors.list(listOf("Linear", "Jira", "Sentry"), traditionalChinese = true))
    }

    @Test fun everyToolHasItsOwnTryPromptInEveryLanguage() {
        val values = File(System.getProperty("nuphos.strings")!!)
        val locales = values.parentFile!!.listFiles { dir -> dir.name.startsWith("values") && File(dir, "strings_onboarding.xml").exists() }!!
        assertEquals(9, locales.size)
        val names = R.string::class.java.fields.associate { it.getInt(null) to it.name }
        for (tool in OnboardingConnectors.tools) {
            assertTrue(tool.key, Words(tool.tryPrompt).startsWith("${tool.title} is connected. Please "))
            val name = names.getValue(tool.tryPrompt)
            for (dir in locales) assertTrue("$name in ${dir.name}", "name=\"$name\"" in File(dir, "strings_onboarding.xml").readText())
        }
        assertEquals(OnboardingConnectors.tools.size, OnboardingConnectors.tools.map { it.tryPrompt }.toSet().size)
    }
}
