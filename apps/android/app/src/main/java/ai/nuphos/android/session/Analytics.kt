package ai.nuphos.android.session

import ai.nuphos.android.data.BackendOrigin
import android.content.Context
import com.posthog.PersonProfiles
import com.posthog.PostHogBeforeSend
import com.posthog.PostHogInterface
import com.posthog.android.PostHogAndroid
import com.posthog.android.PostHogAndroidConfig
import java.io.File

/**
 * Onboarding events only ([OnboardingEvents]): no automatic lifecycle, screen, tap, link or push
 * capture, replay, surveys or crash reports. Each event names the signed-in [userId], the same
 * backend user ID iOS, Desktop and server events use, so the SDK never holds an identity.
 */
class Analytics(
    private val enabled: () -> Boolean,
    private val userId: () -> String?,
    private val client: Client,
) {
    interface Client {
        fun capture(event: String, distinctId: String, properties: Map<String, String>)
        /** Stops sending and drops what was captured but not sent yet. */
        fun discard()
    }

    /** Call sites pass only curated, non-content properties. */
    fun track(event: String, properties: Map<String, String> = emptyMap()) {
        val user = userId()
        if (!enabled() || user.isNullOrEmpty()) return
        client.capture(event, user, properties + PLATFORM)
    }

    /** "Send usage data" was turned off: nothing already captured is sent. On again, the next event starts anew. */
    fun turnedOff() = client.discard()

    companion object {
        private val PLATFORM = mapOf("platform" to "android", "client" to "nuphos-android")

        /** Shipping builds on Nuphos Cloud only: never a debug or benchmark build, nor a self-hosted server. */
        fun allowed(sendUsageData: Boolean, buildType: String, origin: String): Boolean =
            sendUsageData && buildType == "release" && BackendOrigin.isCloud(origin)
    }
}

/** The PostHog SDK, not set up before the first event: an account past onboarding never loads it. */
class PostHogClient(
    private val context: Context,
    private val config: () -> PostHogAndroidConfig = { onboardingOnly() },
) : Analytics.Client {
    private var sdk: PostHogInterface? = null

    override fun capture(event: String, distinctId: String, properties: Map<String, String>) {
        val started = sdk ?: PostHogAndroid.with(context, config()).also { sdk = it }
        started.capture(event, distinctId = distinctId, properties = properties)
    }

    // The SDK sends its queue as it closes, and a queued event whose file is gone is not sent. The
    // second pass takes one that was still being written; the queue may also be from an earlier launch.
    override fun discard() {
        val queue = File(context.cacheDir, QUEUE)
        queue.deleteRecursively()
        sdk?.close()
        sdk = null
        queue.deleteRecursively()
    }

    companion object {
        /** The SDK's own folder for events waiting to be sent; PostHogClientDeviceTest holds it to this name. */
        internal const val QUEUE = "posthog-disk-queue"

        // Every automatic source is named here, whatever its default, so an SDK update cannot turn one on.
        internal fun onboardingOnly() = PostHogAndroidConfig(
            // Public, write-only project token, shared with iOS and Desktop.
            projectToken = "phc_tD7X8fho5ug5BcC6zTZRWDn7wKFqGk3t3Y5bVE9Z67a9",
            host = "https://us.i.posthog.com",
        ).apply {
            captureApplicationLifecycleEvents = false
            captureScreenViews = false
            captureDeepLinks = false
            capturePushNotificationSubscriptions = false
            capturePushNotificationOpened = false
            captureElementInteractions = false
            captureRageClicks = false
            captureDeadClicks = false
            sessionReplay = false
            surveys = false
            preloadFeatureFlags = false
            sendFeatureFlagEvent = false
            setDefaultPersonProperties = false
            // PostHog adds no city or other place worked out from the IP address.
            disableGeoIp = true
            errorTrackingConfig.autoCapture = false
            errorTrackingConfig.captureNativeCrashes = false
            // Every event names a signed-in account, as the identified ones iOS sends.
            personProfiles = PersonProfiles.ALWAYS
            addBeforeSend(PostHogBeforeSend { event -> event.takeIf { it.event.startsWith("onboarding_") } })
        }
    }
}
