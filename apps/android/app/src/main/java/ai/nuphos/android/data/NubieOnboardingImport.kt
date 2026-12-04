package ai.nuphos.android.data

import ai.nuphos.android.R
import ai.nuphos.android.model.ConnectorCatalog
import ai.nuphos.android.model.CredentialCatalog
import ai.nuphos.android.model.Words
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.ByteArrayOutputStream
import java.util.Locale

/**
 * The first Bot's chat the cloud tour opens Home on (#5679), as iOS `PushTarget` with its onboarding
 * fields: [sessionId] is the Bot's private chat (a channel), [botId] the Bot's own conversation,
 * whose credentials the chat's connector buttons grant.
 */
data class OnboardingBotChat(
    val teamId: String,
    val sessionId: String,
    val title: String,
    val botId: String,
    val connectorKeys: List<String>,
)

/**
 * The language the onboarding speaks, as iOS `OnboardingLanguage`: one of its eight codes. Android
 * has no in-tour language picker, so this is the app's language (the system's, or the one picked for
 * the app in system settings), matched as iOS `effectiveCode` matches the preferred languages.
 */
object OnboardingLanguage {
    val codes = listOf("en", "zh-Hant", "zh-Hans", "ja", "ko", "th", "id", "es")

    fun code(locale: Locale): String {
        val language = locale.language
        if (language == "zh") {
            val traditional = locale.script == "Hant" || (locale.script.isEmpty() && locale.country in setOf("TW", "HK", "MO"))
            return if (traditional) "zh-Hant" else "zh-Hans"
        }
        // Java's legacy code for Indonesian.
        val normalized = if (language == "in") "id" else language
        return codes.firstOrNull { it == normalized } ?: "en"
    }

    /** As iOS `Locale(identifier: "en").localizedString(forIdentifier:)` for each code. */
    fun englishName(code: String): String = when (code) {
        "zh-Hant" -> "Chinese, Traditional"
        "zh-Hans" -> "Chinese, Simplified"
        "ja" -> "Japanese"
        "ko" -> "Korean"
        "th" -> "Thai"
        "id" -> "Indonesian"
        "es" -> "Spanish"
        else -> "English"
    }
}

/**
 * Sets up the first Bot from the bundled Nubie template, on the free computer's OpenCode, as iOS
 * `NubieOnboardingImport`: one Bot bundle (a ZIP with one manifest), previewed then applied, then the
 * Bot renamed and given the picked face.
 */
object NubieOnboardingImport {
    private const val KEY = "nuphos-guide"

    private data class Item(val key: String, val sessionId: String, val state: String, val privateChatId: String?, val error: String?)
    private data class Batch(val id: String, val items: List<Item>)

    /** Only connectors a phone can connect by signing in, as iOS keeps `.oauth` and `.githubApp`. */
    fun connectable(connectors: List<Pair<String, String>>): List<Pair<String, String>> = connectors.filter { (key, _) ->
        val provider = ConnectorCatalog.named(key)
        CredentialCatalog.CONNECT_KEYS[key] != null && provider != null && (provider.oauth || key == "github")
    }

