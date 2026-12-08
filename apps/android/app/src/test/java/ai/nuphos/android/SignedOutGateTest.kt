package ai.nuphos.android

import ai.nuphos.android.session.SignedOutGate
import ai.nuphos.android.session.SignedOutGate.Screen
import org.junit.Assert.assertEquals
import org.junit.Test

/** What a signed-out Android shows: the welcome on a server that onboards, else the form. As iOS SignedOutEntry. */
class SignedOutGateTest {
    private fun screen(onCloud: Boolean = true, anyServer: Boolean = false, signingIn: Boolean = false, failed: Boolean = false, adding: Boolean = false) =
        SignedOutGate.screen(onCloud, anyServer, signingIn, failed, adding)

    @Test fun cloudOpensOnTheWelcome() {
        assertEquals(Screen.Welcome(backToAccount = false), screen())
    }

    @Test fun selfHostedOpensTheFormDirectly() {
        assertEquals(Screen.SignIn(backToWelcome = false), screen(onCloud = false))
    }

    @Test fun anyServerOnboardsToo() {
        assertEquals(Screen.Welcome(backToAccount = false), screen(onCloud = false, anyServer = true))
    }

    @Test fun continuingShowsTheFormWithBackToTheWelcome() {
        assertEquals(Screen.SignIn(backToWelcome = true), screen(signingIn = true))
    }

    @Test fun aFailedAttemptKeepsTheFormSoItsMessageIsSeen() {
        assertEquals(Screen.SignIn(backToWelcome = true), screen(failed = true))
    }

    @Test fun addingAnAccountOffersBackToTheCurrentOne() {
        assertEquals(Screen.Welcome(backToAccount = true), screen(adding = true))
    }
}
