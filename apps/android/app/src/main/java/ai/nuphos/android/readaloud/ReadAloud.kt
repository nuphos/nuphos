package ai.nuphos.android.readaloud

import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Bundle
import android.os.Handler
import android.os.LocaleList
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import java.util.Locale

/**
 * Reads one assistant reply aloud with the device's own text-to-speech engine (#6007). Nothing leaves the
 * device. One reply at a time, in the foreground only: it stops when its chat leaves the screen, the app goes to
 * the background, another app takes the audio, headphones come out, or a recording starts. Android's engine has
 * no pause, so it only plays and stops. Call it on the main thread.
 */
object ReadAloud {
    enum class State { Idle, Preparing, Speaking }

    /** Why a reply could not be read; the chat shows it, then clears it. */
    sealed interface Notice {
        data object NothingToRead : Notice
        /** No installed voice speaks [language], a BCP 47 tag; [canInstall] when the engine offers to add one. */
        data class NoVoice(val language: String, val canInstall: Boolean) : Notice
        data object NoEngine : Notice
        data object Failed : Notice
    }

    var state by mutableStateOf(State.Idle); private set
    /** The message being read, and the chat (a Task or a Bot chat) it is in. */
    var messageId by mutableStateOf<String?>(null); private set
    var scopeId by mutableStateOf<String?>(null); private set
    var notice by mutableStateOf<Notice?>(null)

    fun isReading(messageId: String): Boolean = state != State.Idle && this.messageId == messageId

    fun isReadingIn(scopeId: String): Boolean = state != State.Idle && this.scopeId == scopeId

    // Lazy, so code that only calls [stop] runs in JVM tests without Android.
    private val main by lazy { Handler(Looper.getMainLooper()) }
    private var engine: TextToSpeech? = null
    private var engineReady = false
    private var engineFailed = false
    /** Runs once the engine is up; replaced by a newer read. */
    private var whenReady: (() -> Unit)? = null
    /** Bumped by every read and stop, so a late callback from an earlier one does nothing. */
    private var generation = 0
    private var audio: AudioManager? = null
    private var focus: AudioFocusRequest? = null
    private var noisyRegistered = false
    private var appContext: Context? = null

    private val attributes by lazy {
        AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
    }

    /** Reads the reply when it is not being read, else stops it. */
    fun toggle(context: Context, markdown: () -> String, messageId: String, scopeId: String) {
        if (isReading(messageId)) stop() else read(context, markdown(), messageId, scopeId)
    }

    /** Reads the reply, replacing whatever was being read. */
    fun read(context: Context, markdown: String, messageId: String, scopeId: String) {
        stop()
        notice = null
        val speech = ReadAloudText.speech(markdown, LocaleList.getDefault().toLanguageTags().split(",").filter { it.isNotBlank() })
        if (speech.chunks.isEmpty()) {
            notice = Notice.NothingToRead
            return
        }
        val app = context.applicationContext
        appContext = app
        val current = generation
        this.messageId = messageId
        this.scopeId = scopeId
        state = State.Preparing
        whenReady = { if (current == generation) speak(app, speech, current) }
        val existing = engine
        when {
            existing != null && engineReady -> whenReady?.also { whenReady = null }?.invoke()
            existing != null && !engineFailed -> Unit // Still starting: [whenReady] runs when it is up.
            else -> {
                engineReady = false
                engineFailed = false
                var created: TextToSpeech? = null
                // A late start-up callback from an engine already let go of by [close] does nothing.
                created = TextToSpeech(app) { status -> main.post { if (engine === created) engineStarted(status) } }
                engine = created
            }
        }
    }

