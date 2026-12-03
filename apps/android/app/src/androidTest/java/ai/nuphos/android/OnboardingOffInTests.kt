package ai.nuphos.android

import ai.nuphos.android.session.MobileOnboardingSwitch
import org.junit.runner.Description
import org.junit.runner.notification.RunListener

/**
 * Device fixtures sign in accounts with no workspace, which the cloud onboarding (#5679) would take
 * through the tour before Home. Every test starts with the entry off, as before it existed; a test of
 * the onboarding turns it on itself.
 */
class OnboardingOffInTests : RunListener() {
    override fun testStarted(description: Description) {
        MobileOnboardingSwitch.enabledForTests = false
    }
}
