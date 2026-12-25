import { parseMarkdownIntoBlocks } from 'streamdown'

export type MarkdownSegment = { table: boolean; text: string }

// A link or footnote definition can be used from any block, so such a message stays whole.
const DEFINITION = /^ {0,3}\[[^\]\n]+\]:/m

function isTable(block: string): boolean {
  const [header = '', delimiter = ''] = block.replace(/^\n+/, '').split('\n')

  if (!header.includes('|') || !delimiter.includes('|')) return false
  const cells = delimiter.trim().replace(/^\|/, '').replace(/\|$/, '').split('|')

  return cells.every((cell) => /^:?-+:?$/.test(cell.trim()))
}

/** Cuts Markdown into its top-level tables and the prose between them. */
export function splitAtTables(markdown: string): MarkdownSegment[] {
  const whole = [{ table: false, text: markdown }]

  if (!markdown.includes('|') || DEFINITION.test(markdown)) return whole
  const segments: MarkdownSegment[] = []
  let prose = ''

  const flush = () => {
    if (prose.trim()) segments.push({ table: false, text: prose.trim() })
    prose = ''
  }

  for (const block of parseMarkdownIntoBlocks(markdown)) {
    if (!isTable(block)) {
      prose += block
      continue
    }
    flush()
    segments.push({ table: true, text: block.trim() })
  }
  flush()

  return segments.some((segment) => segment.table) ? segments : whole
}
