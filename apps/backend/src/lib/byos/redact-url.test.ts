import { expect, test } from 'bun:test'

import { withoutUrlSecrets } from './redact-url'

// Run with: cd apps/backend && bun test src/lib/byos/redact-url.test.ts

test('drops user info, query and fragment, and keeps the rest of the URL', () => {
  expect(withoutUrlSecrets('https://user:pw@mcp.example.com/mcp')).toBe(
    'https://mcp.example.com/mcp',
  )
  expect(withoutUrlSecrets('https://mcp.example.com/mcp?token=t')).toBe(
    'https://mcp.example.com/mcp',
  )
  expect(withoutUrlSecrets('HTTP://kuma.example.com:3001/x#k')).toBe(
    'http://kuma.example.com:3001/x',
  )
})

test('leaves a plain URL, a non-URL and a non-web scheme exactly as they are', () => {
  for (const value of [
    'https://mcp.example.com/mcp',
    'https://mcp.example.com',
    'Docs MCP',
    'nuphos-sealed:abc',
    'ftp://user:pw@example.com/',
    'https://',
  ])
    expect(withoutUrlSecrets(value)).toBe(value)
})