    private fun engineStarted(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            engineReady = true
            whenReady?.also { whenReady = null }?.invoke()
        } else {
            engineFailed = true
            runCatching { engine?.shutdown() }
            engine = null
            if (whenReady != null) {
                whenReady = null
                finish()
                notice = Notice.NoEngine
            }
        }
    }

    private fun speak(context: Context, speech: ReadAloudText.Speech, current: Int) {
        val tts = engine ?: return finish()
        val locale = Locale.forLanguageTag(speech.language)
        val listed = runCatching { tts.voices.orEmpty() }.getOrDefault(emptySet())
        if (listed.isEmpty()) {
            // An engine that lists no voices still answers for its languages, as long as the voice it settles on,
            // when it says which one, is on the device.
            val usable = tts.setLanguage(locale) >= TextToSpeech.LANG_AVAILABLE &&
                settledOnDevice(runCatching { tts.voice }.getOrNull()?.let(::about))
            if (usable) play(context, speech, current, tts, locale, emptyList(), 0) else noVoice(context, speech, tts, locale)
            return
        }
        // Only network or not-yet-downloaded voices leave the list empty: setLanguage would let the engine pick one of them.
        attempt(context, speech, current, tts, locale, rank(listed, locale, ::about), 0)
    }

    /** Reads with the first voice of [ranked] from [from] on that the engine accepts; none left shows the notice. */
    private fun attempt(context: Context, speech: ReadAloudText.Speech, current: Int, tts: TextToSpeech, locale: Locale, ranked: List<Voice>, from: Int) {
        var index = from
        while (index < ranked.size && tts.setVoice(ranked[index]) != TextToSpeech.SUCCESS) index++
        if (index >= ranked.size) return noVoice(context, speech, tts, locale)
        play(context, speech, current, tts, locale, ranked, index)
    }

    private fun noVoice(context: Context, speech: ReadAloudText.Speech, tts: TextToSpeech, locale: Locale) {
        val missing = runCatching { tts.isLanguageAvailable(locale) }.getOrDefault(TextToSpeech.LANG_NOT_SUPPORTED)
        finish()
        notice = Notice.NoVoice(speech.language, canInstall = missing == TextToSpeech.LANG_MISSING_DATA || installIntentResolves(context))
    }

    /**
     * Speaks the reply with the voice at [attempt] in [ranked] (or the engine's own, when [ranked] is empty). An engine
     * can accept a voice whose data is not on the device, finish without an error and produce no audio (Samsung's
     * Taiwan and Hong Kong voices, #7778), so a read that ends having delivered no audio moves on to the next voice.
     */
    private fun play(context: Context, speech: ReadAloudText.Speech, current: Int, tts: TextToSpeech, locale: Locale, ranked: List<Voice>, attempt: Int) {
        if (focus == null) {
            if (!takeAudio(context)) {
                finish()
                notice = Notice.Failed
                return
            }
            tts.setAudioAttributes(attributes)
        }
        val id = "read-aloud:$current:$attempt:"
        val last = "${id}end"
        var heard = false // Main thread only.
        tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) = Unit
            // Audio chunks, not onBeginSynthesis: an engine that has no data still begins, then produces nothing.
            override fun onAudioAvailable(utteranceId: String?, audio: ByteArray?) {
                if (utteranceId?.startsWith(id) == true && audio != null && audio.isNotEmpty()) main.post { heard = true }
            }
            override fun onDone(utteranceId: String?) {
                if (utteranceId != last) return
                main.post {
                    if (current != generation) return@post
                    if (heard) finish() else attempt(context, speech, current, tts, locale, ranked, attempt + 1)
                }
            }
            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) = onError(utteranceId, TextToSpeech.ERROR)
            override fun onError(utteranceId: String?, errorCode: Int) {
                if (utteranceId?.startsWith(id) == true) main.post {
                    if (current == generation) { finish(); notice = Notice.Failed }
                }
            }
        })
        var queued = true
        speech.chunks.forEachIndexed { index, chunk ->
            val mode = if (index == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
            queued = queued && tts.speak(chunk, mode, Bundle(), "$id$index") == TextToSpeech.SUCCESS
            // A short breath between pieces, as iOS's postUtteranceDelay of 0.15 s.
            val pause = if (index == speech.chunks.lastIndex) last else "$id$index:pause"
            queued = queued && tts.playSilentUtterance(150, TextToSpeech.QUEUE_ADD, pause) == TextToSpeech.SUCCESS
        }
        if (!queued) {
            stop()
            notice = Notice.Failed
            return
        }
        state = State.Speaking
    }

    fun stop() {
        generation++
        whenReady = null
        if (state != State.Idle) runCatching { engine?.stop() }
        finish()
    }

    /** Stops only when the reading belongs to this chat, as it closes. */
    fun stop(inScope: String) {
        if (scopeId == inScope) stop()
    }

    /** As a chat closes: stops its reading and, when nothing else is being read, lets go of the engine. */
    fun close(inScope: String) {
        stop(inScope)
        if (state == State.Idle && whenReady == null) {
            runCatching { engine?.shutdown() }
            engine = null
            engineReady = false
            engineFailed = false
        }
    }

    private fun finish() {
        state = State.Idle
        messageId = null
        scopeId = null
        releaseAudio()
    }

    /** Opens the engine's own screen for adding voices, or the system's text-to-speech settings. */
    fun openVoiceInstaller(context: Context) {
        val engineName = engine?.defaultEngine
        val install = Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .apply { if (engineName != null) setPackage(engineName) }
        val settings = Intent("com.android.settings.TTS_SETTINGS").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        for (intent in listOf(install, settings)) {
            try {
                context.startActivity(intent)
                return
            } catch (_: ActivityNotFoundException) {
            } catch (_: SecurityException) {
            }
        }
    }

    private fun installIntentResolves(context: Context): Boolean =
        Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA).resolveActivity(context.packageManager) != null

    // Voices

    /** What [rank] needs to know about a voice, so the choice can be tested without an engine. */
    internal data class VoiceInfo(val locale: Locale, val onDevice: Boolean, val quality: Int, val latency: Int, val name: String = "")

    /** The voice a read uses: a listed on-device one, the engine's own pick when it lists none, or none at all. */
    internal sealed interface VoiceChoice<out T> {
        data class Listed<T>(val voice: T) : VoiceChoice<T>
        data object EngineDefault : VoiceChoice<Nothing>
        data object None : VoiceChoice<Nothing>
    }

    private fun about(voice: Voice) = VoiceInfo(
        voice.locale,
        onDevice = !voice.isNetworkConnectionRequired && TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in voice.features.orEmpty(),
        quality = voice.quality,
        latency = voice.latency,
        name = voice.name,
    )

    /**
     * The voice a read tries first: [rank]'s first, or the engine's own pick when it lists no voices. When the engine
     * lists voices but none qualifies, nothing is read, since the engine's default could be one of the others.
     */
    internal fun <T> choose(voices: Collection<T>, locale: Locale, about: (T) -> VoiceInfo): VoiceChoice<T> {
        if (voices.isEmpty()) return VoiceChoice.EngineDefault
        return rank(voices, locale, about).firstOrNull()?.let { VoiceChoice.Listed(it) } ?: VoiceChoice.None
    }

    /**
     * The installed voices for the language, best first: those of the reply's region, then the same language in
     * another region (a zh-CN voice reads Traditional text too), each by quality, then latency, then name, so the
     * order never depends on the order the engine lists them in. Voices that need the network or are not downloaded
     * yet are left out.
     */
    internal fun <T> rank(voices: Collection<T>, locale: Locale, about: (T) -> VoiceInfo): List<T> {
        val language = sameLanguage(locale.language)
        val region = sameRegion(locale.country)
        return voices.map { it to about(it) }
            .filter { (_, info) -> info.onDevice && sameLanguage(info.locale.language) == language }
            .sortedWith(
                compareByDescending<Pair<T, VoiceInfo>> { sameRegion(it.second.locale.country) == region }
                    .thenByDescending { it.second.quality }
                    .thenBy { it.second.latency }
                    .thenBy { it.second.name },
            )
            .map { it.first }
    }

    /** Whether the engine's own pick may read: not when it says the voice needs the network or is not downloaded. */
    internal fun settledOnDevice(settled: VoiceInfo?): Boolean = settled?.onDevice != false

    /** The listed voice [choose] picks, if any. */
    internal fun voice(voices: Collection<Voice>, locale: Locale): Voice? =
        (choose(voices, locale, ::about) as? VoiceChoice.Listed)?.voice

    /** Engines name Mandarin `zh` or `cmn`, and three-letter codes for the rest. */
    private fun sameLanguage(code: String): String = when (code.lowercase(Locale.ROOT)) {
        "zh", "zho", "cmn" -> "zh"
        "ja", "jpn" -> "ja"
        "ko", "kor" -> "ko"
        "en", "eng" -> "en"
        else -> code.lowercase(Locale.ROOT)
    }

    private val regionOfIso3 by lazy {
        Locale.getISOCountries().associateBy { Locale.Builder().setRegion(it).build().isO3Country }
    }

    /** Engines write a region as two letters (`TW`) or three (`TWN`, Samsung's). */
    private fun sameRegion(code: String): String = code.uppercase(Locale.ROOT).let { regionOfIso3[it] ?: it }

    // Audio

    private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
        // A call, an alarm or another app taking the audio stops the reading; a short duck lets it play on.
        if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) main.post { stop() }
    }

    private val noisy by lazy { object : BroadcastReceiver() {
        // Headphones taken out stop it rather than play out loud; with no pause on Android, iOS's pause becomes a stop.
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) stop()
        }
    } }

    /** Spoken audio that lowers other apps' audio meanwhile; held only while reading. */
    private fun takeAudio(context: Context): Boolean {
        val manager = audio ?: (context.getSystemService(Context.AUDIO_SERVICE) as AudioManager).also { audio = it }
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(attributes)
            .setOnAudioFocusChangeListener(focusListener, main)
            .build()
        if (manager.requestAudioFocus(request) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false
        focus = request
        if (!noisyRegistered) {
            ContextCompat.registerReceiver(context, noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED)
            noisyRegistered = true
        }
        return true
    }

    private fun releaseAudio() {
        focus?.let { request -> audio?.abandonAudioFocusRequest(request) }
        focus = null
        if (noisyRegistered) {
            runCatching { appContext?.unregisterReceiver(noisy) }
            noisyRegistered = false
        }
    }
}
