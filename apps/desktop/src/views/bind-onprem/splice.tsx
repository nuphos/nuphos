import { Fragment } from 'react'

/** Splices nodes into a translated sentence in place of its `{name}` placeholders. */
export function splice(text: string, parts: Record<string, React.ReactNode>) {
  return text
    .split(/(\{\w+\})/)
    .map((seg, i) => (
      <Fragment key={i}>{parts[/^\{(\w+)\}$/.exec(seg)?.[1] ?? ''] ?? seg}</Fragment>
    ))
}
