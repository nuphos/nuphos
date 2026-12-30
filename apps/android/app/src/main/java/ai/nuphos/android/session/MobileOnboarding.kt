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
 * An invited teamless account goes Home, where a banner opens the invitation to accept or decline:
 * there is no screen to answer an invitation during the tour. Invitations that could not be read count as
 * none, so a flaky endpoint never keeps a new user out. Teams that could not be read go Home,
 * unsettled. Claiming the free computer makes the team, so an account that stopped between the claim
 * and its first Bot returns to the claim. No Android types, so JVM tests check it as they are.
 */
object MobileOnboardingGate {
    sealed interface Decision {
        data object Onboard : Decision
        /** Back to the free computer: its claim made the team, but the first Bot is still missing. */
        data object Resume : Decision
        /** [settle]: the account never needs asking again (it already has a workspace). */
        data class Home(val settle: Boolean) : Decision
    }

    /**
     * [teams], [pendingInvitations] and [hasBot] are null when they could not be read. [claiming]:
     * this device started claiming the account's free computer and never finished the onboarding.
     */
    fun decide(teams: List<Team>?, pendingInvitations: Int?, claiming: Boolean = false, hasBot: Boolean? = null): Decision = when {
        teams == null -> Decision.Home(settle = false)
        teams.isNotEmpty() -> when {
            !claiming || claimedTeam(teams) == null -> Decision.Home(settle = true)
            // Ask again next launch when the Bots could not be read.
            hasBot == null -> Decision.Home(settle = false)
            hasBot -> Decision.Home(settle = true)
            else -> Decision.Resume
        }
        // An invitation is answered from the Home banner. Ask again next launch, in case it is declined.
        (pendingInvitations ?: 0) != 0 -> Decision.Home(settle = false)
        else -> Decision.Onboard
    }

    /** The team the free computer belongs to: the first one the account owns. */
    fun claimedTeam(teams: List<Team>): Team? = teams.firstOrNull { it.isOwner == true }

    /**
     * Home without a network read, or null when the account has to be checked: the entry is off, the
     * server has no free computer, the account is already settled, or this login's last launch showed
     * a workspace ([launchCached], as iOS reads `LaunchCache`), which settles it. A claim left halfway
     * ([claiming]) has a workspace, and maybe a cached Home, but no Bot yet, so it is checked.
     */
    fun known(enabled: Boolean, origin: String, anyServer: Boolean, settled: Boolean, claiming: Boolean, launchCached: Boolean): Decision.Home? = when {
        !enabled -> Decision.Home(settle = false)
        // The free computer exists only on Nuphos Cloud, so the onboarding is for that server alone.
        origin != BackendOrigin.DEFAULT && !anyServer -> Decision.Home(settle = false)
        settled -> Decision.Home(settle = false)
        claiming -> null
        launchCached -> Decision.Home(settle = true)
        else -> null
    }

    /** One account on one server. */
    fun account(origin: String, userId: String): String = "$origin|$userId"

    /**
     * The accounts that finished or skipped the onboarding, or were found to have a workspace, and in
     * [claims] those that started claiming their free computer. From the claim on, having a team no
     * longer means the onboarding is done; [settle] ends it.
     */
    class Settled(private val store: Store, private val claims: Store) {
        interface Store {
            fun read(): Set<String>
            fun write(accounts: Set<String>)
        }

        fun contains(account: String): Boolean = account in store.read()

        fun settle(account: String) {
            val accounts = store.read()
            if (account !in accounts) store.write(accounts + account)
            val claiming = claims.read()
            if (account in claiming) claims.write(claiming - account)
        }

        fun isClaiming(account: String): Boolean = account in claims.read()

        fun beginClaim(account: String) {
            val claiming = claims.read()
            if (account !in claiming) claims.write(claiming + account)
        }

        companion object {
            const val KEY = "mobileOnboarding.settled"
            const val CLAIMING_KEY = "mobileOnboarding.claiming"

            fun preferences(context: Context): Settled {
                val prefs = onboardingPreferences(context)
                fun accounts(key: String) = object : Store {
                    // A copy: the set SharedPreferences returns must not be changed.
                    override fun read(): Set<String> = prefs.getStringSet(key, null)?.toSet().orEmpty()
                    override fun write(accounts: Set<String>) = prefs.edit { putStringSet(key, HashSet(accounts)) }
                }
                return Settled(accounts(KEY), accounts(CLAIMING_KEY))
            }
        }
    }
}

private fun onboardingPreferences(context: Context) =
    context.getSharedPreferences("nuphos.mobile-onboarding", Context.MODE_PRIVATE)

/**
 * Which signed-out screen opens, as iOS `MobileOnboardingGate.signedOutScreen`: on a server that
 * onboards (Nuphos Cloud) the welcome comes first, then the sign-in form. A self-hosted server opens
 * the form directly. [signingIn]: the welcome's sign-in was tapped. [failed]: signed out with a
 * reason (an expired session, no connection), which only the form shows. No Android types.
 */
