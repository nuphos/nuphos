import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

// The workspace-dock toggle is anchored to the window, not to a pane: it floats
// over the top-right corner whenever the dock is closed. Every surface that runs
// under it pads its right end by --dock-toggle-pad, and for a page that is the
// host toolbar's job (WorkspacePageToolbar passes it in headerClassName).
//
// Team Boards has no breadcrumb of its own — navPickerCrumbs draws no page
// picker for `team.boards` — and no list filter, so the host toolbar renders
// nothing at all unless a page occupies one of its slots. The first
// build drew the Reload and the board's own actions in a page-local header row
// instead, which then *was* the top row, unpadded: the toggle's panel glyph
// landed exactly on top of Reload, one button showing two icons (#6231).
//
// So any action control goes through the toolbar's right slot, right-aligned in
// that padded row; the back arrow and the name go through its left slot.

const DIR = import.meta.dirname

const RENDERS_ACTION_BUTTON = /<IconButton\b/
const USES_RIGHT_SLOT = /useToolbarSlot\(\s*'right'/

function offenders(sources: { file: string; src: string }[]): string[] {
  return sources
    .filter(({ src }) => RENDERS_ACTION_BUTTON.test(src) && !USES_RIGHT_SLOT.test(src))
    .map(({ file }) => file)
}

function boardSources(): { file: string; src: string }[] {
  return readdirSync(DIR)
    .filter((file) => file.endsWith('.tsx'))
    .map((file) => ({ file, src: readFileSync(join(DIR, file), 'utf8') }))
}

test('a Team Boards page puts its actions in the toolbar, clear of the dock toggle', () => {
  assert.deepEqual(
    offenders(boardSources()),
    [],
    'This page draws an IconButton without portalling into useToolbarSlot("right"). ' +
      "A page-local header row is the window's top row here, and the dock toggle " +
      'floats over its right end — the button would render under the toggle.',
  )
})

test('the guard reads the files it claims to, and spots the shape it claims to', () => {
  const sources = boardSources()

  assert.ok(
    sources.some(({ file }) => file === 'TeamBoardView.tsx'),
    'the board page is among the files read',
  )
  assert.ok(
    sources.some(({ src }) => RENDERS_ACTION_BUTTON.test(src)),
    'at least one page renders action buttons, or the guard watches nothing',
  )
  assert.deepEqual(
    offenders([
      { file: 'Good.tsx', src: "const slot = useToolbarSlot('right', isActive)\n<IconButton />" },
      { file: 'Bad.tsx', src: '<div className="ml-auto"><IconButton label="Reload" /></div>' },
      { file: 'LeftOnly.tsx', src: "useToolbarSlot('left', isActive)\n<IconButton />" },
      { file: 'NoButtons.tsx', src: '<div>just a frame</div>' },
    ]),
    ['Bad.tsx', 'LeftOnly.tsx'],
  )
})
