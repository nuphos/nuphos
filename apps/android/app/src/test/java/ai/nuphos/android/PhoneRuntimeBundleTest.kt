package ai.nuphos.android

import ai.nuphos.android.phone.PhoneRuntimeBundle
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.file.Files
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PhoneRuntimeBundleTest {
    @get:Rule val temp = TemporaryFolder()

    private fun zip(vararg entries: Pair<String, String>) = ByteArrayOutputStream().also { bytes ->
        ZipOutputStream(bytes).use { out ->
            for ((name, text) in entries) {
                out.putNextEntry(ZipEntry(name))
                out.write(text.toByteArray())
                out.closeEntry()
            }
        }
    }.toByteArray()

    private fun nativeDir() = temp.newFolder("lib").also {
        File(it, "libnodeexec.so").writeText("node")
        File(it, "libc++_shared_so.so").writeText("libc++")
    }

    @Test
    fun unpacksTheBundleWithLibrariesAndCertificates() {
        val base = File(temp.root, "bundles")
        val dir = PhoneRuntimeBundle.unpack(
            ByteArrayInputStream(zip("phone.cjs" to "runtime", "rt/manifest.json" to "{}")),
            base, "1", nativeDir(),
        ) { listOf(byteArrayOf(1, 2, 3)) }
        assertEquals(File(base, "1"), dir)
        assertEquals("runtime", File(dir, "phone.cjs").readText())
        assertEquals("{}", File(dir, "rt/manifest.json").readText())
        val link = File(dir, "libs/libc++_shared.so").toPath()
        assertTrue(Files.isSymbolicLink(link))
        assertEquals("libc++", link.toFile().readText())
        assertFalse(File(dir, "libs/libnodeexec.so").exists())
        val pem = File(dir, "roots.pem").readText()
        assertTrue(pem.startsWith("-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----"))
    }

    @Test
    fun reusesTheSameInstallAndRemovesOlderOnes() {
        val base = File(temp.root, "bundles")
        val native = nativeDir()
        val first = PhoneRuntimeBundle.unpack(ByteArrayInputStream(zip("phone.cjs" to "one")), base, "1", native) { emptyList() }
        val again = PhoneRuntimeBundle.unpack(ByteArrayInputStream(zip("phone.cjs" to "changed")), base, "1", native) { emptyList() }
        assertEquals(first, again)
        assertEquals("one", File(again, "phone.cjs").readText())
        val updated = PhoneRuntimeBundle.unpack(ByteArrayInputStream(zip("phone.cjs" to "two")), base, "2", native) { emptyList() }
        assertEquals("two", File(updated, "phone.cjs").readText())
        assertEquals(listOf("2"), base.list()!!.toList())
    }

    @Test
    fun refusesAnEntryOutsideTheBundleAndLeavesNothingBehind() {
        val base = File(temp.root, "bundles")
        assertThrows(IllegalArgumentException::class.java) {
            PhoneRuntimeBundle.unpack(ByteArrayInputStream(zip("../escape" to "x")), base, "1", nativeDir()) { emptyList() }
        }
        assertFalse(File(temp.root, "escape").exists())
        assertTrue(base.list()!!.isEmpty())
    }
}
