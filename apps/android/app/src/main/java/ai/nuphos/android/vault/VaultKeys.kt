package ai.nuphos.android.vault

import ai.nuphos.android.data.VaultDevice
import android.app.KeyguardManager
import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine

/**
 * This device's Vault identity: the id the backend gave it and its public key, which are not secret, and the
 * public key of every other device whose fingerprint was compared here, by device id.
 */
class VaultDeviceId(val deviceId: String, val publicKey: String, val trusted: Map<String, String> = emptyMap()) {
    /** [devices] with this one under the key it holds, and one whose key was not compared here as waiting. */
    fun compared(devices: List<VaultDevice>) = devices.map {
        when (it.id) {
            deviceId -> it.copy(publicKey = publicKey)
            else -> if (trusted[it.id] == it.publicKey) it else it.copy(state = "pending")
        }
    }

    /** The devices compared here that are no longer in [devices]: one that comes back has to be compared again. */
    fun gone(devices: List<VaultDevice>) = trusted.keys.filter { id -> devices.none { it.id == id } }

    companion object {
        private const val SEALED_LINES = 3

        /** Reads what [VaultKeys] keeps: id, public key, sealed private key, then "id key" of each trusted device. */
        fun parse(lines: List<String>) = VaultDeviceId(lines[0], lines[1],
            lines.drop(SEALED_LINES).map { it.split(' ') }.filter { it.size == 2 }.associate { it[0] to it[1] })

        /** [lines] with [publicKey] trusted for [deviceId], or the device dropped when it is null. */
        fun trust(lines: List<String>, deviceId: String, publicKey: String?): List<String> {
            // Both come from the backend: neither may start a line or a field of its own.
            require((deviceId + publicKey.orEmpty()).none { it.isWhitespace() })
            val kept = parse(lines).trusted - deviceId + listOfNotNull(publicKey?.let { deviceId to it })
            return lines.take(SEALED_LINES) + kept.map { "${it.key} ${it.value}" }
        }
    }
}

/**
 * Keeps this device's X25519 private key. The key is sealed under an AES key that lives in the Android
 * Keystore (this device only, never backed up, usable only after the person's biometric or device
 * credential), and the sealed bytes sit in the no-backup directory. There is no fallback: without a
 * secure lock screen and a Keystore, [available] is false and the Vault stays off.
 */
class VaultKeys(private val context: Context, userId: String) {
    private val alias = "nuphos.vault.$userId"
    private val file = File(context.noBackupFilesDir, "vault-device-${userId.filter { it.isLetterOrDigit() || it == '-' }}")

    private val teamsFile = File("${file.path}-teams")

    /** What this phone remembers of its teams' keys; [forget] drops it with the key they were wrapped for. */
    val teams = TeamKeyMemory(teamsFile)

    fun available() = context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true

    fun device(): VaultDeviceId? = runCatching { VaultDeviceId.parse(file.readLines()) }.getOrNull()

    /** Seals [privateKey] without storing it, so a failure comes before anything is added to the backend. */
    fun seal(privateKey: ByteArray): ByteArray {
        val key = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER).apply {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(true)
                .apply {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        setUserAuthenticationParameters(UNLOCK_SECONDS, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
                    } else {
                        @Suppress("DEPRECATION")
                        setUserAuthenticationValidityDurationSeconds(UNLOCK_SECONDS)
                    }
                }
                .build())
        }.generateKey()
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, key) }
        return cipher.iv + cipher.doFinal(privateKey)
    }

    fun store(deviceId: String, publicKey: String, sealed: ByteArray) {
        file.writeText("$deviceId\n$publicKey\n${VaultCrypto.b64(sealed)}\n")
    }

    /** Keeps [publicKey] as the one compared for [deviceId]; null forgets the device. */
    fun trust(deviceId: String, publicKey: String?) {
        // Written beside and moved over: this file holds the only copy of the private key.
        val next = File(file.path + ".new")
        next.writeText(VaultDeviceId.trust(file.readLines(), deviceId, publicKey).joinToString("\n", postfix = "\n"))
        check(next.renameTo(file))
    }

    /** The private key, after [authenticate] within the last [UNLOCK_SECONDS]; throws if that has lapsed. */
    fun privateKey(): ByteArray {
        val sealed = VaultCrypto.fromB64(file.readLines()[2])
        val cipher = Cipher.getInstance(CIPHER).apply {
            init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, sealed, 0, IV_BYTES))
        }
        return cipher.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES)
    }

    fun forget() {
        file.delete()
        teamsFile.delete()
        runCatching { KeyStore.getInstance(PROVIDER).apply { load(null) }.deleteEntry(alias) }
    }

    private fun secretKey() = KeyStore.getInstance(PROVIDER).apply { load(null) }.getKey(alias, null) as SecretKey

    companion object {
        private const val PROVIDER = "AndroidKeyStore"
        private const val CIPHER = "AES/GCM/NoPadding"
        private const val IV_BYTES = 12
        private const val UNLOCK_SECONDS = 30
        private const val ALLOWED = BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL

        /** Asks for the biometric or device credential; true once the person has passed it. */
        suspend fun authenticate(context: Context, title: String): Boolean = suspendCancellableCoroutine { done ->
            val signal = CancellationSignal()
            val callback = object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) { done.resume(true) }
                override fun onAuthenticationError(errorCode: Int, errString: CharSequence?) { done.resume(false) }
            }
            BiometricPrompt.Builder(context).setTitle(title)
                .apply {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) setAllowedAuthenticators(ALLOWED)
                    else @Suppress("DEPRECATION") setDeviceCredentialAllowed(true)
                }
                .build()
                .authenticate(signal, context.mainExecutor, callback)
            done.invokeOnCancellation { signal.cancel() }
        }
    }
}
