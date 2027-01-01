package ai.nuphos.android.ui.whatsnew

import ai.nuphos.android.R
import ai.nuphos.android.data.ChangelogEntry
import ai.nuphos.android.data.ChangelogFeed
import ai.nuphos.android.session.WhatsNew
import ai.nuphos.android.ui.components.ArticleRow
import ai.nuphos.android.ui.components.GroupedNote
import ai.nuphos.android.ui.components.LocalNuphosSheetTopInset
import ai.nuphos.android.ui.components.NuphosButton
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosLinkButton
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.PageEmptyState
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.profile.PushedPage
import ai.nuphos.android.ui.theme.LocalDarkTheme
import ai.nuphos.android.ui.theme.NuphosTheme
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.view.ContextThemeWrapper
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Account › What's New: every changelog article, newest first. */
@Composable
internal fun WhatsNewPage(whatsNew: WhatsNew, onBack: () -> Unit, onOpen: (ChangelogEntry) -> Unit) {
    // Articles stay marked for this visit, although showing the list already counts as seeing them.
    val seenBefore by rememberSaveable { mutableStateOf(whatsNew.seenSlug) }
    val scope = rememberCoroutineScope()
    val entries = whatsNew.entries
    LaunchedEffect(whatsNew) { whatsNew.refresh() }
    LaunchedEffect(whatsNew, entries) { whatsNew.markSeen() }
    PushedPage(stringResource(R.string.whats_new_title), onBack, titleTag = "whats-new-title") {
        when {
            entries == null && whatsNew.failed -> LoadError(stringResource(R.string.whats_new_error_title), "whats-new-error",
                onRetry = { scope.launch { whatsNew.refresh(force = true) } })
            entries == null -> Loading()
            entries.isEmpty() -> PageEmptyState(R.drawable.composer_lucide_sparkles, stringResource(R.string.whats_new_empty_title),
                stringResource(R.string.whats_new_empty_message), tag = "whats-new-empty")
            else -> ArticleList(entries, language = whatsNew.entriesPrefix.ifEmpty { "en" }, WhatsNew.newCount(entries, seenBefore),
                stale = whatsNew.failed, onOpen)
        }
    }
}

@Composable
private fun ArticleList(entries: List<ChangelogEntry>, language: String, newCount: Int, stale: Boolean, onOpen: (ChangelogEntry) -> Unit) {
    val locale = LocalConfiguration.current.locales[0]
    val dates = remember(locale) { DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale) }
    val newLabel = stringResource(R.string.whats_new_item_new)
    LazyColumn(
        Modifier.fillMaxSize().testTag("whats-new-list"),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = LocalNuphosSheetTopInset.current, bottom = 16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        itemsIndexed(entries) { index, entry ->
            ArticleRow(spoken(entry.title, language), spoken(entry.summary, language), dates.format(entry.date),
                unreadLabel = newLabel.takeIf { index < newCount }, first = index == 0, last = index == entries.lastIndex,
                onClick = { onOpen(entry) }, Modifier.widthIn(max = 600.dp).testTag("whats-new-row"))
        }
        if (stale) item { GroupedNote(stringResource(R.string.whats_new_stale), Modifier.testTag("whats-new-stale")) }
    }
}

/** Marked with the language of the feed, so a screen reader set to another one still reads it right. */
private fun spoken(text: String, language: String) = buildAnnotatedString {
    withStyle(SpanStyle(localeList = LocaleList(language))) { append(text) }
}

@Composable
private fun Loading() {
    val label = stringResource(R.string.whats_new_loading)
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        NuphosSpinner(Modifier.semantics { contentDescription = label }.testTag("whats-new-loading"))
    }
}

@Composable
private fun LoadError(title: String, tag: String, onRetry: () -> Unit, onOpenInBrowser: (() -> Unit)? = null) {
    PageEmptyState(R.drawable.task_circle_alert, title, stringResource(R.string.whats_new_error_message), tag = tag) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            NuphosButton(stringResource(R.string.try_again), onRetry, Modifier.testTag("$tag-retry"))
            if (onOpenInBrowser != null) NuphosLinkButton(stringResource(R.string.article_open_browser), onOpenInBrowser)
        }
    }
}

