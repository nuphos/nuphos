import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

const cancelled: [string, string][] = []
let authorize: (value: { state: string; authorizeUrl: string }) => void

mock.module('./atlas.ts', {
  namedExports: {
    startPlaudOAuth: () =>
      new Promise((resolve) => {
        authorize = resolve
      }),
    cancelPlaudOAuth: (teamId: string, state: string) => {
      cancelled.push([teamId, state])

      return Promise.resolve()
    },
  },
})

const { cancelAllPending, cancelPending, hasPending, startInstall } =
  await import('./plaud-install.ts')

for (const scope of ['team', 'all']) {
  test(`cancelling ${scope} during Plaud startup revokes the late state`, async (t) => {
    t.after(cancelAllPending)
    cancelled.length = 0
    const install = startInstall('one')

    if (scope === 'team') cancelPending('one')
    else cancelAllPending()

    authorize({ state: 'late', authorizeUrl: 'https://example.invalid/authorize' })
    await assert.rejects(install, (error: unknown) => {
      assert.deepEqual(cancelled, [['one', 'late']])
      assert.equal(hasPending('late'), false)

      return error instanceof Error && error.message === 'Plaud OAuth cancelled'
    })
  })
}