    suspend fun run(
        token: String,
        teamId: String,
        runtime: AgentRuntime,
        title: String,
        avatar: String,
        language: String,
        template: String,
        connectors: List<Pair<String, String>>,
    ): OnboardingBotChat {
        val picked = connectable(connectors)
        val archive = zip(bundle(template, language, picked))
        val query = listOf("teamId" to teamId, "runtimeId" to runtime.id, "agentRuntime" to runtime.provider)
        val batch = decode(AgentChatApi.send("POST", "agent/bot-imports/preview", token, query, zip = archive))
        val previewed = batch.items.firstOrNull { it.key == KEY } ?: throw NuphosApi.Failure.InvalidResponse
        val item = if (previewed.state == "applied") previewed else {
            val selection = JsonValue.obj(
                "botKeys" to JsonValue.arr(JsonValue.Str(KEY)),
                "chatKeys" to JsonValue.Arr(emptyList()),
                "enableSchedules" to JsonValue.Bool(false),
            )
            val applied = decode(AgentChatApi.send("POST", "agent/bot-imports/${ConversationActions.segment(batch.id)}/apply", token, query,
                selection, encodedPath = true, timeoutSeconds = 90))
            applied.items.firstOrNull { it.key == KEY } ?: throw NuphosApi.Failure.InvalidResponse
        }
        val channelId = item.privateChatId?.takeIf { it.isNotEmpty() }
        if (item.state != "applied" || channelId == null) {
            throw NuphosApi.Failure.Http(422, item.error ?: Words(R.string.onboarding_claim_nubie_failed))
        }
        ConversationActions.rename(token, teamId, item.sessionId, title)
        AgentChatApi.send("PATCH", "agent/conversations/${ConversationActions.segment(item.sessionId)}/avatar", token,
            listOf("teamId" to teamId), JsonValue.obj("avatar" to JsonValue.Str(avatar)), encodedPath = true)
        return OnboardingBotChat(teamId, channelId, title, item.sessionId, picked.map { it.first })
    }

    private fun decode(text: String): Batch {
        val json = runCatching { Json.parseToJsonElement(text).jsonObject }.getOrNull() ?: throw NuphosApi.Failure.InvalidResponse
        fun JsonObject.text(key: String) = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        val id = json.text("id") ?: throw NuphosApi.Failure.InvalidResponse
        val items = (json["items"] as? JsonArray ?: throw NuphosApi.Failure.InvalidResponse).map { entry ->
            val item = entry as? JsonObject ?: throw NuphosApi.Failure.InvalidResponse
            Item(item.text("key") ?: throw NuphosApi.Failure.InvalidResponse, item.text("sessionId") ?: throw NuphosApi.Failure.InvalidResponse,
                item.text("state") ?: throw NuphosApi.Failure.InvalidResponse, item.text("privateChatId"), item.text("error"))
        }
        return Batch(id, items)
    }

    /**
     * The manifest: the template with the greeting and the language and onboarding notes added to its
     * instructions, keys sorted as iOS encodes it. [language] is an [OnboardingLanguage] code.
     */
    fun bundle(template: String, language: String, connectors: List<Pair<String, String>>): String {
        val manifest = Json.parseToJsonElement(template).jsonObject
        val bots = manifest["bots"] as? JsonArray ?: throw NuphosApi.Failure.InvalidResponse
        val index = bots.indexOfFirst { (it as? JsonObject)?.get("key")?.jsonPrimitive?.contentOrNull == KEY }
        if (index < 0) throw NuphosApi.Failure.InvalidResponse
        val bot = bots[index].jsonObject

        val traditionalChinese = language == "zh-Hant"
        val names = connectors.joinToString(if (traditionalChinese) "、" else ", ") { it.second }
        val selected = connectors.joinToString(", ") { "${it.second} (${it.first})" }
        val introduction = if (traditionalChinese)
            "歡迎！這是 Nuphos 送你的第一台 Box，也就是一台雲端電腦。它附有免費 AI 試用額度，讓你先交給我一件小事，看看 Bot 能怎麼幫你。"
        else "Welcome! This is your first Box, a cloud computer from Nuphos. It comes with free AI trial credit, so you can give me a small task and see what a Bot can do."
        val invitation = when {
            connectors.isEmpty() -> if (traditionalChinese) "想先試哪件小事？" else "What would you like to try first?"
            connectors.size == 1 && connectors.first().first == "linear" -> if (traditionalChinese)
                "你剛才選了 Linear。點下方的「連接 Linear」，我就能用試用額度幫你看看手上有哪些待辦。"
            else "You picked Linear. Tap Connect Linear below to try using your trial credit to see what’s on your to-do list."
            traditionalChinese -> "你剛才選了$names。選下方想連接的工具，就能用試用額度跑一個小任務。"
            else -> "You picked $names. Pick a tool below to connect it and try a small task with your trial credit."
        }
        val trial = if (traditionalChinese) "這台 Box 是暫時給你試用的。等你想繼續使用，我再帶你連接自己的 AI 訂閱或電腦。"
        else "This Box is for a limited trial. When you’re ready to keep going, I can help you connect your own AI subscription or computer."
        val languageLine = if (traditionalChinese)
            "使用者在 onboarding 選擇了繁體中文（台灣）。每輪都用繁體中文回覆。即使使用者只說 Hi、Hey、OK，或夾用英文產品名稱，也維持繁體中文。只有使用者明確要求改用其他語言時才切換。"
        else "The user selected ${OnboardingLanguage.englishName(language)} during onboarding. Reply in that language every turn. A greeting, short acknowledgement, or product name in another language does not change this preference. Switch only when explicitly asked."
        val original = bot["instructions"]?.jsonPrimitive?.contentOrNull ?: throw NuphosApi.Failure.InvalidResponse
        // As iOS's note, naming this platform's onboarding chat.
        val instructions = """
            |$languageLine
            |
            |$original
            |
            |Android onboarding:
            |The user has a temporary starter Box with free AI trial credit. Do not quote a dollar amount or push them to connect their own subscription or computer before trying it.
            |Connector interests: ${selected.ifEmpty { "none selected" }}.
            |These are interests only. The Android onboarding chat offers buttons that start authorization and give this Bot access. If they ask to connect an onboarding connector, point them to its button and wait for confirmation. Never claim access until verified.
            |Once connected and selected, help them try a small read-only task, such as listing a few of their Linear issues. If no connector was selected, offer a small task first. Bring up their own subscription or computer when they want to continue beyond the trial. Use the Bot’s current name.
        """.trimMargin()
        val updated = JsonObject(bot + mapOf(
            "greeting" to JsonPrimitive(listOf(introduction, trial, invitation).joinToString("\n\n")),
            "instructions" to JsonPrimitive(instructions),
        ))
        val result = JsonObject(manifest + ("bots" to JsonArray(bots.toMutableList().also { it[index] = updated })))
        return Json.encodeToString(JsonElement.serializer(), sorted(result))
    }

