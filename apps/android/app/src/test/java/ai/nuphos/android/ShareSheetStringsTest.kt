package ai.nuphos.android

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Task Share sheet's copy in every locale, as iOS's ShareSessionSheet says it. */
class ShareSheetStringsTest {
    private val values = File(System.getProperty("nuphos.strings")!!)
    private val locales = values.parentFile!!.listFiles { dir -> dir.name == "values" || dir.name.startsWith("values-") }!!
        .filter { File(it, "strings_chat.xml").exists() }

    private fun string(dir: File, key: String) =
        Regex("<string name=\"$key\">([^<]*)</string>").find(File(dir, "strings_chat.xml").readText())?.groupValues?.get(1)

    @Test fun everyLocaleHasTheSheetCopy() {
        assertEquals(9, locales.size)
        for (dir in locales) {
            // "In this task", as iOS's section header; the old "In this agent" is gone.
            assertTrue("chat_share_in_this_task in ${dir.name}", !string(dir, "chat_share_in_this_task").isNullOrBlank())
            assertFalse("chat_share_in_this_agent in ${dir.name}", string(dir, "chat_share_in_this_agent") != null)
            // The role menu's accessibility label names the person and their role.
            val role = string(dir, "chat_share_role_for")!!
            assertTrue("chat_share_role_for in ${dir.name}: $role", "%1\$s" in role && "%2\$s" in role)
        }
    }
}
