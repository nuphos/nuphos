package ai.nuphos.android.desktop

import android.view.KeyEvent

internal fun KeyEvent.desktopSpecialKeysym(): Int? = when (keyCode) {
    KeyEvent.KEYCODE_ESCAPE -> 0xff1b
    KeyEvent.KEYCODE_TAB -> 0xff09
    KeyEvent.KEYCODE_DEL -> 0xff08
    KeyEvent.KEYCODE_FORWARD_DEL -> 0xffff
    KeyEvent.KEYCODE_ENTER -> 0xff0d
    KeyEvent.KEYCODE_NUMPAD_ENTER -> 0xff8d
    KeyEvent.KEYCODE_DPAD_LEFT -> 0xff51
    KeyEvent.KEYCODE_DPAD_UP -> 0xff52
    KeyEvent.KEYCODE_DPAD_RIGHT -> 0xff53
    KeyEvent.KEYCODE_DPAD_DOWN -> 0xff54
    KeyEvent.KEYCODE_MOVE_HOME -> 0xff50
    KeyEvent.KEYCODE_MOVE_END -> 0xff57
    KeyEvent.KEYCODE_PAGE_UP -> 0xff55
    KeyEvent.KEYCODE_PAGE_DOWN -> 0xff56
    KeyEvent.KEYCODE_INSERT -> 0xff63
    in KeyEvent.KEYCODE_F1..KeyEvent.KEYCODE_F12 -> 0xffbe + keyCode - KeyEvent.KEYCODE_F1
    else -> null
}

internal fun KeyEvent.desktopKeysym(allowText: Boolean): Int? {
    desktopSpecialKeysym()?.let { return it }
    if (!allowText) return null
    val shortcut = isCtrlPressed || isAltPressed || isMetaPressed
    val code = if (shortcut) getUnicodeChar(0) else unicodeChar
    // Android marks dead keys with the high bit. The IME handles their composition.
    return code.takeIf { it in 32..Character.MAX_CODE_POINT }?.let(::unicodeKeysym)
}

internal fun KeyEvent.desktopModifiers(includeShift: Boolean): Set<Int> = buildSet {
    if (isCtrlPressed) add(0xffe3)
    if (isAltPressed) add(0xffe9)
    if (isMetaPressed) add(0xffeb)
    if (includeShift && isShiftPressed) add(0xffe1)
}

internal fun unicodeKeysym(code: Int): Int = if (code in 32..255) code else 0x01000000 or code
