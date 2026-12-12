/**
 * The one z-index scale for everything that floats above the app (#5817).
 *
 * Tailwind exposes each layer as a `z-<name>` utility (`z-modal`,
 * `z-floating`, `z-step-up`, …; see tailwind.config.js), and code that sets a
 * z-index from script reads the number here. Do not write an arbitrary
 * `z-[…]` for an overlay: `layers.test.ts` fails CI on one.
 *
 * Within a layer, DOM order decides: every overlay portals to the end of
 * `<body>` when it opens, so a dialog opened from another dialog, or a menu
 * opened from a dialog, paints above the one it came from without needing a
 * higher number. Plain page content (sticky headers, the sidebar, full-page
 * settings) keeps the stock `z-0` … `z-50` utilities and stays below all of
 * these.
 *
 * Low to high:
 * - `screen`: full-window takeovers that are not dialogs (design play mode,
 *   the add-account sign-in, the dev preview). Dialogs open over them.
 * - `modal`: every dialog, its backdrop included. `Modal`, `AppAlertDialog`
 *   and Base UI `Dialog`s all share it, so whichever opened last is on top.
 *   Base UI's invisible outside-press backdrop (`[data-base-ui-inert]` in
 *   index.css) sits here too, so it covers what was open before it.
 * - `floating`: menus, selects, comboboxes, popovers, tooltips and preview
 *   cards. Above `modal`, so the ones a dialog opens are never hidden behind it.
 * - `lightbox`: a full-window image viewer, over the menu or dialog it was
 *   opened from.
 * - `stepUp`: the "Confirm it's you" two-factor prompt. A step-up can be
 *   asked for by any action, including one confirmed in a dialog, and the
 *   action waits on it, so it must be above every dialog, menu and lightbox.
 * - `toast`: notifications, readable over any dialog, the step-up prompt included.
 * - `drag`: the ghost that follows the pointer while dragging.
 * - `devtools`: the development palette, above everything.
 */
export const LAYERS = {
  screen: 900,
  modal: 1000,
  floating: 1100,
  lightbox: 1200,
  stepUp: 1500,
  toast: 2000,
  drag: 3000,
  devtools: 4000,
} as const

export type Layer = keyof typeof LAYERS

/** `stepUp` → `step-up`: the name of the layer's Tailwind utility after `z-`. */
export function layerUtility(layer: Layer): string {
  return layer.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)
}

/** The layers as Tailwind's `theme.zIndex` entries. */
export function tailwindZIndex(): Record<string, string> {
  return Object.fromEntries(
    (Object.keys(LAYERS) as Layer[]).map((layer) => [layerUtility(layer), String(LAYERS[layer])]),
  )
}
