package ai.nuphos.android.voice

import ai.nuphos.android.data.OnboardingLanguage
import android.content.Context
import android.content.res.Resources
import android.icu.text.Transliterator
import android.os.LocaleList
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import java.io.File
import java.util.Locale

const val DEFAULT_WHISPER_PROMPT = "Nuphos, Claude Code, Codex, GitHub, Linear, Slack, Discord."

/** Which Chinese characters a transcript is written in, picked in Account. */
enum class ChineseScript { Auto, Simplified, Traditional }

interface VoiceSettings {
    var prompt: String
    var chineseScript: ChineseScript
        get() = ChineseScript.Auto
        set(_) {}
}

/** Provider keys are retired without reading or copying their value. Prompt storage stays separate. */
class DeviceVoiceSettings(context: Context) : VoiceSettings {
    private val app = context.applicationContext
    init {
        // Opening an existing encrypted store only to remove the named entry never reads the key.
        // If the old keystore is unavailable, leave its encrypted blob dormant; it is never used.
        if (File(app.applicationInfo.dataDir, "shared_prefs/nuphos.voice.xml").exists()) runCatching {
            val old = EncryptedSharedPreferences.create(app, "nuphos.voice",
                MasterKey.Builder(app).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build(),
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM)
            check(old.edit().remove("openai-key").commit())
        }
    }
    private val promptPrefs by lazy { app.getSharedPreferences("nuphos.voice-prompt", Context.MODE_PRIVATE) }
    override var prompt: String
        get() = promptPrefs.getString("prompt", DEFAULT_WHISPER_PROMPT) ?: DEFAULT_WHISPER_PROMPT
        set(value) { check(promptPrefs.edit().putString("prompt", value).commit()) { "Could not save the prompt." } }
    override var chineseScript: ChineseScript
        get() = ChineseScript.entries.firstOrNull { it.name == promptPrefs.getString("chinese-script", null) } ?: ChineseScript.Auto
        set(value) { check(promptPrefs.edit().putString("chinese-script", value.name).commit()) { "Could not save the choice." } }
}

/** Captures a single account/workspace permission context; never prints its bearer. */
class VoiceAccess(val token: String, val teamId: String, val current: () -> Boolean, val unauthorized: () -> Unit = {})

interface VoiceTake {
    fun start()
    fun level(): Float
    fun stop(): File
    fun cancel()
}

class VoiceServices(
    val settings: VoiceSettings,
    val transport: WhisperTransport,
    val newTake: () -> VoiceTake,
    val chineseScript: (String) -> String = { text ->
        val locales = LocaleList.getDefault()
        val region = Resources.getSystem().configuration.locales[0].country
        val script = settings.chineseScript
        when {
            script == ChineseScript.Simplified -> Transliterator.getInstance("Hant-Hans").transliterate(text)
            script == ChineseScript.Traditional || wantsTraditional(List(locales.size()) { locales[it] }, region) ->
                Transliterator.getInstance("Hans-Hant").transliterate(text)
            else -> text
        }
    },
    val microphonePermissionGranted: () -> Boolean = { false },
)

// Fixtures inject their own settings, recorder and transport, without accessing real keys.
val LocalVoiceServices = staticCompositionLocalOf<VoiceServices?> { null }

fun deviceVoiceServices(context: Context): VoiceServices = VoiceServices(
    DeviceVoiceSettings(context), NuphosWhisperTransport(), { MicrophoneTake(context.applicationContext) },
    microphonePermissionGranted = {
        androidx.core.content.ContextCompat.checkSelfPermission(context, android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED
    },
)

/**
 * Whisper writes Mandarin in Simplified characters: converted to Traditional when the first Chinese
 * language the app or the system lists is Traditional, or, with none listed, in a Traditional region.
 */
fun wantsTraditional(preferred: List<Locale>, region: String): Boolean {
    val chinese = preferred.firstOrNull { it.language == "zh" } ?: return region in setOf("TW", "HK", "MO")
    return OnboardingLanguage.code(chinese) == "zh-Hant"
}

fun appendDictation(draft: String, words: String): String {
    val clean = words.trim()
    if (clean.isEmpty()) return draft
    return draft + (if (draft.isEmpty() || draft.last().isWhitespace()) "" else " ") + clean
}
