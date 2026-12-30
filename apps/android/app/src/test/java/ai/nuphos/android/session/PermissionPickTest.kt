package ai.nuphos.android.session

import android.content.SharedPreferences
import ai.nuphos.android.model.PermissionMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.lang.reflect.Proxy

class PermissionPickTest {
    private val stored = mutableMapOf<String, String>()
    private val prefs = preferences(stored)

    @Test fun aPickStaysWithTheAccountThatMadeIt() {
        PermissionPick(prefs, "first").write(PermissionMode.Auto)

        assertNull(PermissionPick(prefs, "second").read())
        PermissionPick(prefs, "second").write(PermissionMode.Bypass)

        assertEquals(PermissionMode.Auto.raw, PermissionPick(prefs, "first").read())
        assertEquals(PermissionMode.Bypass.raw, PermissionPick(prefs, "second").read())
    }

    @Test fun theDevicePickOfAnEarlierVersionGoesToTheFirstAccountOnly() {
        stored[PermissionPick.DEVICE_KEY] = PermissionMode.Auto.raw

        assertEquals(PermissionMode.Auto.raw, PermissionPick(prefs, "first").read())
        assertEquals(PermissionMode.Auto.raw, PermissionPick(prefs, "first").read())
        assertNull(PermissionPick(prefs, "second").read())
    }

    /** Preferences over [values], with the string calls [PermissionPick] makes. */
    private fun preferences(values: MutableMap<String, String>): SharedPreferences {
        lateinit var editor: SharedPreferences.Editor
        editor = fake { name, args ->
            when (name) {
                "putString" -> { values[args[0] as String] = args[1] as String; editor }
                "remove" -> { values.remove(args[0] as String); editor }
                "apply" -> null
                else -> error(name)
            }
        }
        return fake { name, args ->
            when (name) {
                "getString" -> values[args[0] as String] ?: args[1]
                "edit" -> editor
                else -> error(name)
            }
        }
    }

    private inline fun <reified T> fake(crossinline call: (String, Array<Any?>) -> Any?): T =
        Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { _, method, args ->
            call(method.name, args ?: emptyArray())
        } as T
}
