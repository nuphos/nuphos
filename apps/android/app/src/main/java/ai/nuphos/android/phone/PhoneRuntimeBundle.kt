package ai.nuphos.android.phone

import android.content.Context
import java.io.File
import java.io.InputStream
import java.nio.file.Files
import java.security.KeyStore
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.zip.ZipInputStream

/**
 * The runtime the app ships for this phone (#6328): `assets/phone/bundle.zip` (apps/android/runtime/phone) and the
 * executables in the native library directory (#6349). Builds without them report the runtime as unavailable.
 */
class PhoneRuntimeBundle(context: Context) {
    private val app = context.applicationContext
    private val bundledDir = File(app.applicationInfo.nativeLibraryDir)

    private fun executableDir(): File? {
        if (File(bundledDir, NODE).canExecute()) return bundledDir
        // A split install can move the native libraries without restarting this process.
        val updated = app.packageManager.getApplicationInfo(app.packageName, 0).nativeLibraryDir
        return File(updated).takeIf { File(it, NODE).canExecute() }
    }

    val available: Boolean
        get() = executableDir() != null && runCatching { app.assets.open(ASSET).close() }.isSuccess

    /** The runtime started for [account]: Node runs `phone.cjs` from the unpacked bundle, in the account's own directory. */
    fun command(account: PhoneAccount): PhoneRuntimeCommand {
        val nativeDir = checkNotNull(executableDir()) { "The phone runtime executable is unavailable" }
        val bundle = install(nativeDir)
        val certificates = File(bundle, CERTIFICATES).path
        return PhoneRuntimeCommand(
            command = listOf(File(nativeDir, NODE).path, File(bundle, "phone.cjs").path),
            directory = accountDirectory(app, account),
            environment = mapOf(
                "HOME" to accountDirectory(app, account).path,
                "PATH" to "/system/bin",
                "SHELL" to "/system/bin/sh",
                "NATIVE_DIR" to nativeDir.path,
                "BUNDLE_DIR" to bundle.path,
                "LD_LIBRARY_PATH" to File(bundle, LIBRARIES).path,
                "TMPDIR" to app.cacheDir.path,
                "SSL_CERT_FILE" to certificates,
                "NODE_EXTRA_CA_CERTS" to certificates,
            ),
        )
    }

    /** Unpacks the bundle once per app install or update. */
    private fun install(nativeDir: File): File = synchronized(PhoneRuntimeBundle::class.java) {
        val updated = app.packageManager.getPackageInfo(app.packageName, 0).lastUpdateTime
        val stamp = "$updated-" + Integer.toHexString(nativeDir.path.hashCode())
        app.assets.open(ASSET).use { zip ->
            unpack(zip, File(app.noBackupFilesDir, "phone-bundles"), stamp, nativeDir, ::systemCertificates)
        }
    }

    companion object {
        const val ASSET = "phone/bundle.zip"
        const val NODE = "libnodeexec.so"
        const val LIBRARIES = "libs"
        const val CERTIFICATES = "roots.pem"

        /** Where the runtime keeps [account]'s state: its device id, agent sign-ins and workspace. */
        fun accountDirectory(context: Context, account: PhoneAccount) = accountDirectory(context, account.key)

        private fun accountDirectory(context: Context, key: String) =
            File(context.applicationContext.noBackupFilesDir, "phone/$key")

        /** Where the runtime keeps the device id it registers with (`phone.ts`). */
        fun deviceIdFile(context: Context, key: String) = File(accountDirectory(context, key), "device-id")

        /**
         * Unpacks [zip] into `base/stamp` and returns that directory, or returns it as it is when it already exists.
         * Older stamps are removed. Next to the bundle it writes [CERTIFICATES] from [certificates], and links each
         * library Android had to package under another name (`libX_so.so`) in [nativeDir] as `libX.so` in [LIBRARIES].
         */
        fun unpack(zip: InputStream, base: File, stamp: String, nativeDir: File, certificates: () -> List<ByteArray>): File {
            val target = File(base, stamp)
            if (target.isDirectory) return target
            base.mkdirs()
            val staged = Files.createTempDirectory(base.toPath(), "install-").toFile()
            try {
                val root = staged.canonicalFile.toPath()
                ZipInputStream(zip).use { entries ->
                    while (true) {
                        val entry = entries.nextEntry ?: break
                        if (entry.isDirectory) continue
                        val file = File(staged, entry.name).canonicalFile
                        require(file.toPath().startsWith(root) && file.toPath() != root) { "Unsafe bundle entry" }
                        file.parentFile!!.mkdirs()
                        file.outputStream().use { entries.copyTo(it) }
                    }
                }
                val libraries = File(staged, LIBRARIES).apply { mkdirs() }
                nativeDir.listFiles()?.filter { it.name.endsWith("_so.so") }?.forEach {
                    Files.createSymbolicLink(File(libraries, it.name.removeSuffix("_so.so") + ".so").toPath(), it.toPath())
                }
                val encoder = Base64.getMimeEncoder(64, byteArrayOf('\n'.code.toByte()))
                File(staged, CERTIFICATES).bufferedWriter().use { out ->
                    for (der in certificates()) {
                        out.appendLine("-----BEGIN CERTIFICATE-----")
                        out.appendLine(encoder.encodeToString(der))
                        out.appendLine("-----END CERTIFICATE-----")
                    }
                }
                check(staged.renameTo(target)) { "Could not install the runtime bundle" }
            } catch (e: Exception) {
                staged.deleteRecursively()
                throw e
            }
            base.listFiles()?.filter { it != target }?.forEach { it.deleteRecursively() }
            return target
        }

        /** The CAs Android trusts by default. User-added CAs are left out, as for apps that do not opt in to them. */
        private fun systemCertificates(): List<ByteArray> {
            val store = KeyStore.getInstance("AndroidCAStore").apply { load(null) }
            return store.aliases().toList().filter { it.startsWith("system:") }
                .mapNotNull { (store.getCertificate(it) as? X509Certificate)?.encoded }
        }
    }
}
