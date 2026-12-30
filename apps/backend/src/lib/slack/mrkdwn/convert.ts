import { Lexer, Tokenizer } from 'marked'

import { logEvent } from '@/lib/observability'
import { renderBlocks } from '@/lib/slack/mrkdwn/blocks'
import { escapeAll } from '@/lib/slack/mrkdwn/escape'

import type { Tokens } from 'marked'

// How many characters one message may have read while pairing `*`, `_` and `~`.
const PAIRING_LIMIT = 2_000_000

// A marker that can open emphasis, so its partner is looked for. An underscore
// inside a word (`snake_case`) never is.
const OPENER = /^(?:\*+[^\s*]|_+[^\s_]|~+[^\s~])/
const WORD_END = /[\p{L}\p{N}]$/u

// Pairs emphasis markers up to PAIRING_LIMIT; past it the whole message is sent
// as written, through the fallback in `toSlackMrkdwn`.
class BoundedTokenizer extends Tokenizer {
  private read = 0

  // Counted before looking, since what a pair encloses is read inside `find`.
  // A pair then costs only its own length; a lone marker, all the text after it.
  private pair<T extends Tokens.Generic>(
    src: string,
    prevChar: string,
    find: () => T | undefined,
  ): T | undefined {
    if (!OPENER.test(src) || (src.startsWith('_') && WORD_END.test(prevChar))) return find()
    if (this.read >= PAIRING_LIMIT) throw new Error('emphasis pairing limit reached')
    this.read += src.length
    const token = find()

    if (token) this.read -= src.length - token.raw.length

    return token
  }

  override emStrong(src: string, maskedSrc: string, prevChar = '') {
    if (src.startsWith('~')) return

    return this.pair(src, prevChar, () => super.emStrong(src, maskedSrc, prevChar))
  }

  override del(src: string, maskedSrc: string, prevChar = '') {
    if (!src.startsWith('~')) return

    return this.pair(src, prevChar, () => super.del(src, maskedSrc, prevChar))
  }
}

// Rewrites CommonMark — what the agent writes — into Slack mrkdwn, which is
// what `chat.postMessage` renders.
//
// The conversion runs off a real CommonMark token stream rather than a stack of
// delimiter regexes, because the things that have to be right are coupled:
// code delimiters are variable-length (backtick OR tilde, any run of 3+),
// backslash escapes decide whether `<@U…>` is a live mention or literal text,
// and entities inside a link destination must survive Slack escaping unchanged.
// A regex pipeline gets each of those individually and still loses on their
// combinations; the parser answers all of them once.
export function toSlackMrkdwn(markdown: string): string {
  if (typeof markdown !== 'string' || markdown.length === 0) return ''

  try {
    // Options replace marked's defaults, so GFM has to be named.
    return renderBlocks(Lexer.lex(markdown, { gfm: true, tokenizer: new BoundedTokenizer() }))
    // Fails CLOSED. The block renderer recurses per nesting level, so a crafted
    // depth can exhaust the stack — and returning the raw input there would
    // hand Slack the very markup the happy path exists to neutralize. Once the
    // parse has failed there is no way to tell a genuine mention from an
    // escaped or code-fenced one, so everything is escaped: the message still
    // arrives and reads fine, it just cannot notify anyone.
  } catch (err) {
    logEvent('warn', 'slack.mrkdwn.convert_failed', {
      length: markdown.length,
      error: err instanceof Error ? err.message : String(err),
    })

    return escapeAll(markdown)
  }
}
