package ai.nuphos.android.voice

import ai.nuphos.android.R
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.Words
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.contentOrNull
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.Response

interface WhisperTransport {
    /** Asks whether the team can use voice input; throws the [VoiceFailure] the server answers with. */
    suspend fun checkAccess(token: String, teamId: String) {}
    suspend fun transcribe(file: File, token: String, teamId: String, prompt: String): Transcript
}
data class Transcript(val text: String, val language: String?)

/** Messages are fixed client copy: never display a response body or echo credentials. */
class VoiceFailure(val status: Int, val code: String? = null) : IOException(when (status) {
    401 -> "Your sign-in has expired. Sign in again to use voice input."
    402 -> Words(R.string.shell_voice_subscription)
    403 -> if (code == "ai_consent_required") "Confirm your AI sharing choice before using voice input."
        else "Your account does not have access to voice input in this team."
    413 -> "The recording is too long to transcribe. Record a shorter message."
    429 -> Words(R.string.shell_voice_transcription_busy)
    503 -> when (code) {
        "voice_unavailable" -> Words(R.string.shell_voice_not_on_server)
        "transcription_quota_exhausted" -> Words(R.string.shell_voice_transcription_quota_exhausted)
        "transcription_busy" -> Words(R.string.shell_voice_transcription_busy)
        "transcription_timeout" -> Words(R.string.shell_voice_transcription_timeout)
        "transcription_unavailable" -> Words(R.string.shell_voice_transcription_unavailable)
        else -> "The recording couldn't be transcribed. Please try again."
    }
    else -> "Voice input failed. Check your connection and try again."
}) {
    /** The team or the server has no voice input, so a recording could never be transcribed. */
    val refusesTeam get() = status == 402 || (status == 503 && code == "voice_unavailable")
}

/** Nuphos owns the provider key; consent and account authentication stay on the normal client. */
class NuphosWhisperTransport(
    private val calls: Call.Factory = Http.client.newBuilder()
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .readTimeout(90, TimeUnit.SECONDS).writeTimeout(90, TimeUnit.SECONDS).callTimeout(90, TimeUnit.SECONDS).build(),
    private val baseUrl: String? = null,
) : WhisperTransport {
    override suspend fun checkAccess(token: String, teamId: String) {
        // A slow check must not hold up the microphone: the send request decides instead.
        withTimeoutOrNull(ACCESS_TIMEOUT_MS) { execute(request(token, teamId, "voice-transcriptions/access").build()) }
    }
    override suspend fun transcribe(file: File, token: String, teamId: String, prompt: String): Transcript {
        require(token.isNotBlank() && teamId.isNotBlank()) { "Choose a team and sign in to use voice input." }
        require(file.length() in 1..MAX_AUDIO_BYTES) { "The recording is empty or too large. Record a shorter message." }
        val multipart = MultipartBody.Builder().setType(MultipartBody.FORM)
        if (prompt.isNotBlank()) multipart.addFormDataPart("prompt", prompt.trim())
        multipart.addFormDataPart("file", "dictation.m4a", file.asRequestBody("audio/m4a".toMediaType()))
        val body = execute(request(token, teamId, "voice-transcriptions").post(multipart.build()).build())
        val reply = runCatching { Json.parseToJsonElement(body).jsonObject }.getOrNull()
        val text = reply?.get("text")?.jsonPrimitive?.contentOrNull ?: throw VoiceFailure(503)
        return Transcript(text.trim(), reply["language"]?.jsonPrimitive?.contentOrNull)
    }
    private fun request(token: String, teamId: String, path: String): Request.Builder {
        val url = (baseUrl ?: ai.nuphos.android.data.NuphosApi.baseUrl(token)).trimEnd('/').toHttpUrl().newBuilder()
            .addPathSegment("teams").addPathSegment(teamId).addPathSegments(path).build()
        return Request.Builder().url(url)
            .header("Authorization", "Bearer $token").header("x-atlas-client", Http.clientHeader())
            .header("Accept", "application/json")
    }
    private suspend fun execute(request: Request): String = suspendCancellableCoroutine { continuation ->
        val call = calls.newCall(request)
        continuation.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (continuation.isActive) continuation.resumeWith(Result.failure(VoiceFailure(0)))
            }
            override fun onResponse(call: Call, response: Response) {
                val result = runCatching {
                    response.use {
                        val source = it.body?.source() ?: throw VoiceFailure(503)
                        if (source.request(1_048_577)) throw VoiceFailure(503)
                        val body = source.readUtf8()
                        if (!it.isSuccessful) {
                            val code = runCatching { Json.parseToJsonElement(body).jsonObject["error"]?.jsonObject
                                ?.get("code")?.jsonPrimitive?.contentOrNull }.getOrNull()
                            throw VoiceFailure(it.code, code)
                        }
                        body
                    }
                }
                if (continuation.isActive) continuation.resumeWith(result)
            }
        })
    }
    companion object {
        const val MAX_AUDIO_BYTES = 25L * 1024 * 1024
        const val ACCESS_TIMEOUT_MS = 5_000L
    }
}
