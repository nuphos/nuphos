import autoprefixer from 'autoprefixer'
import tailwindcss from 'tailwindcss'

// React Flow 13 wraps its stylesheets in `@layer xyflow`. Tailwind 3 emits
// unlayered CSS, and unlayered rules always beat layered ones, so preflight's
// resets (borders, button backgrounds) would override React Flow's own rules.
// Unwrap the layer so its rules compete on specificity and order, as in 12.
const unlayerReactFlow = {
  postcssPlugin: 'unlayer-react-flow',
  AtRule: {
    layer(rule) {
      if (rule.params !== 'xyflow') return
      if (rule.nodes) rule.replaceWith(rule.nodes)
      else rule.remove()
    },
  },
}

export default {
  plugins: [tailwindcss(), autoprefixer(), unlayerReactFlow],
}
