package ai.nuphos.android.ui.whatsnew

import ai.nuphos.android.R
import ai.nuphos.android.data.ChangelogEntry
import ai.nuphos.android.data.ChangelogFeed
import ai.nuphos.android.session.WhatsNew
import ai.nuphos.android.ui.components.NuphosButton
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.PageEmptyState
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
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The ink dot for something unread, the size the chat list uses. It has no words of its own. */
@Composable
internal fun UnreadDot(modifier: Modifier = Modifier) {
    Box(modifier.size(10.7.dp).clip(CircleShape).background(NuphosTheme.colors.textPrimary))
}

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
            else -> ArticleList(entries, WhatsNew.newCount(entries, seenBefore), stale = whatsNew.failed, onOpen)
        }
    }
}

@Composable
private fun ArticleList(entries: List<ChangelogEntry>, newCount: Int, stale: Boolean, onOpen: (ChangelogEntry) -> Unit) {
    val locale = LocalConfiguration.current.locales[0]
    val dates = remember(locale) { DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale) }
    val corner = 26.dp
    LazyColumn(
        Modifier.fillMaxSize().testTag("whats-new-list"),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        itemsIndexed(entries) { index, entry ->
            val top = if (index == 0) corner else 0.dp
            val bottom = if (index == entries.lastIndex) corner else 0.dp
            ArticleRow(entry, isNew = index < newCount, date = dates.format(entry.date),
                Modifier.widthIn(max = 600.dp).clip(RoundedCornerShape(top, top, bottom, bottom))) { onOpen(entry) }
        }
        if (stale) item {
            Text(stringResource(R.string.whats_new_stale), Modifier.fillMaxWidth().padding(16.dp).testTag("whats-new-stale"),
                color = NuphosTheme.colors.textTertiary, fontSize = 13.sp, textAlign = TextAlign.Center)
        }
    }
}

@Composable
private fun ArticleRow(entry: ChangelogEntry, isNew: Boolean, date: String, modifier: Modifier, onClick: () -> Unit) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val focused by source.collectIsFocusedAsState()
    val newLabel = stringResource(R.string.whats_new_item_new)
    // Two lines each, and more once the system text is large enough that two hold only a few words.
    val lines = if (LocalDensity.current.fontScale >= 1.5f) 6 else 2
    Row(
        modifier.fillMaxWidth()
            .background(if (pressed || focused) NuphosTheme.colors.sunken else MaterialTheme.colorScheme.surface)
            .clickable(source, indication = null, role = Role.Button, onClick = onClick)
            .heightIn(min = 48.dp).padding(start = 14.dp, end = 16.dp, top = 12.dp, bottom = 12.dp)
            .testTag("whats-new-row"),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(Modifier.padding(top = 5.dp).size(10.7.dp)) {
            if (isNew) UnreadDot(Modifier.semantics { contentDescription = newLabel }.testTag("whats-new-unread"))
        }
        Column(Modifier.weight(1f)) {
            Text(english(entry.title), style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold,
                color = NuphosTheme.colors.textPrimary, maxLines = lines, overflow = TextOverflow.Ellipsis)
            if (entry.summary.isNotBlank()) Text(english(entry.summary), Modifier.padding(top = 3.dp),
                style = MaterialTheme.typography.bodyMedium, color = NuphosTheme.colors.textSecondary,
                maxLines = lines, overflow = TextOverflow.Ellipsis)
            Text(date, Modifier.padding(top = 5.dp), style = MaterialTheme.typography.bodySmall, color = NuphosTheme.colors.textTertiary)
        }
    }
}

/** Articles are written in English, so a screen reader set to another language reads them as English. */
private fun english(text: String) = buildAnnotatedString {
    withStyle(SpanStyle(localeList = LocaleList("en"))) { append(text) }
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
            if (onOpenInBrowser != null) Box(
                Modifier.heightIn(min = 48.dp).clickable(remember { MutableInteractionSource() }, indication = null, role = Role.Button,
                    onClick = onOpenInBrowser).padding(horizontal = 16.dp),
                contentAlignment = Alignment.Center,
            ) { Text(stringResource(R.string.article_open_browser), style = MaterialTheme.typography.bodyLarge, color = NuphosTheme.colors.textLink) }
        }
    }
}

private enum class PageState { Loading, Shown, Failed }

/** One article from the website, without its header and footer. */
@Composable
internal fun ChangelogArticlePage(address: String, onBack: () -> Unit) {
    val uri = LocalUriHandler.current
    val locales = LocalConfiguration.current.locales
    val url = remember(address, locales) {
        ChangelogFeed.articleUrl(address, ChangelogFeed.sitePrefix(List(locales.size()) { locales[it] }))
    } ?: return
    val openInBrowser = { uri.openUri(address) }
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
        Box(Modifier.fillMaxSize()) {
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
