import { nativeImage } from 'electron'

import type { NativeImage, WebContents } from 'electron'

/** How long a page may take to load before a call returns it as it is. */
export const LOAD_TIMEOUT_MS = 20_000
/** The longest one call into a tab's page may run. */
const CALL_TIMEOUT_MS = 30_000

/**
 * `work` on a tab whose page runs at full speed meanwhile, as an on-screen page would. A hidden
 * or covered app window throttles the dock pages in it too, so it runs at full speed as well.
 */
export async function unthrottled<T>(contents: WebContents, work: () => Promise<T>): Promise<T> {
  const pages = [contents, contents.hostWebContents].filter((page): page is WebContents =>
    Boolean(page),
  )
  const throttled = pages.map((page) => page.getBackgroundThrottling())

  for (const page of pages) page.setBackgroundThrottling(false)
  try {
    return await work()
  } finally {
    pages.forEach((page, i) => {
      if (!page.isDestroyed()) page.setBackgroundThrottling(throttled[i] ?? true)
    })
  }
}

/**
 * A capture of a dock tab is see-through where its page paints nothing, as a webview is, and a
 * JPEG turns that black. Lays it on white, as a browser shows a page with no background.
 */
export function onWhite(image: NativeImage): NativeImage {
  const scaleFactor = image.getScaleFactors()[0] ?? 1
  const pixels = image.toBitmap({ scaleFactor })
  const width = Math.round(image.getSize().width * scaleFactor)

  // Premultiplied BGRA: white shows through a pixel as much as it is clear.
  for (let i = 0; i < pixels.length; i += 4) {
    const clear = 255 - (pixels[i + 3] ?? 255)

    for (let channel = i; channel < i + 4; channel++)
      pixels[channel] = (pixels[channel] ?? 0) + clear
  }

  return nativeImage.createFromBitmap(pixels, {
    width,
    height: pixels.length / 4 / width,
    scaleFactor,
  })
}

export function describe(contents: WebContents) {
  return {
    tab: contents.id,
    url: contents.getURL(),
    title: contents.getTitle(),
    loading: contents.isLoading(),
  }
}

/** Resolves once the page stops loading, or after the timeout either way. */
export function loaded(contents: WebContents): Promise<void> {
  if (!contents.isLoading()) return Promise.resolve()

  return new Promise((resolve) => {
    const timer = setTimeout(resolve, LOAD_TIMEOUT_MS)

    contents.once('did-stop-loading', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/**
 * `work` on a tab, failed instead once the tab closes or crashes, `ms` pass, or
 * (with `untilNavigation`) its page is replaced by a new document. Electron
 * never settles a call whose page goes away, so without this the call hangs.
 */
export function onPage<T>(
  contents: WebContents,
  work: Promise<T>,
  { untilNavigation = false, ms = CALL_TIMEOUT_MS } = {},
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const fail = (message: string) => {
      stop()
      reject(new Error(message))
    }
    // On commit, not start: a link to a file starts a navigation that becomes a download and
    // never replaces the page, so the script still finishes.
    const onNavigation = (_event: unknown, url: string) =>
      fail(
        `The tab navigated to ${url} before the script finished, so its result is lost. Run eval again on the new page.`,
      )
    const onGone = () => fail('The tab closed or crashed during the call.')
    const timer = setTimeout(
      () => fail(`The call did not finish within ${String(ms / 1000)}s.`),
      ms,
    )
    const stop = () => {
      clearTimeout(timer)
      contents.off('did-navigate', onNavigation)
      contents.off('destroyed', onGone)
      contents.off('render-process-gone', onGone)
    }

    if (untilNavigation) contents.on('did-navigate', onNavigation)
    contents.on('destroyed', onGone)
    contents.on('render-process-gone', onGone)
    work.finally(stop).then(resolve, reject)
  })
}
