import { mock } from 'node:test'

// This device's side of encryption: 'sealed-team' encrypts, every other team does not.
export function mockTeamKeys() {
  mock.module('../account-request.ts', {
    namedExports: { signedIn: async () => ({ signal: new AbortController().signal }) },
  })
  mock.module('../atlas/client.ts', {
    namedExports: {
      call: async (_method: string, url: string) => ({
        encryption: { state: url.includes('sealed-team') ? 'on' : 'off' },
      }),
    },
  })
  mock.module('../vault/team.ts', {
    namedExports: { teamKeys: async () => new Map([[1, Buffer.alloc(32, 0x11)]]) },
  })
}
