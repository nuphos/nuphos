package ai.nuphos.android.ui.chat

import org.junit.Assert.*
import org.junit.Test

class DockSearchTest {
    @Test fun addressesUseTheSameDefaultSchemesAsIos() {
        mapOf(
            " HTTPS://example.com/path " to "https://example.com/path",
            "example.com" to "https://example.com/",
            "localhost:5173/preview" to "http://localhost:5173/preview",
            "[::1]:8080" to "http://[::1]:8080/",
            "192.168.1.4:3000" to "http://192.168.1.4:3000/",
        ).forEach { (input, expected) ->
            val action = requireNotNull(dockSearchAction(input))
            assertTrue(input, action.isAddress)
            assertEquals(expected, action.url.toString())
        }
    }

    @Test fun plainTextBecomesOneEscapedSearchParameter() {
        listOf("hello & 世界", "256.1.2.3", "a phrase", "http://").forEach { input ->
            val action = requireNotNull(dockSearchAction(input))
            assertFalse(input, action.isAddress)
            assertEquals("www.google.com", action.url.host)
            assertEquals(setOf("q"), action.url.queryParameterNames)
            assertEquals(input, action.url.queryParameter("q"))
        }
        assertNull(dockSearchAction("  	 "))
    }

    @Test fun everySearchTermMustMatchRegardlessOfCaseOrOrder() {
        val terms = dockSearchTerms("  SEVEN  release	")
        assertTrue(matchesDockSearch(terms, "Release notes, chapter seven"))
        assertFalse(matchesDockSearch(terms, "Release notes, chapter six"))
    }
}
