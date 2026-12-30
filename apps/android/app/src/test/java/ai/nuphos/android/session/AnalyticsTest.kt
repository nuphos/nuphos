package ai.nuphos.android.session

import ai.nuphos.android.data.BackendOrigin
import com.posthog.PersonProfiles
import com.posthog.PostHogEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class AnalyticsTest {
    private class Recorder : Analytics.Client {
        val sent = mutableListOf<Triple<String, String, Map<String, String>>>()
        var discards = 0
        override fun capture(event: String, distinctId: String, properties: Map<String, String>) { sent += Triple(event, distinctId, properties) }
        override fun discard() { discards++ }
    }

    @Test fun anEventNamesTheAccountSignedInNowAndTheClient() {
        val client = Recorder()
        var user: String? = "user-1"
        val analytics = Analytics({ true }, { user }, client)
        analytics.track("onboarding_completed")
        user = "user-2"
        analytics.track("onboarding_step_viewed", mapOf("step" to "bots"))
        val platform = mapOf("platform" to "android", "client" to "nuphos-android")
        assertEquals(listOf(
            Triple("onboarding_completed", "user-1", platform),
            Triple("onboarding_step_viewed", "user-2", platform + ("step" to "bots")),
        ), client.sent)
    }

    @Test fun nothingReachesTheClientWhileOffOrSignedOut() {
        val client = Recorder()
        var on = false
        var user: String? = "user-1"
        val analytics = Analytics({ on }, { user }, client)
        val events = OnboardingEvents(track = analytics::track)
        OnboardingEvents.Step.entries.forEach {
            events.viewed(it); events.completed(it); events.skipped(it); events.failed(it, OnboardingEvents.Reason.Other)
        }
        events.finished()
        assertTrue("sent while off: ${client.sent}", client.sent.isEmpty())
        on = true
        user = null
        events.finished()
        user = ""
        events.finished()
        assertTrue("sent while signed out: ${client.sent}", client.sent.isEmpty())
        user = "user-1"
        events.finished()
        assertEquals(1, client.sent.size)
    }

    @Test fun turningOffDropsWhatIsWaiting() {
        val client = Recorder()
        Analytics({ false }, { "user-1" }, client).turnedOff()
        assertEquals(1, client.discards)
    }

    @Test fun onlyAReleaseBuildOnNuphosCloudWithTheSwitchOnSends() {
        assertTrue(Analytics.allowed(true, "release", BackendOrigin.DEFAULT))
        assertFalse(Analytics.allowed(false, "release", BackendOrigin.DEFAULT))
        assertFalse(Analytics.allowed(true, "release", "https://nuphos.example.com"))
        listOf("debug", "benchmarkRelease", "nonMinifiedRelease").forEach {
            assertFalse(it, Analytics.allowed(true, it, BackendOrigin.DEFAULT))
        }
    }

    @Test fun everyAutomaticSourceIsOff() {
        val config = PostHogClient.onboardingOnly()
        val sources = mapOf(
            "lifecycle" to config.captureApplicationLifecycleEvents,
            "screens" to config.captureScreenViews,
            "deep links" to config.captureDeepLinks,
            "push subscriptions" to config.capturePushNotificationSubscriptions,
            "push opened" to config.capturePushNotificationOpened,
            "taps" to config.captureElementInteractions,
            "rage clicks" to config.captureRageClicks,
            "dead clicks" to config.captureDeadClicks,
            "replay" to config.sessionReplay,
            "surveys" to config.surveys,
            "flag preloading" to config.preloadFeatureFlags,
            "flag events" to config.sendFeatureFlagEvent,
            "default person properties" to config.setDefaultPersonProperties,
            "exceptions" to config.errorTrackingConfig.autoCapture,
            "native crashes" to config.errorTrackingConfig.captureNativeCrashes,
        )
        assertEquals(emptySet<String>(), sources.filterValues { it }.keys)
        assertTrue("GeoIP is on", config.disableGeoIp)
        assertEquals(PersonProfiles.ALWAYS, config.personProfiles)
        assertEquals("https://us.i.posthog.com", config.host)
    }

    /** What the SDK would add on its own is dropped before it is queued, whatever its settings. */
    @Test fun onlyOnboardingEventsPassTheFilter() {
        val filters = PostHogClient.onboardingOnly().beforeSendList
        assertEquals(1, filters.size)
        val filter = filters.single()
        val kept = PostHogEvent("onboarding_step_viewed", "user-1")
        assertSame(kept, filter.run(kept))
        listOf("\$screen", "\$identify", "\$autocapture", "\$exception", "Application Opened", "Deep Link Opened").forEach {
            assertNull(it, filter.run(PostHogEvent(it, "user-1")))
        }
    }
}
