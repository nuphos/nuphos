package ai.nuphos.android.voice

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** One take at a time; cancellation invalidates permission and late network results. */
class VoiceInput(private val services: VoiceServices, private val scope: CoroutineScope, private val access: VoiceAccess, private val onText: (String) -> Boolean) {
    enum class Phase { Idle, Checking, Permission, Recording, Transcribing }
    var phase by mutableStateOf(Phase.Idle); private set
    var levels by mutableStateOf<List<Float>>(emptyList()); private set
    var seconds by mutableStateOf(0); private set
    var error by mutableStateOf<String?>(null)
    var pendingText by mutableStateOf<String?>(null); private set
    private var take: VoiceTake? = null
    private var job: Job? = null
    private var generation = 0
    val available get() = access.current()
    val active get() = phase != Phase.Idle
    private fun begin(next: Phase): Boolean {
        if (pendingText != null) { error = "Add or copy your retained transcript before recording again."; return false }
        if (active || !access.current()) return false
        error = null; phase = next
        return true
    }
    /** Explains a refusal instead of calling [allowed]; any other answer leaves the decision to the send request. */
    fun checkAccess(allowed: () -> Unit) {
        if (!begin(Phase.Checking)) return // Set synchronously so a double tap cannot check twice.
        val current = generation
        job = scope.launch {
            val refusal = try {
                services.transport.checkAccess(access.token, access.teamId)
                null
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { (e as? VoiceFailure)?.takeIf { it.refusesTeam } }
            if (current != generation) return@launch
            phase = Phase.Idle
            if (!access.current()) return@launch
            if (refusal != null) error = refusal.message else allowed()
        }
    }
    fun awaitingPermission() { begin(Phase.Permission) }
    fun retryText() {
        val words = pendingText ?: return
        if (!active && access.current() && runCatching { onText(words) }.getOrDefault(false)) {
            pendingText = null; error = null
        }
    }
    fun discardText() { pendingText = null; error = null }
    fun permissionResult(granted: Boolean) {
        if (phase != Phase.Permission) return
        if (!access.current()) { cancel(); return }
        if (!granted) { cancel(); error = "Allow microphone access for Nuphos in Android Settings to use voice input."; return }
        try {
            // The microphone takes the audio; a reply read aloud stops first.
            ai.nuphos.android.readaloud.ReadAloud.stop()
            val recording = services.newTake()
            take = recording
            recording.start()
            phase = Phase.Recording
            seconds = 0
            levels = emptyList()
            job = scope.launch {
                val startedAt = System.nanoTime()
                try {
                    while (true) {
                        levels = (levels + recording.level()).takeLast(100)
                        delay(60)
                        seconds = ((System.nanoTime() - startedAt) / 1_000_000_000).toInt()
                    }
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) { cancel(); error = "Recording interrupted or limit reached. Please try a shorter message." }
            }
        } catch (_: Exception) { cancel(); error = "Could not start recording. Check microphone access and try again." }
    }
    fun finish(thenSend: (() -> Unit)? = null) {
        if (phase != Phase.Recording) return
        if (!access.current()) { cancel(); return }
        val recording = take ?: return
        phase = Phase.Transcribing // Set synchronously so a double tap cannot upload twice.
        job?.cancel()
        val current = generation
        job = scope.launch {
            var file: File? = null
            try {
                file = recording.stop()
                val prompt = services.settings.prompt
                val reply = services.transport.transcribe(file, access.token, access.teamId, prompt)
                val words = if (reply.language == "chinese") withContext(Dispatchers.Default) {
                    services.chineseScript(reply.text)
                } else reply.text
                ensureActive()
                if (words.isBlank()) {
                    if (current == generation && access.current()) error = "No speech was detected. Your draft has not been sent."
                    return@launch
                }
                if (current == generation && access.current()) {
                    pendingText = words
                    if (!onText(words)) {
                        error = "Could not add the transcript to this draft. Nothing has been sent."
                        return@launch
                    }
                    pendingText = null
                    if (current == generation && access.current()) {
                        take = null
                        phase = Phase.Idle
                        thenSend?.invoke()
                    }
                }
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) {
                if (current == generation && access.current()) {
                    error = if (e is VoiceFailure) e.message else "Voice input failed. Check your connection and try again."
                    if (e is VoiceFailure && e.status == 401) access.unauthorized()
                }

            } finally {
                file?.delete()
                recording.cancel()
                if (current == generation && take === recording) { take = null; phase = Phase.Idle }
            }
        }
    }
    fun cancel() {
        generation++
        job?.cancel(); job = null
        take?.cancel(); take = null
        phase = Phase.Idle
        levels = emptyList()
    }
}
