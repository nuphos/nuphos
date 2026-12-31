package ai.nuphos.android

import android.app.Activity
import android.content.Intent
import android.os.Bundle

/**
 * Answers the system's ACTION_ASSIST, which makes Nuphos selectable as the default digital assistant.
 * It shows nothing itself: it records the request and opens [MainActivity], which starts voice input
 * once the person is signed in. The screen contents the system offers are deliberately not read.
 */
class AssistActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        (application as NuphosApplication).assistRequests.request()
        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        finish()
    }
}
