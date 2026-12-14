import { afterEach, describe, expect, test } from 'bun:test'

import { boxConfig } from './box'

const NAMES = [
  ['NUPHOS_COMPUTER_DOWNLOAD_URL', 'NUPHOS_BOX_DOWNLOAD_URL'],
  ['COMPUTER_DEFAULT_VCPU_LIMIT', 'BOX_DEFAULT_VCPU_LIMIT'],
  ['COMPUTER_DEFAULT_MONTHLY_HOURS', 'BOX_DEFAULT_MONTHLY_HOURS'],
  ['COMPUTER_FREE_DELETE_AFTER_DAYS', 'BOX_FREE_DELETE_AFTER_DAYS'],
  ['COMPUTER_AUTO_UPDATE', 'BOX_AUTO_UPDATE'],
] as const
const KEYS = [...NAMES.flat(), 'BOX_DEV_DOWNLOAD_URL']
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]))

function setEnv(values: Record<string, string>) {
  for (const key of KEYS) delete process.env[key]
  Object.assign(process.env, values)
}

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
})

const read = () => {
  const { downloadUrl, defaultVcpuLimit, defaultMonthlyHours, freeDeleteAfterDays, autoUpdate } =
    boxConfig()

  return { downloadUrl, defaultVcpuLimit, defaultMonthlyHours, freeDeleteAfterDays, autoUpdate }
}

describe('computer settings', () => {
  const set = {
    downloadUrl: 'https://mirror.example',
    defaultVcpuLimit: 2,
    defaultMonthlyHours: 50,
    freeDeleteAfterDays: 7,
    autoUpdate: false,
  }
  const values = ['https://mirror.example', '2', '50', '7', 'false']

  test('are read under their COMPUTER_* names', () => {
    setEnv(Object.fromEntries(NAMES.map(([key], i) => [key, values[i]!])))

    expect(read()).toEqual(set)
  })

  test('are still read under their former BOX_* names', () => {
    setEnv(Object.fromEntries(NAMES.map(([, former], i) => [former, values[i]!])))

    expect(read()).toEqual(set)
    setEnv({ BOX_DEV_DOWNLOAD_URL: 'https://dev.example' })

    expect(read().downloadUrl).toBe('https://dev.example')
  })

  test('take the new name when both are set', () => {
    setEnv({
      ...Object.fromEntries(NAMES.map(([, former]) => [former, '1'])),
      ...Object.fromEntries(NAMES.map(([key], i) => [key, values[i]!])),
    })

    expect(read()).toEqual(set)
  })

  test('are unset when neither name is', () => {
    setEnv({})

    expect(read()).toEqual({
      downloadUrl: undefined,
      defaultVcpuLimit: undefined,
      defaultMonthlyHours: undefined,
      freeDeleteAfterDays: undefined,
      autoUpdate: true,
    })
  })

  test('refuse an out-of-range value under either name', () => {
    setEnv({ COMPUTER_FREE_DELETE_AFTER_DAYS: '31' })

    expect(() => boxConfig()).toThrow('COMPUTER_FREE_DELETE_AFTER_DAYS')
    setEnv({ BOX_FREE_DELETE_AFTER_DAYS: '31' })

    expect(() => boxConfig()).toThrow('BOX_FREE_DELETE_AFTER_DAYS')
  })
})
