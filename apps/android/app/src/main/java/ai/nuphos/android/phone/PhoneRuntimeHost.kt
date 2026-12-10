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

    /** Starts the process. Blocking; called off the main thread. */
    fun launch(): PhoneRuntimeProcess
}

interface PhoneRuntimeProcess {
    /** Writes one line to the runtime. Returns false when the pipe is closed. Blocking. */
    fun send(line: String): Boolean

    /** Reads lines until the process closes its output. May block the calling thread. */
    suspend fun readLines(onLine: suspend (String) -> Unit)

    /** Closes stdin so the runtime ends its child processes and exits; forces it after [graceMillis]. Blocking. */
    fun stop(graceMillis: Long)
}

/** Release builds ship no runtime executables yet; how they will be built and delivered is #6349. */
object UnavailablePhoneRuntimeHost : PhoneRuntimeHost {
    override val available = false
    override fun launch(): PhoneRuntimeProcess = throw IOException("No runtime executables in this build")
}

/** Runs [command] with only [environment] set, from [directory]. Standard error is discarded. */
class ProcessPhoneRuntimeHost(
    private val command: List<String>,
    private val directory: File,
    private val environment: Map<String, String>,
) : PhoneRuntimeHost {
    override val available get() = command.isNotEmpty() && File(command.first()).canExecute()

    override fun launch(): PhoneRuntimeProcess {
        directory.mkdirs()
        val builder = ProcessBuilder(command).directory(directory)
            .redirectError(ProcessBuilder.Redirect.to(File("/dev/null")))
        builder.environment().clear()
        builder.environment().putAll(environment)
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
