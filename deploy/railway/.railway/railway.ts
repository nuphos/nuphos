import { readFileSync } from 'node:fs'
import { defineRailway, image, project, service, volume } from 'railway/iac'
import { required, optional, domain } from './inputs.ts'

// Same bootstrap as the Helm chart, except Mongo also listens on IPv6 for Railway's private network.
const bootstrap = (file: string, shell: string) => {
  const script = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
  return `${shell} -c '${script.replaceAll("'", "'\\''")}'`
}

export default defineRailway(() => {
  const apiDomain = domain('API_DOMAIN')
  const storageDomain = domain('STORAGE_DOMAIN')
  const mongoPassword = required('MONGO_PASSWORD')
  const storageSecret = required('STORAGE_SECRET')
  const mongoData = volume('mongo-data', { region: 'us-west2', sizeMB: 10240 })
  const storageData = volume('storage-data', { region: 'us-west2', sizeMB: 10240 })
  const mongo = service('mongo', {
    source: image('mongo:8.0.32'),
    start: bootstrap('mongo.sh', '/bin/bash'),
    replicas: { 'us-west2': 1 },
    deploy: { restartPolicyType: 'ALWAYS' },
    volumeMounts: { '/data': mongoData },
    env: {
      // Kernel 6.19+: let glibc own rseq so tcmalloc skips per-CPU caches (SERVER-121912).
      GLIBC_TUNABLES: 'glibc.pthread.rseq=1',
      // Stable replica identity across container replacement; clients use directConnection.
      NUPHOS_MONGO_HOST: 'localhost',
      MONGO_INITDB_ROOT_USERNAME: 'nuphos',
      MONGO_INITDB_ROOT_PASSWORD: mongoPassword,
    },
  })
  const storage = service('storage', {
    source: image('rustfs/rustfs:1.0.0'),
    start: bootstrap('storage.sh', '/bin/sh'),
    replicas: { 'us-west2': 1 },
    deploy: { restartPolicyType: 'ALWAYS' },
    healthcheck: '/health',
    domains: [{ domain: storageDomain, port: 9000 }],
    volumeMounts: { '/data': storageData },
    env: {
      PORT: '9000',
      RUSTFS_ADDRESS: '[::]:9000',
      // Railway volumes are root-owned; the agent remains non-root in its own project.
      RAILWAY_RUN_UID: '0',
      RUSTFS_ACCESS_KEY: 'nuphos',
      RUSTFS_SECRET_KEY: storageSecret,
      S3_ACCESS_KEY: 'nuphos',
      S3_SECRET_KEY: storageSecret,
      S3_ENDPOINT: 'http://127.0.0.1:9000',
      BUCKETS: 'nuphos-file-transfers nuphos-skills',
    },
  })
  const backend = service('backend', {
    source: image('ghcr.io/nuphos/backend:v0.213.1'),
    replicas: { 'us-west2': 1 },
    deploy: { restartPolicyType: 'ALWAYS' },
    healthcheck: '/health/ready',
    healthcheckTimeout: 300,
    domains: [{ domain: apiDomain, port: 3000 }],
    env: {
      NODE_ENV: 'production',
      PORT: '3000',
      // Requests reach this container from Railway's edge proxy, so the TCP peer
      // is that proxy. One appended hop is the assumption here and it should be
      // confirmed against the header the backend actually receives — see the
      // README. Override it in `.env` before planning if your plan disagrees.
      CLIENT_IP_SOURCE: optional('CLIENT_IP_SOURCE') ?? 'forwarded:1',
      MONGODB_URI: `mongodb://nuphos:${encodeURIComponent(mongoPassword)}@\${{mongo.RAILWAY_PRIVATE_DOMAIN}}:27017/nuphos?authSource=admin&replicaSet=rs0&directConnection=true`,
      MONGODB_DB: 'nuphos',
      NUPHOS_JWT_SECRET: required('JWT_SECRET'),
      NUPHOS_AUTH_BASE_URL: `https://${apiDomain}`,
      NUPHOS_BACKEND_URL: `https://${apiDomain}`,
      NUPHOS_PUBLIC_BACKEND_URL: `https://${apiDomain}`,
      // Optional: without a key, email sign-in is off and `nuphos-admin` issues codes.
      ...(optional('RESEND_API_KEY') && {
        RESEND_API_KEY: required('RESEND_API_KEY'),
        NUPHOS_EMAIL_FROM: required('NUPHOS_EMAIL_FROM'),
      }),
      // Optional: the team `nuphos-admin bootstrap` prints; it unlocks the self-host admin APIs.
      ...(optional('ATLAS_ADMIN_TEAM_ID') && {
        ATLAS_ADMIN_TEAM_ID: required('ATLAS_ADMIN_TEAM_ID'),
      }),
      // Optional: without a key, live voice calls in Desktop, iOS and Android are off.
      ...(optional('GEMINI_API_KEY') && { GEMINI_API_KEY: required('GEMINI_API_KEY') }),
      ...(optional('VOICE_CALL_MONTHLY_MINUTES') && {
        VOICE_CALL_MONTHLY_MINUTES: required('VOICE_CALL_MONTHLY_MINUTES'),
      }),
      // Optional: without a key, voice input in the mobile apps is off.
      ...(optional('OPENAI_API_KEY') && { OPENAI_API_KEY: required('OPENAI_API_KEY') }),
      // Optional: a service that decides who may use voice input; without it, every team may.
      ...(optional('NUPHOS_ENTITLEMENTS_URL') && {
        NUPHOS_ENTITLEMENTS_URL: required('NUPHOS_ENTITLEMENTS_URL'),
      }),
      // Optional: when Claude Code compacts, in tokens; 200000 when unset.
      ...(optional('CLAUDE_CODE_AUTO_COMPACT_WINDOW') && {
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: required('CLAUDE_CODE_AUTO_COMPACT_WINDOW'),
      }),
      // Optional: without any of these, remote desktops use the WebSocket stream only.
      ...(optional('WEBRTC_STUN_URLS') && { WEBRTC_STUN_URLS: required('WEBRTC_STUN_URLS') }),
      ...(optional('WEBRTC_TURN_URLS') && { WEBRTC_TURN_URLS: required('WEBRTC_TURN_URLS') }),
      ...(optional('WEBRTC_TURN_SECRET') && {
        WEBRTC_TURN_SECRET: required('WEBRTC_TURN_SECRET'),
      }),
      ...(optional('WEBRTC_TURN_TTL_SECONDS') && {
        WEBRTC_TURN_TTL_SECONDS: required('WEBRTC_TURN_TTL_SECONDS'),
      }),
      NUPHOS_FILE_TRANSFER_S3_BUCKET: 'nuphos-file-transfers',
      NUPHOS_FILE_TRANSFER_S3_REGION: 'us-east-1',
      NUPHOS_FILE_TRANSFER_S3_ENDPOINT: `https://${storageDomain}`,
      NUPHOS_FILE_TRANSFER_S3_ACCESS_KEY_ID: 'nuphos',
      NUPHOS_FILE_TRANSFER_S3_SECRET_ACCESS_KEY: storageSecret,
      ATLAS_SKILLS_BUCKET: 'nuphos-skills',
      ATLAS_SKILLS_S3_REGION: 'us-east-1',
      ATLAS_SKILLS_S3_ENDPOINT: `https://${storageDomain}`,
      ATLAS_SKILLS_S3_ACCESS_KEY_ID: 'nuphos',
      ATLAS_SKILLS_S3_SECRET_ACCESS_KEY: storageSecret,
    },
  })
  return project('nuphos-data', { resources: [mongo, storage, backend, mongoData, storageData] })
})
