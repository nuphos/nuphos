package ai.nuphos.android.ui.chat

import ai.nuphos.android.NuphosApplication
import ai.nuphos.android.R
import ai.nuphos.android.model.PlanLink
import ai.nuphos.android.model.Words
import ai.nuphos.android.session.ConversationLink
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.navigation.NavController

/**
 * What a tapped link in a Task or a chat does: a plan opens its page, a Nuphos conversation
 * opens in the app, and anything else opens in the app the system picks. A link no installed app
 * handles (a phone number on a device without a dialer) shows a short message instead of crashing.
 */
@Composable
fun rememberLinkHandler(nav: NavController): (String) -> Unit {
    val uriHandler = LocalUriHandler.current
    val context = LocalContext.current
    val app = context.applicationContext as NuphosApplication
    return remember(nav, uriHandler, context) {
        { url ->
            val plan = PlanLink.target(url)
            val conversation = ConversationLink.parse(url)
            if (plan != null) nav.navigate("plan/${plan.planId}")
            else if (conversation != null) app.conversationLinks.offer(conversation)
            else try {
                uriHandler.openUri(url)
            } catch (_: IllegalArgumentException) {
                // AndroidUriHandler wraps the ActivityNotFoundException of a link no installed app handles.
                android.widget.Toast.makeText(context, Words(R.string.chat_link_unopenable), android.widget.Toast.LENGTH_SHORT).show()
            }
        }
    }
}