private enum class PageState { Loading, Shown, Failed }

/** One article from the website, without its header and footer. */
@Composable
internal fun ChangelogArticlePage(address: String, onBack: () -> Unit) {
    val uri = LocalUriHandler.current
    val locales = LocalConfiguration.current.locales
    val prefix = remember(locales) { ChangelogFeed.sitePrefix(locales) }
    val url = remember(address, prefix) { ChangelogFeed.articleUrl(address, prefix) } ?: return
    val openInBrowser: () -> Unit = {
        runCatching { uri.openUri(ChangelogFeed.articleUrl(address, prefix, embedded = false) ?: address) }
    }
    var attempt by remember { mutableIntStateOf(0) }
    var state by remember(attempt) { mutableStateOf(PageState.Loading) }
    LaunchedEffect(attempt) {
        delay(LOAD_TIMEOUT_MILLIS)
        if (state == PageState.Loading) state = PageState.Failed
    }
    PushedPage("", onBack, titleTag = "article-title", actions = {
        NuphosIconButton(openInBrowser, stringResource(R.string.article_open_browser), Modifier.testTag("article-open-browser")) { tint ->
            Image(painterResource(R.drawable.whats_new_lucide_external_link), null, Modifier.size(20.dp), colorFilter = ColorFilter.tint(tint))
        }
    }) {
        // The web view does not read the header's inset, so its container starts below the header.
        Box(Modifier.fillMaxSize().nuphosSheetTopInset()) {
            if (state == PageState.Failed) LoadError(stringResource(R.string.article_error_title), "article-error",
                onRetry = { attempt++ }, onOpenInBrowser = openInBrowser)
            else {
                key(attempt) {
                    ArticleWebView(url, onState = { state = it }, onExternal = { runCatching { uri.openUri(it) } })
                }
                if (state == PageState.Loading) Loading()
            }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled") // Our own site, which draws its articles with it; every other address leaves the app.
@Composable
private fun ArticleWebView(url: String, onState: (PageState) -> Unit, onExternal: (String) -> Unit) {
    val dark = LocalDarkTheme.current
    val canvas = NuphosTheme.colors.canvas.toArgb()
    AndroidView(
        modifier = Modifier.fillMaxSize().testTag("article-webview"),
        factory = { context ->
            WebView(themed(context, dark)).apply {
                // The page's own background, so nothing white shows before it loads.
                setBackgroundColor(canvas)
                settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = true
                    allowFileAccess = false
                    allowContentAccess = false
                    setGeolocationEnabled(false)
                }
                webViewClient = ArticleClient(onState, onExternal)
                loadUrl(url)
            }
        },
        onRelease = WebView::destroy,
    )
}

/**
 * The page asks the WebView for light or dark, and the WebView answers from its context's theme. The Account sheet is a
 * dialog with a theme of its own, so the app's is put back.
 */
private fun themed(context: Context, dark: Boolean): Context = ContextThemeWrapper(context,
    if (dark) android.R.style.Theme_Material_NoActionBar else android.R.style.Theme_Material_Light_NoActionBar)

private class ArticleClient(private val onState: (PageState) -> Unit, private val onExternal: (String) -> Unit) : WebViewClient() {
    private var failed = false

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        if (!request.isForMainFrame) return false
        val target = request.url.toString()
        val article = ChangelogFeed.articleUrl(target, null)
        when {
            article == null -> onExternal(target)
            article == target -> return false
            else -> view.loadUrl(article)
        }
        return true
    }

    override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) { failed = false }

    override fun onPageCommitVisible(view: WebView, url: String?) { if (!failed) onState(PageState.Shown) }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) fail()
    }

    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
        if (request.isForMainFrame) fail()
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        fail()
        return true
    }

    private fun fail() {
        failed = true
        onState(PageState.Failed)
    }
}

private const val LOAD_TIMEOUT_MILLIS = 12_000L
