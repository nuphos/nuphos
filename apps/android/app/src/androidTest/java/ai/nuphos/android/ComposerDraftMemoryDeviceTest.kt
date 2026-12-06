package ai.nuphos.android

import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.ComposerDraftPreferences
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Text drafts live in memory only, like iOS (ComposerDrafts.swift); the file earlier versions wrote is erased. */
@RunWith(AndroidJUnit4::class)
class ComposerDraftMemoryDeviceTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    @Test fun theAppStartsWithNoSavedDrafts() {
        val prefs = context.getSharedPreferences(ComposerDraftPreferences.NAME, Context.MODE_PRIVATE)
        assertTrue("Startup erases drafts an earlier version saved", prefs.all.isEmpty())
    }

    @Test fun clearRemovesDraftsAnEarlierVersionSaved() {
        // A dedicated fixture file, separate from the installed account and its drafts.
        val prefs = context.getSharedPreferences("draft-memory-fixture", Context.MODE_PRIVATE)
        prefs.edit().clear().commit()
        try {
            prefs.edit().putString("""["a","t","new",""]""", "old draft").putString("""["b","t","chat","one"]""", "other").commit()
            ComposerDraftPreferences(prefs).clear()
            assertTrue(prefs.all.isEmpty())
        } finally { prefs.edit().clear().commit() }
    }
}
