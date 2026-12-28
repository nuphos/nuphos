import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { AgentProviderIcon } from './icons'

test('each Oh My Pi mark is filled by its own gradient', () => {
  const html = renderToStaticMarkup(
    <>
      <AgentProviderIcon provider="omp" />
      <AgentProviderIcon provider="omp" />
    </>,
  )
  const ids = [...html.matchAll(/<linearGradient id="([^"]+)"/g)].map((match) => match[1])
  const fills = [...html.matchAll(/fill="url\(#([^)]+)\)"/g)].map((match) => match[1])

  expect(new Set(ids).size).toBe(2)
  expect(fills).toEqual(ids)
})
