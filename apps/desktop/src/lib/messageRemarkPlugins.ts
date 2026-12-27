import { cjk } from '@streamdown/cjk'
import { defaultRemarkPlugins } from 'streamdown'

import { remarkCodexDirectives } from './codexDirectives.ts'

import type { ComponentProps } from 'react'
import type { Streamdown } from 'streamdown'

type RemarkPlugin = NonNullable<ComponentProps<typeof Streamdown>['remarkPlugins']>[number]

// GFM and the CJK plugin each strike text between two single tildes, so
// `~/notes` or `~3 GB to~1 GB` loses its tildes to a line. Only `~~text~~`
// strikes through.
const withoutSingleTilde = (plugin: RemarkPlugin): RemarkPlugin => {
  if (Array.isArray(plugin)) return [plugin[0], { ...plugin[1], singleTilde: false }]

  return typeof plugin === 'function' ? [plugin, { singleTilde: false }] : plugin
}

// Streamdown's defaults (GFM), then Codex directives, which need GFM's nodes.
export const messageRemarkPlugins: RemarkPlugin[] = [
  ...Object.entries(defaultRemarkPlugins).map(([name, plugin]) =>
    name === 'gfm' ? withoutSingleTilde(plugin) : plugin,
  ),
  remarkCodexDirectives,
]

// The CJK plugin's remarkPluginsAfter carry its own strikethrough, which reads
// `singleTilde`; its link splitter there takes no options.
const cjkAfter = cjk.remarkPluginsAfter.map(withoutSingleTilde)

export const messageCjkPlugin = {
  ...cjk,
  remarkPluginsAfter: cjkAfter,
  remarkPlugins: [...cjk.remarkPluginsBefore, ...cjkAfter],
}
