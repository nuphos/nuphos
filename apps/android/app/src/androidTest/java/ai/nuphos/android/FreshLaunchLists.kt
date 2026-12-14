package ai.nuphos.android

import android.content.Context
import ai.nuphos.android.session.LaunchChats
import ai.nuphos.android.session.LaunchLists
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.io.FileNotFoundException
import org.junit.runner.Description
import org.junit.runner.notification.RunListener

/**
 * Every device test starts without the home lists or chat reads an earlier test left on the device
 * (#5221), as a fresh install would. A test that needs them writes its own before it launches.
 */
class FreshLaunchLists : RunListener() {
    override fun testStarted(description: Description) {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        LaunchChats.directory(context).deleteRecursively()
        // Fixtures that wrap the context keep the records in files of their own. Only a file that
        // holds a record is opened: opening one keeps it in memory past a later deleteSharedPreferences.
        // A pending apply() moves a file aside while it rewrites it. Such a file is already open, so it is
        // opened again as if it held a record.
        val names = File(context.applicationInfo.dataDir, "shared_prefs").listFiles().orEmpty()
            .filter {
                it.name.endsWith(".xml") &&
                    try { "name=\"${LaunchLists.KEY_PREFIX}" in it.readText() } catch (_: FileNotFoundException) { true }
            }
            .map { it.name.removeSuffix(".xml") } + "nuphos.launch-lists"
        names.toSet().forEach { name ->
            val prefs = context.getSharedPreferences(name, Context.MODE_PRIVATE)
            val records = prefs.all.keys.filter { it.startsWith(LaunchLists.KEY_PREFIX) }
            if (records.isNotEmpty()) prefs.edit().apply { records.forEach(::remove) }.commit()
        }
    }
}