object SignedOutGate {
    sealed interface Screen {
        /** [backToAccount]: an account is being added, and Back returns to the one in use. */
        data class Welcome(val backToAccount: Boolean) : Screen
        /** [backToWelcome]: the form came after the welcome, so Back returns to it. */
        data class SignIn(val backToWelcome: Boolean) : Screen
    }

    fun screen(onCloud: Boolean, anyServer: Boolean, signingIn: Boolean, failed: Boolean, addingAccount: Boolean): Screen = when {
        !onCloud && !anyServer -> Screen.SignIn(backToWelcome = false)
        signingIn || failed -> Screen.SignIn(backToWelcome = true)
        else -> Screen.Welcome(backToAccount = addingAccount)
    }
}

/**
 * Who sees the onboarding (#5679): every build, on Nuphos Cloud. As iOS `MobileOnboardingGate.anyServer`,
 * a debug launch can let another server stand in, to try the flow against a development backend, and
 * can open the tour on a given page for screenshots, as iOS `cloudTourPage` does:
 *
 *     adb shell am start -S -n ai.nuphos.android/.MainActivity \
 *         -e NUPHOS_ONBOARDING_ANY_SERVER 1 --ei cloudTourPage 4
 *
 * On the claim page, a debug launch with no session can walk on as iOS's `cloudTourNaming`,
 * `cloudTourType` and `cloudTourCreate` do ([ClaimWalk]), adding `--ez cloudTourNaming true` and so on.
 *
 * Release builds read none of these extras: any app can start this Activity with extras.
 */
object MobileOnboardingSwitch {
    const val ANY_SERVER_EXTRA = "NUPHOS_ONBOARDING_ANY_SERVER"
    const val TOUR_PAGE_EXTRA = "cloudTourPage"
    const val NAMING_EXTRA = "cloudTourNaming"
    const val TYPE_EXTRA = "cloudTourType"
    const val CREATE_EXTRA = "cloudTourCreate"

    /** Device tests that do not test the onboarding turn it off, so their fixtures still open Home. */
    @Volatile var enabledForTests: Boolean? = null
    @Volatile var anyServer: Boolean = false
        private set
    /** The page the tour opens on, without the gate (debug launches only); null for a normal launch. */
    @Volatile var tourPage: Int? = null
        private set
    /** How far the offline claim page walks by itself after claiming (debug launches only). */
    @Volatile var claimWalk: ClaimWalk = ClaimWalk()

    /** On in every build now the tour has all its pages, the claim page included. */
    val enabled: Boolean get() = enabledForTests ?: true

    /** "1" or "true" lets a non-default server stand in; only a debug build reads it. */
    fun anyServer(extra: String?, debug: Boolean): Boolean = debug && (extra == "1" || extra.equals("true", ignoreCase = true))

    /** A page index from the launch, in a debug build only. */
    fun tourPage(extra: Int?, debug: Boolean): Int? = extra?.takeIf { debug && it >= 0 }

    /** Reads the launch's extras once, when the Activity is created. */
    fun capture(anyServerExtra: String?, tourPageExtra: Int?, walk: ClaimWalk = ClaimWalk(), debug: Boolean = ai.nuphos.android.BuildConfig.DEBUG) {
        anyServer = anyServer(anyServerExtra, debug)
        tourPage = tourPage(tourPageExtra, debug)
        claimWalk = if (debug) walk else ClaimWalk()
    }
}

/**
 * iOS's DEBUG `cloudTourNaming`, `cloudTourType` and `cloudTourCreate`, for screenshots of the offline
 * claim page: walk on to naming, then focus the name, then create.
 */
data class ClaimWalk(val naming: Boolean = false, val type: Boolean = false, val create: Boolean = false)

/**
 * The tools picked on the cloud tour's tools page, kept as iOS keeps `onboarding.toolPicks`: the
 * connector keys, sorted and joined with commas, empty when none is picked.
 */
object TourToolPicks {
    fun keys(picks: String): List<String> = picks.split(",").filter { it.isNotEmpty() }

    /** [picks] with [key] added, or taken out when it was already there. */
    fun toggle(picks: String, key: String): String {
        val keys = keys(picks).toSortedSet()
        if (!keys.remove(key)) keys.add(key)
        return keys.joinToString(",")
    }

    private const val KEY = "onboarding.toolPicks"

    /** The picks the free computer was claimed with, for a tour that comes back to the claim. */
    fun saved(context: Context): String = onboardingPreferences(context).getString(KEY, null).orEmpty()

    fun save(context: Context, picks: String) = onboardingPreferences(context).edit { putString(KEY, picks) }
}

/**
 * What the tour's notifications page offers, as iOS reads `UNAuthorizationStatus`. Android asks for
 * POST_NOTIFICATIONS once ([asked], as MainActivity remembers it), so a refusal is final here as on
 * iOS, and only system settings can turn notifications on afterwards.
 */
enum class TourNotificationAccess {
    /** Allowed: "Notifications are on" and Continue. */
    On,
    /** Never asked: Later or Turn On, which shows the system prompt. */
    Ask,
    /** Refused, or the prompt was already used: Later or Open Settings. */
    Off;

    companion object {
        fun of(granted: Boolean, asked: Boolean): TourNotificationAccess = when {
            granted -> On
            asked -> Off
            else -> Ask
        }
    }
}
