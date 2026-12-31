package ai.nuphos.android.data

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RuntimeQuotaTest {
    private fun left(used: Double) = RuntimeQuota.Window(label = "5-hour", usedPercent = used).leftPercent

    @Test fun leftRoundsDownLikeDesktopAndIos() {
        assertEquals(87, left(12.5))
        assertEquals(13, left(87.0))
        assertEquals(64, left(35.4))
        assertEquals(0, left(99.6))
        assertEquals(100, left(0.0))
        assertEquals(0, left(100.0))
    }

    private fun exhausted(used: Double) = RuntimeQuota.Window(label = "5-hour", usedPercent = used).isExhausted

    @Test fun usedUpOnlyAtHundredLikeDesktop() {
        assertFalse("95% used is red, not spent", exhausted(95.0))
        assertFalse("99.9% used still has a little left", exhausted(99.9))
        assertTrue("100% used is the limit", exhausted(100.0))
    }

    @Test fun warnsFromEightyAndDangerFromNinetyFive() {
        assertEquals(
            listOf(UsageLevel.Ok, UsageLevel.Warning, UsageLevel.Warning, UsageLevel.Danger, UsageLevel.Danger, UsageLevel.Danger),
            listOf(79.9, 80.0, 94.9, 95.0, 99.9, 100.0).map(UsageLevel::of),
        )
    }

    private fun window(label: String, used: Double) = buildJsonObject { put("label", label); put("usedPercent", used) }
    private fun decode(vararg windows: JsonObject) = decodeRuntimeQuotas(JsonObject(mapOf("quotas" to JsonArray(listOf(
        JsonObject(mapOf("runtimeId" to JsonPrimitive("codex"), "available" to JsonPrimitive(true), "windows" to JsonArray(windows.toList()))))))))["codex"]

    /** #6581: an overage past 100% is the limit reached, not a runtime without a quota (iOS keeps it too). */
    @Test fun aWindowPastHundredIsKeptAsLimitReached() {
        val tightest = requireNotNull(decode(window("Weekly", 120.0))?.tightest)
        assertEquals(120.0, tightest.usedPercent, 0.0)
        assertEquals(0, tightest.leftPercent)
        assertTrue(tightest.isExhausted)
    }

    @Test fun aWindowPastHundredDoesNotHideTheOthers() {
        assertEquals(listOf("Weekly", "5-hour"), decode(window("Weekly", 120.0), window("5-hour", 30.0))?.windows?.map { it.label })
    }

    private fun family(provider: String, vararg windows: RuntimeQuota.Window) =
        RuntimeQuota("rt", true, windows = windows.toList(), provider = provider).tightestFamily

    /** #8195: the names are the backend's own, read out of its window labels as Desktop does. */
    @Test fun antigravityNamesTheFamilyOfItsTightestWindow() {
        assertEquals("Claude & GPT", family("antigravity", RuntimeQuota.Window("Gemini · 5-hour", 4.0), RuntimeQuota.Window("Claude & GPT · Weekly", 100.0)))
        assertEquals("Gemini", family("antigravity", RuntimeQuota.Window("Gemini · 5-hour", 38.0), RuntimeQuota.Window("Claude & GPT · Weekly", 12.0)))
        assertEquals("Gemini Argon", family("antigravity", RuntimeQuota.Window("Gemini Argon · Weekly", 50.0)))
        assertNull("no family in the label", family("antigravity", RuntimeQuota.Window("Weekly", 50.0)))
        assertNull(family("antigravity"))
    }

    private fun antigravity(gemini: Double, others: Double) = RuntimeQuota("rt", true, provider = "antigravity", windows = listOf(
        RuntimeQuota.Window("Gemini · 5-hour", gemini, id = "gemini-5h"), RuntimeQuota.Window("Gemini · Weekly", 1.0, id = "gemini-weekly"),
        RuntimeQuota.Window("Claude & GPT · 5-hour", 2.0, id = "3p-5h"), RuntimeQuota.Window("Claude & GPT · Weekly", others, id = "3p-weekly")))
    private fun shown(quota: RuntimeQuota) = "${quota.tightestFamily} ${quota.tightest?.leftPercent}"

    /** #9378: one family running out does not stop the other, so it does not hide it either. */
    @Test fun aListShowsTheFamilyWithTheMostLeft() {
        assertEquals("Gemini 85", shown(antigravity(gemini = 15.0, others = 100.0).withMostLeft))
        assertEquals("Claude & GPT 88", shown(antigravity(gemini = 38.0, others = 12.0).withMostLeft))
        assertEquals("Gemini 0", shown(antigravity(gemini = 100.0, others = 100.0).withMostLeft))
    }

    @Test fun aModelShowsItsOwnFamily() {
        val quota = antigravity(gemini = 15.0, others = 100.0)
        assertEquals("Gemini 85", shown(quota.forModel("Gemini 4 Argon")))
        listOf("claude-sonnet-4-6", "gpt-oss-120b").forEach { assertEquals(it, "Claude & GPT 0", shown(quota.forModel(it))) }
        listOf(null, "", "default").forEach { assertEquals("$it", "Claude & GPT 0", shown(quota.forModel(it))) }
        val other = quota.copy(provider = "opencode")
        assertEquals("only Antigravity meters by family", listOf(other, other), listOf(other.forModel("gemini-3-flash"), other.withMostLeft))
    }

    @Test fun noOtherRuntimeNamesAFamily() {
        assertNull(family("claude-code", RuntimeQuota.Window("Weekly · Opus", 60.0)))
        assertNull(family("opencode", RuntimeQuota.Window("Free credit", 60.0)))
        assertNull("an older backend names no provider", RuntimeQuota("rt", true, windows = listOf(RuntimeQuota.Window("Gemini · Weekly", 60.0))).tightestFamily)
    }

    @Test fun theProviderIsReadFromTheAnswer() {
        val quota = JsonObject(mapOf("runtimeId" to JsonPrimitive("rt"), "provider" to JsonPrimitive("antigravity"), "available" to JsonPrimitive(true),
            "windows" to JsonArray(listOf(window("Claude & GPT · 5-hour", 100.0)))))
        assertEquals("Claude & GPT", decodeRuntimeQuotas(JsonObject(mapOf("quotas" to JsonArray(listOf(quota)))))["rt"]?.tightestFamily)
    }

    @Test fun negativeOrNonFiniteUsageIsDropped() {
        listOf(-0.5, Double.NaN, Double.POSITIVE_INFINITY).forEach { used ->
            assertNull("usedPercent $used", decode(window("Weekly", used), window("5-hour", 30.0)))
        }
    }
}
