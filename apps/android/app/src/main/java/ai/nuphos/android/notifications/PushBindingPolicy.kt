package ai.nuphos.android.notifications

/** A push carries routing data, never authority to display another account's content. */
object PushBindingPolicy {
    fun accepts(account: String?, boundLogin: String?, currentLogin: String?, messageAccount: String?, readingConversation: Boolean): Boolean =
        !readingConversation && !account.isNullOrBlank() && !boundLogin.isNullOrBlank() &&
            boundLogin == currentLogin && account == messageAccount
    /** The saved consent counts only for the exact login it was recorded with. */
    fun restoresConsent(consentGranted: Boolean, boundLogin: String?, currentLogin: String?): Boolean =
        consentGranted && !boundLogin.isNullOrBlank() && boundLogin == currentLogin
    fun isReading(foreground: Boolean, visible: LocalNotificationTarget?, incoming: LocalNotificationTarget): Boolean =
        foreground && visible == incoming
    /**
     * A push patches the home screen Bot widgets only while no screen is started (#5803). A started
     * app publishes them from its live store, which a push patch could only contradict, for the
     * chat being read and for every other chat.
     */
    fun patchesWidgets(foreground: Boolean): Boolean = !foreground
}
