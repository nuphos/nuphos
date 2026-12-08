import { defineRailway, github, project, service, volume } from 'railway/iac'
import { required } from './inputs.ts'

export default defineRailway(() => {
  const home = volume('runtime-home', { region: 'us-west2', sizeMB: 10240 })
  const runtime = service('runtime', {
    source: github(process.env.NUPHOS_GITHUB_REPO || 'nuphos/nuphos', {
      branch: process.env.NUPHOS_GITHUB_BRANCH || 'main',
      rootDirectory: 'deploy/railway/runtime',
    }),
    build: { builder: 'DOCKERFILE', dockerfilePath: 'Dockerfile' },
    replicas: { 'us-west2': 1 },
    deploy: { restartPolicyType: 'ALWAYS' },
    volumeMounts: { '/home/node': home },
    // The runtime joins the team as a computer; it listens on no port.
    env: {
      NUPHOS_API_URL: required('NUPHOS_API_URL'),
      NUPHOS_JOIN_TOKEN: required('NUPHOS_JOIN_TOKEN'),
      OPENAB_STREAM_EDIT_INTERVAL_MS: '300',
    },
  })
  return project('nuphos-runtime', { resources: [runtime, home] })
})
