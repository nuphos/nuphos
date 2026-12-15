# App Store screenshots

`published.txt` is the release source of truth: `<display type> <sha256> <url>` in App Store order.
The release workflow downloads and validates each image, replaces the screenshot sets, and
compares their names, order and checksums before submitting the version for review.

## Approved iPhone set — October 20, 2026

The approved light-appearance set uses the new Nuphos hero artwork, larger descriptions,
no top wordmark or eyebrow label, and a complete phone frame for the agent picker.
All four images are 1320 × 2868, opaque RGB PNGs. The existing iPad set remains unchanged.

| Image                                                                                                          | Message                                  |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| [01-workspace.png](https://cdn.zeabur.com/nuphos/app-store/ios/en-US/2026-10-20-light-v3/01-workspace.png)     | Your team. In your pocket.               |
| [02-keep-going.png](https://cdn.zeabur.com/nuphos/app-store/ios/en-US/2026-10-20-light-v3/02-keep-going.png)   | Away from your desk. Not from your work. |
| [03-together.png](https://cdn.zeabur.com/nuphos/app-store/ios/en-US/2026-10-20-light-v3/03-together.png)       | Great work. Made together.               |
| [04-your-agents.png](https://cdn.zeabur.com/nuphos/app-store/ios/en-US/2026-10-20-light-v3/04-your-agents.png) | Your agents. Your subscriptions.         |

[Contact sheet](https://cdn.zeabur.com/nuphos/app-store/ios/en-US/2026-10-20-light-v3/preview-light-v3.png) · [Source archive](https://cdn.zeabur.com/nuphos/app-store/ios/en-US/2026-10-20-light-v3/nuphos-ios-light-v3.zip)

The source archive contains the renderer, HTML UI port, assets, finished PNGs and validation
results. It requires Chromium, Node.js and Apple SF Pro Text (not redistributed; obtain from
https://developer.apple.com/fonts/ and pass `SF_FONT_DIR`). This set was rendered on Linux with
SF Pro Text and exported SF Symbols outlines. It has not received a new simulator pixel-diff
check; font rasterization and symbol weights may differ from the native app. Marketing callouts
sit outside the app UI. All conversation data is fictional.

## Apple Watch set — December 14, 2026

Four 422 × 514 opaque RGB PNGs for the Apple Watch Ultra display type, captured natively from a
watchOS simulator running the companion app's real views with fictional data. The watch UI
strings are currently Traditional Chinese only; all conversation content is fictional English.
The images are under `https://cdn.zeabur.com/nuphos/app-store/ios/en-US/watch-2026-12-14/`.

App Store Connect still asked for a Series 3 profile screenshot after the Ultra set, so the same four
scenes are also published as 312 × 390 opaque RGB PNGs for the Apple Watch Series 3 display type
under `https://cdn.zeabur.com/nuphos/app-store/ios/en-US/watch-series3-2026-12-14/`. watchOS 27 has no
Series 3 simulator, so these were captured on a Series 9 41mm simulator, scaled once and trimmed
by 3 px per side (solid background). Nothing else is resampled.

## Existing renderer and iPad set

The `compose.mjs`, `ui.js`, `data.js`, `symbols.swift`, `hero.mjs` and `faces/` files in this
directory remain the earlier dark-appearance renderer. They do not reproduce the new iPhone
set; use the dated source archive above for that set. The existing iPad images remain under
`https://cdn.zeabur.com/nuphos/app-store/ios/en-US/ipad/`, except the first one.

The first iPad image was re-rendered on November 11, 2026 with the headline and description of
the approved iPhone set ("Your team. In your pocket."), and lives under
`https://cdn.zeabur.com/nuphos/app-store/ios/en-US/ipad-2026-11-11/`. Its layout and app content
are unchanged.

`hero.mjs` captures the background from the shader hero that nuphos.ai had in October. The site
no longer has it, so `setup.sh` stops at that step. For the November 11 image the background
frame came from a local run of the October website; put such a frame at
`build/hero-ipad-<n>.png` and run the remaining `setup.sh` steps by hand.

On macOS with Google Chrome:

```sh
bash setup.sh
node compose.mjs ipad
```

For future revisions, upload images to a new dated CDN path and update `published.txt` together
with their SHA-256 hashes. Do not overwrite files referenced by an older release manifest.
Changing this manifest stages screenshots for a subsequent iOS release; it does not change an
already-live App Store version.
