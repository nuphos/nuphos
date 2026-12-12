package ai.nuphos.android.browsing

import ai.nuphos.android.data.*
import ai.nuphos.android.model.*
import org.junit.Assert.*
import org.junit.Test

class BrowsingContractTest {
    @Test fun providerLinksRequireHttpsHostAndNoCredentials() {
        assertEquals("https://provider.example/a", providerHttpsUrl("https://provider.example/a"))
        for (value in listOf("http://provider.example", "https://user:pass@provider.example", "javascript:alert(1)", "https:///missing", "not a url")) assertNull(providerHttpsUrl(value))
    }
    @Test fun ordinaryChatsKeepParameters() {
        val ordinary = NuphosApi.conversationQuery("team", cursor = "next", scope = ConversationScope.Mine)
        assertEquals(listOf("teamId" to "team", "limit" to "30", "sort" to "activity", "scope" to "mine", "cursor" to "next", "archived" to "exclude"), ordinary)
    }
}
