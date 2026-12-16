import { cjk as cjkPlugin } from '@streamdown/cjk'
import { createCodePlugin } from '@streamdown/code'
import { math as mathPlugin } from '@streamdown/math'
import { defaultRemarkPlugins } from 'streamdown'

import { remarkCodexDirectives } from '../../lib/codexDirectives'

import { MermaidBlock } from './mermaid/MermaidBlock'
import { VisualizeBlock } from './visualize/VisualizeBlock'
import { VISUALIZE_LANGUAGES } from './visualize/visualizeSandbox'

// Streamdown's defaults (GFM), then Codex directives, which need GFM's nodes.
export const messageRemarkPlugins = [...Object.values(defaultRemarkPlugins), remarkCodexDirectives]

const codePlugin = createCodePlugin({ themes: ['github-light', 'night-owl'] })
const mermaidRenderer = { language: 'mermaid', component: MermaidBlock }

export const basePlugins = {
  code: codePlugin,
  cjk: cjkPlugin,
  math: mathPlugin,
  renderers: [mermaidRenderer],
}

// A ```nuphos-visualize fence runs its HTML in a sandboxed frame; elsewhere it stays code.
export const visualizePlugins = {
  ...basePlugins,
  renderers: [mermaidRenderer, { language: VISUALIZE_LANGUAGES, component: VisualizeBlock }],
}
