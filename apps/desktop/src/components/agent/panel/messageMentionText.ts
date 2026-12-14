import type { AgentMessageMention } from '../../../api/agent-types'

/** A fragment, so sanitizing keeps it and it never leaves the app. */
export const MENTION_HREF = '#mention:'
/** A chat's agent, told apart from a person's id in a mention link. */
export const AGENT_MENTION = 'agent:'

export function parseMentions(value: unknown): AgentMessageMention[] | undefined {
  if (!Array.isArray(value)) return undefined
  const mentions = value.flatMap((item: Partial<AgentMessageMention> | null) =>
    typeof item?.id === 'string' &&
    item.id &&
    typeof item.displayName === 'string' &&
    item.displayName
      ? [{ id: item.id, displayName: item.displayName }]
      : [],
  )

  return mentions.length > 0 ? mentions : undefined
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
const escapeLabel = (s: string) => s.replace(/[\\`*_[\]~<>]/g, String.raw`\$&`)

// A line that opens or closes a fenced code block, and its fence.
const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})/

/** Applies `link` to the prose of `text`, leaving fenced code blocks as written. */
export function outsideFences(text: string, link: (prose: string) => string): string {
  const out: string[] = []
  let prose: string[] = []
  let fence = ''
  const flush = () => {
    if (prose.length) out.push(link(prose.join('\n')))
    prose = []
  }

  for (const line of text.split('\n')) {
    const marker = FENCE_LINE.exec(line)?.[1] ?? ''

    if (fence) {
      out.push(line)
      // Closed by the same character, at least as long, and nothing after it.
      const closes =
        marker.startsWith(fence[0]) &&
        marker.length >= fence.length &&
        !line.trim().slice(marker.length).trim()

      if (closes) fence = ''
    } else if (marker) {
      flush()
      out.push(line)
      fence = marker
    } else prose.push(line)
  }
  flush()

  return out.join('\n')
}

/**
 * Turns each `@Name` the message mentions into a markdown link the transcript
 * renders as that person. Longer names first, so `@Mei Chen` beats `@Mei`.
 * Fenced code blocks keep their `@Name` as written: a link would change the code.
 */
export function linkMentions(text: string, mentions: AgentMessageMention[] | undefined): string {
  if (!mentions?.length || !text.includes('@')) return text
  const byName = new Map(mentions.map((mention) => [mention.displayName, mention.id]))
  const names = [...byName.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp)
  const pattern = new RegExp(String.raw`(?<![\w.@])@(${names.join('|')})(?![\w@])`, 'g')

  return outsideFences(text, (prose) =>
    prose.replace(pattern, (_, name: string) => {
      const label = escapeLabel(`@${name}`)
      const id = encodeURIComponent(byName.get(name) ?? '')

      return `[${label}](${MENTION_HREF}${id})`
    }),
  )
}
