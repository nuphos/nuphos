package ai.nuphos.android.phone

import android.system.Os
import android.system.OsConstants
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * Starts the runtime process. The runtime speaks one JSON object per line: commands on stdin
 * (`start`, `reconnect`), state on stdout (`{"state":…,"connected":true}`).
 */
interface PhoneRuntimeHost {
    /** False when this build carries no runtime executables. */
    val available: Boolean

    /** Starts the process for [account]. Blocking; called off the main thread. */
    fun launch(account: PhoneAccount): PhoneRuntimeProcess
}

interface PhoneRuntimeProcess {
    /** Writes one line to the runtime. Returns false when the pipe is closed. Blocking. */
    fun send(line: String): Boolean

    /** Reads lines until the process closes its output. May block the calling thread. */
    suspend fun readLines(onLine: suspend (String) -> Unit)

    /** Closes stdin so the runtime ends its child processes and exits; forces it after [graceMillis]. Blocking. */
    fun stop(graceMillis: Long)
}

/** A build without the runtime executables (#6349). */
object UnavailablePhoneRuntimeHost : PhoneRuntimeHost {
    override val available = false
    override fun launch(account: PhoneAccount): PhoneRuntimeProcess = throw IOException("No runtime executables in this build")
}

/** How to start the runtime: [command] with only [environment] set, from [directory]. */
class PhoneRuntimeCommand(val command: List<String>, val directory: File, val environment: Map<String, String>)

/** Starts the [PhoneRuntimeCommand] that [prepare] returns for an account. Standard error is discarded. */
class ProcessPhoneRuntimeHost(
    private val isAvailable: () -> Boolean,
    private val prepare: (PhoneAccount) -> PhoneRuntimeCommand,
) : PhoneRuntimeHost {
    override val available get() = isAvailable()

    override fun launch(account: PhoneAccount): PhoneRuntimeProcess {
        val spec = prepare(account)
        spec.directory.mkdirs()
        val builder = ProcessBuilder(spec.command).directory(spec.directory)
            .redirectError(ProcessBuilder.Redirect.to(File("/dev/null")))
        builder.environment().clear()
        builder.environment().putAll(spec.environment)
        return SystemProcess(builder.start())
    }

    private class SystemProcess(private val process: Process) : PhoneRuntimeProcess {
        private val writer = process.outputStream.bufferedWriter()

        override fun send(line: String): Boolean = try {
            synchronized(writer) {
                writer.write(line)
                writer.newLine()
                writer.flush()
            }
            true
        } catch (_: IOException) {
            false
        }

        override suspend fun readLines(onLine: suspend (String) -> Unit) {
            process.inputStream.bufferedReader().useLines { lines -> for (line in lines) onLine(line) }
        }

        override fun stop(graceMillis: Long) {
            runCatching { synchronized(writer) { writer.close() } }
            if (process.waitFor(graceMillis, TimeUnit.MILLISECONDS)) return
            // Process.destroyForcibly() sends SIGTERM on Android. A runtime stuck past the grace period gets
            // SIGKILL so the next start can sweep any children it left.
            runCatching { process.javaClass.getDeclaredField("pid").apply { isAccessible = true }.getInt(process) }
                .onSuccess { pid -> runCatching { Os.kill(pid, OsConstants.SIGKILL) } }
            process.destroyForcibly()
        }
    }
}
