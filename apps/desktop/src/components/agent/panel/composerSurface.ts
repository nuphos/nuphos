import clsx from 'clsx'

/** The composer's input surface: the box that holds the reply row, attachments, text and tools. */
export function composerSurfaceClass(hero: boolean, sidebar: boolean) {
  return clsx(
    'relative',
    // Both variants use an opaque input surface; compact keeps the in-conversation spacing.
    'surface-raised composer-surface bg-composer',
    hero
      ? 'rounded-[24px] px-5 pt-4 pb-3'
      : clsx(
          'px-3 pt-2.5 pb-2',
          // Docked, it reads as part of the same surface as the content card beside it, so
          // it takes that card's corner exactly: `rounded-lg`, and the plain round shape
          // too. `surface-raised` would otherwise curve it as a squircle, which at the same
          // radius starts bending further from the corner and reads as the larger of the
          // two. Page mode sits between that and the hero.
          sidebar ? 'rounded-lg [corner-shape:round]' : 'rounded-[14px]',
        ),
  )
}
