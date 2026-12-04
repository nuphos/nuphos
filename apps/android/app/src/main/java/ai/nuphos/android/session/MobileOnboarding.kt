package ai.nuphos.android.session

import android.content.Context
import androidx.core.content.edit
import ai.nuphos.android.data.BackendOrigin
import ai.nuphos.android.model.Team

/**
 * Whether a signed-in account is taken through the mobile onboarding (the cloud tour that claims
 * its free computer) before Home: an account in no workspace, with no pending invitation. As iOS
 * `MobileOnboardingGate`.
 *
 * An invited teamless account goes Home, where it can join the workspace it was invited to: there
 * is no screen to answer an invitation during the tour. Invitations that could not be read count as
 * none, so a flaky endpoint never keeps a new user out. Teams that could not be read go Home,
 * unsettled. No Android types, so JVM tests check it as they are.
 */
object MobileOnboardingGate {
    sealed interface Decision {
        data object Onboard : Decision
        /** [settle]: the account never needs asking again (it already has a workspace). */
        data class Home(val settle: Boolean) : Decision
    }

    /** [teams] and [pendingInvitations] are null when they could not be read. */
    fun decide(teams: List<Team>?, pendingInvitations: Int?): Decision = when {
        teams == null -> Decision.Home(settle = false)
        teams.isNotEmpty() -> Decision.Home(settle = true)
        // An invitation is answered on Home. Ask again next launch, in case it is declined.
        (pendingInvitations ?: 0) != 0 -> Decision.Home(settle = false)
        else -> Decision.Onboard
    }

    /**
     * Home without a network read, or null when the account has to be checked: the entry is off, the
     * server has no free computer, the account is already settled, or this login's last launch showed
     * a workspace ([launchCached], as iOS reads `LaunchCache`), which settles it.
     */
    fun known(enabled: Boolean, origin: String, anyServer: Boolean, settled: Boolean, launchCached: Boolean): Decision.Home? = when {
        !enabled -> Decision.Home(settle = false)
        // The free computer exists only on Nuphos Cloud, so the onboarding is for that server alone.
        origin != BackendOrigin.DEFAULT && !anyServer -> Decision.Home(settle = false)
        settled -> Decision.Home(settle = false)
        launchCached -> Decision.Home(settle = true)
        else -> null
    }

    /** One account on one server. */
    fun account(origin: String, userId: String): String = "$origin|$userId"

    /** The accounts that finished or skipped the onboarding, or were found to have a workspace. */
    class Settled(private val store: Store) {
        interface Store {
            fun read(): Set<String>
            fun write(accounts: Set<String>)
        }

        fun contains(account: String): Boolean = account in store.read()

        fun settle(account: String) {
            val accounts = store.read()
            if (account !in accounts) store.write(accounts + account)
        }

        companion object {
            const val KEY = "mobileOnboarding.settled"

            fun preferences(context: Context): Settled {
                val prefs = context.getSharedPreferences("nuphos.mobile-onboarding", Context.MODE_PRIVATE)
                return Settled(object : Store {
                    // A copy: the set SharedPreferences returns must not be changed.
                    override fun read(): Set<String> = prefs.getStringSet(KEY, null)?.toSet().orEmpty()
                    override fun write(accounts: Set<String>) = prefs.edit { putStringSet(KEY, HashSet(accounts)) }
                })
            }
        }
    }
}

/**
 * Who may see the onboarding until it opens in release builds (#5679): debug builds only, on Nuphos
 * Cloud. As iOS `MobileOnboardingGate.anyServer`, a launch can let another server stand in, to try
 * the flow against a development backend, and a debug launch can open the tour on a given page for
 * screenshots, as iOS `cloudTourPage` does:
 *
 *     adb shell am start -S -n ai.nuphos.android/.MainActivity \
 *         -e NUPHOS_ONBOARDING_ANY_SERVER 1 --ei cloudTourPage 1
 *
 * Release builds read neither extra: any app can start this Activity with extras, and the entry
 * stays off there until the tour has all its pages.
 */
object MobileOnboardingSwitch {
    const val ANY_SERVER_EXTRA = "NUPHOS_ONBOARDING_ANY_SERVER"
    const val TOUR_PAGE_EXTRA = "cloudTourPage"

    /** Device tests that do not test the onboarding turn it off, so their fixtures still open Home. */
    @Volatile var enabledForTests: Boolean? = null
    @Volatile var anyServer: Boolean = false
        private set
    /** The page the tour opens on, without the gate (debug launches only); null for a normal launch. */
    @Volatile var tourPage: Int? = null
        private set

    val enabled: Boolean get() = enabledForTests ?: entryEnabled(ai.nuphos.android.BuildConfig.DEBUG)

    /** Release builds go Home as before until the claim page ships. */
    fun entryEnabled(debug: Boolean): Boolean = debug

    /** "1" or "true" lets a non-default server stand in; only a debug build reads it. */
    fun anyServer(extra: String?, debug: Boolean): Boolean = debug && (extra == "1" || extra.equals("true", ignoreCase = true))

    /** A page index from the launch, in a debug build only. */
    fun tourPage(extra: Int?, debug: Boolean): Int? = extra?.takeIf { debug && it >= 0 }

    /** Reads the launch's extras once, when the Activity is created. */
    fun capture(anyServerExtra: String?, tourPageExtra: Int?, debug: Boolean = ai.nuphos.android.BuildConfig.DEBUG) {
        anyServer = anyServer(anyServerExtra, debug)
        tourPage = tourPage(tourPageExtra, debug)
    }
}
