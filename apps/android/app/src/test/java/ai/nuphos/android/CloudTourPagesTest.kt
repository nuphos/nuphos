package ai.nuphos.android

import ai.nuphos.android.session.TourNotificationAccess
import ai.nuphos.android.session.TourToolPicks
import org.junit.Assert.assertEquals
import org.junit.Test

/** The cloud tour's tools and notifications pages (#5679): the picks kept as iOS keeps them, and what the notifications page offers. */
class CloudTourPagesTest {
    @Test fun picksAreSortedKeysJoinedByCommasAsOnIos() {
        var picks = ""
        assertEquals(emptyList<String>(), TourToolPicks.keys(picks))
        picks = TourToolPicks.toggle(picks, "slack")
        picks = TourToolPicks.toggle(picks, "github")
        picks = TourToolPicks.toggle(picks, "google-drive")
        assertEquals("github,google-drive,slack", picks)
        assertEquals(listOf("github", "google-drive", "slack"), TourToolPicks.keys(picks))
        picks = TourToolPicks.toggle(picks, "google-drive")
        assertEquals("github,slack", picks)
        picks = TourToolPicks.toggle(TourToolPicks.toggle(picks, "github"), "slack")
        assertEquals("", picks)
    }

    @Test fun notificationsOfferWhatIosOffers() {
        assertEquals(TourNotificationAccess.On, TourNotificationAccess.of(granted = true, asked = false))
        assertEquals(TourNotificationAccess.On, TourNotificationAccess.of(granted = true, asked = true))
        assertEquals(TourNotificationAccess.Ask, TourNotificationAccess.of(granted = false, asked = false))
        // The prompt shows once: refused, only settings can turn them on.
        assertEquals(TourNotificationAccess.Off, TourNotificationAccess.of(granted = false, asked = true))
    }
}
