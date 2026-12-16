import { describe, expect, test } from 'bun:test'

import { monidUpstreamPath, rawRequestPath } from './proxy-path'

const RUN = '01JZ8Y3K4M5N6P7Q8R9S0T1V2W'

describe('monidUpstreamPath', () => {
  test('passes the allowed routes through unchanged', () => {
    for (const [method, path] of [
      ['POST', '/v1/discover'],
      ['POST', '/v1/discover/endpoints'],
      ['POST', '/v1/discover/categories'],
      ['POST', '/v1/discover/providers'],
      ['POST', '/v1/inspect'],
      ['GET', '/v1/endpoints'],
      ['POST', '/v1/run'],
      ['GET', '/v1/runs'],
      ['GET', `/v1/runs/${RUN}`],
      ['POST', `/v1/runs/${RUN}/stop`],
      ['post', '/v1/run'],
    ] as const) {
      expect(monidUpstreamPath(method, path)).toBe(path)
    }
  })

  test('refuses the rest of the API and the wrong methods', () => {
    for (const [method, path] of [
      ['GET', '/v1/resources'],
      ['POST', '/v1/resources'],
      ['GET', '/v1/wallet'],
      ['POST', '/v1/keys'],
      ['GET', '/v1/tenants'],
      ['POST', '/v1/webhooks'],
      ['GET', '/public/v1/endpoints'],
      ['GET', '/v1/run'],
      ['POST', '/v1/endpoints'],
      ['DELETE', `/v1/runs/${RUN}`],
      ['GET', `/v1/runs/${RUN}/stop`],
      ['GET', '/v1/runs/short'],
      ['POST', '/v1/discover/'],
      ['POST', '/v1/run/'],
      ['POST', 'v1/run'],
      ['POST', ''],
    ] as const) {
      expect(monidUpstreamPath(method, path)).toBeNull()
    }
  })

  test('refuses dot segments, escapes, backslashes, empty segments and control characters', () => {
    for (const path of [
      '/v1/discover/../resources',
      '/v1/discover/./endpoints',
      '/v1/discover/%2e%2e/resources',
      '/v1/discover/%2E%2E/resources',
      '/v1/discover/%2e%2e%2fresources',
      '/v1/discover/%2E%2E%2Fresources',
      '/v1/discover/.%2e/resources',
      '/v1/discover%2f..%2fresources',
      '/v1/discover%2Fendpoints',
      '/v1/discover%5c..%5cresources',
      '/v1/discover\\..\\resources',
      '/v1%2frun',
      '/v1/%72un',
      '/v1/run%00',
      '/v1//run',
      '//v1/run',
      '/v1/run\u0000',
      '/v1/run\n',
      '/v1/\trun',
      '/v1/run\u007f',
    ]) {
      expect(monidUpstreamPath('POST', path)).toBeNull()
    }
  })
})

describe('rawRequestPath', () => {
  test('keeps the path as sent, without its query', () => {
    expect(rawRequestPath('https://x/teams/t/monid/proxy/v1/discover/%2e%2e/a?q=1')).toBe(
      '/teams/t/monid/proxy/v1/discover/%2e%2e/a',
    )
    expect(rawRequestPath('https://x.test')).toBe('/')
    expect(rawRequestPath('https://x/a//b#f')).toBe('/a//b')
  })
})
