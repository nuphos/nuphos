package ai.nuphos.android.ui

import ai.nuphos.android.ThemeMode
import android.graphics.Color
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect

// The navigation bar scrims enableEdgeToEdge() uses by default.
private val LightScrim = Color.argb(0xe6, 0xff, 0xff, 0xff)
private val DarkScrim = Color.argb(0x80, 0x1b, 0x1b, 0x1b)

/**
 * Whether the theme chosen in Account is dark, with the system bar icons set to match: the choice may
 * differ from the system's night mode, which is all a plain enableEdgeToEdge() follows.
 */
@Composable
internal fun ComponentActivity.themedDarkMode(mode: ThemeMode): Boolean {
    val dark = when (mode) {
        ThemeMode.Light -> false
        ThemeMode.Dark -> true
        ThemeMode.System -> isSystemInDarkTheme()
    }
    LaunchedEffect(dark) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT) { dark },
            navigationBarStyle = SystemBarStyle.auto(LightScrim, DarkScrim) { dark },
        )
    }
    return dark
}
