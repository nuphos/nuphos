package ai.nuphos.android.model

import org.junit.Assert.*
import org.junit.Test

class RuntimeIdentityTest {
    @Test fun unknownNeverImpersonatesAProvider() {
        listOf(null, "", "future-provider").forEach { assertNull(RuntimeIdentity.logo(it)) }
        assertEquals("Unknown runtime", RuntimeIdentity.name("future-provider"))
        assertEquals("Runtime", RuntimeIdentity.name(null))
    }
    @Test fun namesRemainIndependentOfInstanceAndHost() {
        assertEquals("Codex", RuntimeIdentity.detail("codex", "Codex"))
        assertEquals("Codex · Studio laptop", RuntimeIdentity.detail("codex", "Studio laptop"))
        assertEquals("OpenCode · Claude", RuntimeIdentity.detail("opencode", "Claude"))
        assertEquals(listOf("openai", "claude", "grok", "opencode", "antigravity", "deepseek", "hermes", "pi", "cursor", "codebuddy", "minimax", "copilot", "omp"),
            listOf("codex", "claude-code", "grok", "opencode", "antigravity", "dsh", "hermes", "pi", "cursor", "codebuddy", "minimax", "copilot", "omp").map(RuntimeIdentity::logo))
        assertEquals("DeepSeek Harness", RuntimeIdentity.name("dsh"))
        assertEquals("Custom ACP", RuntimeIdentity.name("custom"))
        assertTrue(RuntimeIdentity.originalColor("claude-code"))
        assertTrue(RuntimeIdentity.originalColor("omp"))
        assertFalse(RuntimeIdentity.originalColor("antigravity"))
        assertFalse(RuntimeIdentity.originalColor("codex"))
    }
}