    private fun sorted(element: JsonElement): JsonElement = when (element) {
        is JsonObject -> JsonObject(element.toSortedMap().mapValues { sorted(it.value) })
        is JsonArray -> JsonArray(element.map(::sorted))
        else -> element
    }

    /** The import API expects a ZIP. A single stored manifest needs no compression; laid out byte for byte as iOS. */
    fun zip(manifest: String): ByteArray {
        val data = manifest.toByteArray(Charsets.UTF_8)
        val name = "manifest.json".toByteArray(Charsets.UTF_8)
        val crc = crc32(data)
        val out = ByteArrayOutputStream()
        fun word(value: Long) { out.write((value and 0xFF).toInt()); out.write(((value shr 8) and 0xFF).toInt()) }
        fun doubleWord(value: Long) { word(value); word(value shr 16) }
        val size = data.size.toLong()
        val nameSize = name.size.toLong()
        doubleWord(0x04034B50)
        word(20); word(0); word(0); word(0); word(33)
        doubleWord(crc); doubleWord(size); doubleWord(size)
        word(nameSize); word(0)
        out.write(name)
        out.write(data)
        val directoryOffset = out.size().toLong()
        doubleWord(0x02014B50)
        word(20); word(20); word(0); word(0); word(0); word(33)
        doubleWord(crc); doubleWord(size); doubleWord(size)
        word(nameSize); word(0); word(0); word(0); word(0)
        doubleWord(0); doubleWord(0)
        out.write(name)
        val directorySize = out.size().toLong() - directoryOffset
        doubleWord(0x06054B50)
        word(0); word(0); word(1); word(1)
        doubleWord(directorySize); doubleWord(directoryOffset)
        word(0)
        return out.toByteArray()
    }

    internal fun crc32(data: ByteArray): Long {
        var value = 0xFFFFFFFFL
        for (byte in data) {
            value = value xor (byte.toLong() and 0xFF)
            repeat(8) { value = if (value and 1L == 0L) value ushr 1 else (value ushr 1) xor 0xEDB88320L }
        }
        return value.inv() and 0xFFFFFFFFL
    }
}
