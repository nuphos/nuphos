package ai.nuphos.android

import ai.nuphos.android.R
import ai.nuphos.android.model.CredentialCatalog
import ai.nuphos.android.model.OnboardingConnectors
import org.junit.Assert.assertEquals
import org.junit.Test

/** The tour's tools and the first chat's buttons, from one table, as iOS `OnboardingConnectorsTests`. */
class OnboardingConnectorsTest {
    @Test fun theTourListsOnlyToolsThePhoneCanConnectInGroups() {
        val groups = OnboardingConnectors.tourGroups()
        assertEquals(listOf(R.string.onboarding_tools_projects, R.string.onboarding_tools_docs, R.string.onboarding_tools_code,
            R.string.onboarding_tools_monitoring), groups.map { it.first })
        assertEquals(listOf("linear", "jira", "asana", "trello", "plaud", "github", "sentry"), groups.flatMap { it.second }.map { it.key })
    }

    @Test fun onlyPicksThePhoneCanConnectGetAButtonInTableOrder() {
        val picks = listOf("sentry", "gmail", "slack", "github", "linear")
        assertEquals(listOf("linear", "github", "sentry"), OnboardingConnectors.connectable(picks).map { it.key })
        // A connector the server cannot select drops out.
        val withoutLinear = CredentialCatalog.CONNECT_KEYS - "linear"
        assertEquals(listOf("github", "sentry"), OnboardingConnectors.connectable(picks, withoutLinear).map { it.key })
    }

    @Test fun namesReadAsASentence() {
        assertEquals("Linear", OnboardingConnectors.list(listOf("Linear"), traditionalChinese = false))
        assertEquals("Linear and Jira", OnboardingConnectors.list(listOf("Linear", "Jira"), traditionalChinese = false))
        assertEquals("Linear, Jira, and Sentry", OnboardingConnectors.list(listOf("Linear", "Jira", "Sentry"), traditionalChinese = false))
        assertEquals("Linear、Jira 和 Sentry", OnboardingConnectors.list(listOf("Linear", "Jira", "Sentry"), traditionalChinese = true))
    }
}
