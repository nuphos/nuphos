package ai.nuphos.android.debug

import android.os.StrictMode

/**
 * Debug-only StrictMode: main-thread disk and network access, leaked SQLite cursors and closeables, and
 * activity leaks go to logcat (tag StrictMode). Nothing crashes or flashes, so device tests keep running.
 * Release and benchmark builds never call this; R8 removes it.
 */
object StrictModePolicy {
    fun install() {
        StrictMode.setThreadPolicy(
            StrictMode.ThreadPolicy.Builder()
                .detectDiskReads()
                .detectDiskWrites()
                .detectNetwork()
                .detectCustomSlowCalls()
                .detectResourceMismatches()
                .detectUnbufferedIo()
                .penaltyLog()
                .build()
        )
        StrictMode.setVmPolicy(
            StrictMode.VmPolicy.Builder()
                .detectActivityLeaks()
                .detectLeakedClosableObjects()
                .detectLeakedSqlLiteObjects()
                .detectLeakedRegistrationObjects()
                .detectContentUriWithoutPermission()
                .penaltyLog()
                .build()
        )
    }
}
