package ai.nuphos.android.data

import android.app.LocaleManager
import android.content.Context
import android.os.LocaleList

/**
 * The app's language, for the welcome screen and Account. Android keeps the choice (the same one as App languages
 * in system settings), applies it to the whole app and restarts the screen in it.
 */
object AppLanguage {
    /** [code] as [OnboardingLanguage.codes], the language's own [name], and the [tag] Android applies. */
    data class Option(val code: String, val name: String, val tag: String = code)

    /** The nine languages the app ships, as iOS `OnboardingLanguage.options`. */
    val options = listOf(
        Option("en", "English"), Option("zh-Hant", "繁體中文", "zh-TW"), Option("zh-Hans", "简体中文", "zh-CN"),
        Option("ja", "日本語"), Option("ko", "한국어"), Option("th", "ไทย"),
        Option("id", "Bahasa Indonesia"), Option("es", "Español"), Option("fr", "Français"),
    )

    /** The language picked for the app, or null when it follows the system. */
    fun picked(context: Context): Option? = manager(context).applicationLocales.takeIf { !it.isEmpty }?.let { option(it[0]) }

    /** Null follows the system again. */
    fun pick(context: Context, option: Option?) {
        manager(context).applicationLocales = option?.let { LocaleList.forLanguageTags(it.tag) } ?: LocaleList.getEmptyLocaleList()
    }

    fun option(locale: java.util.Locale): Option = OnboardingLanguage.code(locale).let { code -> options.first { it.code == code } }

    private fun manager(context: Context) = context.getSystemService(LocaleManager::class.java)
}
