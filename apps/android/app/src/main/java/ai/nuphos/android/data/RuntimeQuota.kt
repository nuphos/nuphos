package ai.nuphos.android.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

/** How close a quota or a computer's meter is to its limit: warning from 80% used and danger from 95%, as on iOS and Desktop. */
enum class UsageLevel {
    Ok, Warning, Danger;

    companion object {
        fun of(usedPercent: Double) = if (usedPercent >= 95) Danger else if (usedPercent >= 80) Warning else Ok
    }
}

@Serializable
data class RuntimeQuota(val runtimeId: String, val available: Boolean, val reason: String? = null, val windows: List<Window> = emptyList(),
    val provider: String? = null) {
    val needsSignIn: Boolean get() = !available && reason == "Sign in required"
    val reportsFreeCredit: Boolean get() = windows.any { it.id == FREE_CREDIT_WINDOW }

    /**
     * The usage [model] draws on, as Desktop's `modelQuota` has it: Antigravity meters Gemini apart from Claude and
     * GPT. A model of neither, or none, keeps every window.
     */
    fun forModel(model: String?): RuntimeQuota {
        fun names(family: String) = model?.contains(family, ignoreCase = true) == true
        val thirdParty = names("claude") || names("gpt")
        return if (provider != "antigravity" || names("gemini") == thirdParty) this
        else copy(windows = windows.filter { it.isThirdParty == thirdParty })
    }

    /**
     * The window closest to running out decides what a single-line usage bar shows, in the model family with the most
     * left: another one running out does not stop the runtime (iOS `RuntimeQuota.tightest`).
     */
    val tightest: Window? get() = if (!available) null else
        windows.partition { !it.isThirdParty }.toList().mapNotNull { family -> family.maxByOrNull { it.usedPercent } }.minByOrNull { it.usedPercent }

    /**
     * Which model family [tightest] is about, on a runtime that meters each on its own. Null on every other runtime,
     * whose limit is the whole account's.
     */
    val tightestFamily: String? get() = if (provider == "antigravity") tightest?.scope else null

    /**
     * The usage as the agent's model spends it: a Box's OpenCode that moved off the gift model no longer
     * spends the free credit, so an empty one says nothing about it (Desktop's `giftQuotas`). Unknown: dropped.
     */
    fun spentBy(model: String?): RuntimeQuota =
        if (model == GIFT_MODEL || model?.startsWith("$GIFT_MODEL/") == true) this
        else copy(windows = windows.filterNot { it.id == FREE_CREDIT_WINDOW })

    @Serializable
    data class Window(val label: String, val usedPercent: Double, val resetsAt: String? = null, val id: String? = null) {
        /** Rounded down, as Desktop and iOS do, so every client shows the same figure. */
        val leftPercent: Int get() = kotlin.math.floor(100 - usedPercent).toInt().coerceIn(0, 100)

        /** Antigravity's own mark for Claude and GPT's quota; the rest of its windows are Gemini's. */
        val isThirdParty: Boolean get() = id?.startsWith("3p-") == true

        /** What it is metered for, as Desktop's `windowScope` reads it: "Gemini" in "Gemini · 5-hour". Null for the whole account. */
        val scope: String? get() =
            if (label == "Rolling window") null else label.split(" · ").firstOrNull { it != "Weekly" && !HOURLY.matches(it) }

        /** Used up only at 100%, as Desktop does; "0% left" can still have a little left. */
        val isExhausted: Boolean get() = usedPercent >= 100
    }
}

/** A new account's first Box comes with free credit for this one model, which its OpenCode uses until the person picks their own. */
const val GIFT_MODEL = "openrouter/deepseek/deepseek-v4.1-flash"
const val FREE_CREDIT_WINDOW = "free_credit"
private val HOURLY = Regex("[0-9]+-hour")

fun decodeRuntimeQuotas(value: JsonObject): Map<String, RuntimeQuota> {
    val entries = value["quotas"] as? JsonArray ?: throw NuphosApi.Failure.InvalidResponse
    return entries.mapNotNull { entry ->
        runCatching { Http.json.decodeFromJsonElement<RuntimeQuota>(entry) }.getOrNull()
            // Past 100% is an overage: the limit is reached, as iOS shows it.
            ?.takeIf { quota -> quota.runtimeId.isNotBlank() && quota.windows.all { it.usedPercent.isFinite() && it.usedPercent >= 0 } }
    }.associateBy { it.runtimeId }
}
