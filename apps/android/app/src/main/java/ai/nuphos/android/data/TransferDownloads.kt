package ai.nuphos.android.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.Serializable
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.io.IOException
import java.io.OutputStream
import java.time.Instant
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

@Serializable
data class TransferDownloadGroup(val groupId: String, val expiresAt: String, val files: List<TransferDownloadFile>, val createdAt: String? = null) {
    fun readyFiles(expectedId: String, now: Instant = Instant.now()): List<TransferDownloadFile> {
        require(groupId == expectedId && Instant.parse(expiresAt).isAfter(now))
        require(files.size <= 20 && files.map { it.id }.distinct().size == files.size)
        require(files.all { it.id.isNotBlank() && it.fileName.isNotBlank() && it.fileName.length <= 512 })
        return files.filter { it.status == "ready" }
    }
}

@Serializable
data class TransferDownloadFile(
    val id: String,
    val fileName: String,
    val status: String,
    val contentType: String? = null,
    val downloadUrl: String? = null,
    val size: Long? = null,
) {
    val isImage: Boolean get() = if (contentType != null) contentType.lowercase() in setOf("image/png", "image/jpeg", "image/webp", "image/gif")
        else fileName.substringAfterLast('.', "").lowercase() in setOf("png", "jpg", "jpeg", "webp", "gif")
    val isVideo: Boolean get() = contentType?.lowercase()?.startsWith("video/")
        ?: (fileName.substringAfterLast('.', "").lowercase() in setOf("mp4", "mov", "m4v", "webm"))
    val safeName: String get() = fileName.substringAfterLast('/').substringAfterLast('\\')
        .filter { !it.isISOControl() }.trim().take(200).takeUnless { it.isBlank() || it == "." || it == ".." } ?: "attachment"
}

/** The server answered that the group's files are expired or removed, so reading it again can't bring them back. As iOS's `isGone`. */
internal val Throwable.isTransferGone: Boolean
    get() = (serverCode() ?: (this as? NuphosApi.Failure.Http)?.errorCode) in setOf("transfer_expired", "transfer_not_found")

/** Storage requests never use Http.client, bearer headers, cookies or redirects. */
class TransferDownloads(private val storage: Call.Factory = OkHttpClient.Builder()
    .followRedirects(false).followSslRedirects(false).build()) {
    companion object {
        const val MAX_BYTES = 104_857_600L
        @Serializable
        private data class Listing(val groups: List<TransferDownloadGroup> = emptyList())
        suspend fun list(token: String, teamId: String, sessionId: String): List<TransferDownloadGroup> {
            require(teamId.matches(Regex("[a-fA-F0-9]{24}")) && sessionId.matches(Regex("[A-Za-z0-9-]{1,128}")))
            val response = AgentChatApi.send("GET", "agent-sessions/$sessionId/teams/$teamId/file-transfers/downloads", token)
            val groups = Http.json.decodeFromString(Listing.serializer(), response).groups
            require(groups.size <= 200)
            return groups.distinctBy { it.groupId }.filter { group ->
                group.groupId.matches(Regex("[a-fA-F0-9]{24}")) &&
                    runCatching { group.readyFiles(group.groupId).isNotEmpty() }.getOrDefault(false)
            }
        }
        suspend fun group(token: String, teamId: String, groupId: String): TransferDownloadGroup {
            require(teamId.matches(Regex("[a-fA-F0-9]{24}")) && groupId.matches(Regex("[a-fA-F0-9]{24}")))
            return Http.json.decodeFromString(AgentChatApi.send("GET", "teams/$teamId/file-transfers/$groupId/download", token))
        }
        internal fun request(file: TransferDownloadFile): Request {
            val url = file.downloadUrl?.toHttpUrlOrNull()
            require(url != null && url.scheme == "https" && url.username.isEmpty() && url.password.isEmpty())
            require(file.size == null || file.size in 0..MAX_BYTES)
            return Request.Builder().url(url).get().build()
        }
    }

    /**
     * Up to [length] bytes of the file from [start], with a Range request, so a video's first frame needs only its
     * first bytes. A server that ignores Range answers with the whole file, read up to the same bytes. Empty past the end.
     * Blocking: for a media framework's own reading thread, never the main thread.
     */
    fun range(file: TransferDownloadFile, start: Long, length: Int, allowed: () -> Boolean = { true }): ByteArray {
        require(start >= 0 && length in 1..(1 shl 20))
        if (!allowed()) throw CancellationException("Attachment access changed")
        val request = request(file).newBuilder().header("Range", "bytes=$start-${start + length - 1}").build()
        storage.newCall(request).execute().use { response ->
            if (response.code == 416) return ByteArray(0)
            if (!response.isSuccessful) throw IOException("Attachment unavailable")
            response.body.byteStream().use { input ->
                if (response.code != 206) {
                    var skipped = 0L
                    while (skipped < start) {
                        if (!allowed()) throw CancellationException("Attachment access changed")
                        val step = input.skip(start - skipped)
                        if (step <= 0) { if (input.read() < 0) return ByteArray(0) else skipped++ } else skipped += step
                    }
                }
                val out = java.io.ByteArrayOutputStream(length)
                val buffer = ByteArray(8192)
                while (out.size() < length) {
                    if (!allowed()) throw CancellationException("Attachment access changed")
                    val read = input.read(buffer, 0, minOf(buffer.size, length - out.size()))
                    if (read < 0) break
                    out.write(buffer, 0, read)
                }
                return out.toByteArray()
            }
        }
    }

    suspend fun copy(file: TransferDownloadFile, output: OutputStream, allowed: () -> Boolean = { true }) {
        if (!allowed()) throw CancellationException("Attachment access changed")
        val request = request(file)
        suspendCancellableCoroutine<Unit> { continuation ->
            val call = storage.newCall(request)
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, error: IOException) {
                    if (continuation.isActive) continuation.resumeWithException(IOException("Couldn't download the file. Try again."))
                }
                override fun onResponse(call: Call, response: Response) {
                    try {
                        response.use {
                            if (!it.isSuccessful) throw IOException("Attachment unavailable")
                            val body = it.body
                            if (body.contentLength() > MAX_BYTES) throw IOException("Attachment too large")
                            var count = 0L
                            body.byteStream().use { input ->
                                val buffer = ByteArray(8192)
                                while (true) {
                                    if (!continuation.isActive || !allowed()) throw CancellationException("Attachment access changed")
                                    val read = input.read(buffer)
                                    if (read < 0) break
                                    count += read
                                    if (count > MAX_BYTES || (file.size != null && count > file.size)) throw IOException("Attachment size changed")
                                    output.write(buffer, 0, read)
                                }
                            }
                            if (file.size != null && count != file.size) throw IOException("Attachment size changed")
                            if (!allowed()) throw CancellationException("Attachment access changed")
                        }
                        if (continuation.isActive) continuation.resume(Unit)
                    } catch (error: Exception) {
                        if (continuation.isActive) continuation.resumeWithException(
                            if (error is CancellationException) error else IOException("Couldn't download the file. Try again."))
                    }
                }
            })
        }
    }
}
