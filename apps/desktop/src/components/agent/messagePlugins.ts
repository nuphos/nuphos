import { createCodePlugin } from '@streamdown/code'
import { math as mathPlugin } from '@streamdown/math'

import { messageCjkPlugin } from '../../lib/messageRemarkPlugins'

import { MermaidBlock } from './mermaid/MermaidBlock'
import { VisualizeBlock } from './visualize/VisualizeBlock'
import { VISUALIZE_LANGUAGES } from './visualize/visualizeSandbox'

export { messageRemarkPlugins } from '../../lib/messageRemarkPlugins'

const codePlugin = createCodePlugin({ themes: ['github-light', 'night-owl'] })
const mermaidRenderer = { language: 'mermaid', component: MermaidBlock }

export const basePlugins = {
  code: codePlugin,
  cjk: messageCjkPlugin,
  math: mathPlugin,
  renderers: [mermaidRenderer],
}

// A ```nuphos-visualize fence runs its HTML in a sandboxed frame; elsewhere it stays code.
export const visualizePlugins = {
  ...basePlugins,
  renderers: [mermaidRenderer, { language: VISUALIZE_LANGUAGES, component: VisualizeBlock }],
}
