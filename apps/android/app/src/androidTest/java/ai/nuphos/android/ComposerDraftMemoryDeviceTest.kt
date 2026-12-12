package ai.nuphos.android

import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.session.ComposerDrafts
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Text drafts live in memory only, like iOS (ComposerDrafts.swift); startup deletes the file earlier versions wrote. */
@RunWith(AndroidJUnit4::class)
class ComposerDraftMemoryDeviceTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    @Test fun theAppStartsWithoutTheSavedDraftFile() {
        val file = java.io.File(context.dataDir, "shared_prefs/${ComposerDrafts.LEGACY_PREFERENCES}.xml")
        assertFalse("Startup deletes drafts an earlier version saved", file.exists())
        assertTrue(context.getSharedPreferences(ComposerDrafts.LEGACY_PREFERENCES, Context.MODE_PRIVATE).all.isEmpty())
    }
}
