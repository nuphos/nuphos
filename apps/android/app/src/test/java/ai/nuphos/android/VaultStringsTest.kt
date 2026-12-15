package ai.nuphos.android

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Test

/** A Vault item row's "Shared with" line lists device names, as iOS's VaultView says it in every locale. */
class VaultStringsTest {
    private val values = File(System.getProperty("nuphos.strings")!!)

    // iOS Localizable.xcstrings "Shared with %@", with %@ written as %1$s.
    private val expected = mapOf(
        "values" to "Shared with %1\$s",
        "values-zh-rTW" to "共享給 %1\$s",
        "values-zh-rCN" to "共享给 %1\$s",
        "values-ja" to "共有先: %1\$s",
        "values-ko" to "공유 대상: %1\$s",
        "values-th" to "แชร์กับ %1\$s",
        "values-in" to "Dibagikan ke %1\$s",
        "values-es" to "Compartido con %1\$s",
        "values-fr" to "Partagé avec %1\$s",
    )

    private fun string(dir: File, key: String) =
        Regex("<string name=\"$key\">([^<]*)</string>").find(File(dir, "strings_vault.xml").readText())?.groupValues?.get(1)

    @Test fun sharedWithListsDeviceNamesInEveryLocale() {
        val locales = values.parentFile!!.listFiles { dir -> dir.name == "values" || dir.name.startsWith("values-") }!!
            .filter { File(it, "strings_vault.xml").exists() }
        assertEquals(expected.keys, locales.map { it.name }.toSet())
        for (dir in locales) {
            assertEquals("vault_shared_with in ${dir.name}", expected[dir.name], string(dir, "vault_shared_with"))
        }
    }
}
