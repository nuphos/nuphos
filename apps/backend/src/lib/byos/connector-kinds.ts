// A leaf module: the team API's denial messages read it without loading routers.

export type CloudConnectorProvider =
  'aws' | 'gcp' | 'azure' | 'tencent' | 'aliyun' | 'volcengine' | 'huawei'

export type ConnectorKind = keyof typeof CONNECTOR_KIND_COLLECTIONS

/** Each kind manage_connector handles, by the team API collection it is served at. */
export const CONNECTOR_KIND_COLLECTIONS = {
  aws: 'aws-accounts',
  gcp: 'gcp-projects',
  azure: 'azure-accounts',
  tencent: 'tencent-accounts',
  aliyun: 'aliyun-accounts',
  volcengine: 'volcengine-accounts',
  huawei: 'huawei-accounts',
  betterstack: 'betterstack-integrations',
  'uptime-kuma': 'uptime-kuma-instances',
  'mcp-servers': 'mcp-servers',
  cloudflare: 'cloudflare-accounts',
  linode: 'linode-accounts',
  hetzner: 'hetzner-accounts',
  tailscale: 'tailscale-clients',
  vanta: 'vanta-integrations',
  secureframe: 'secureframe-integrations',
  resend: 'resend-integrations',
  monid: 'monid-integrations',
  grafana: 'grafana-instances',
  sonarqube: 'sonarqube-integrations',
  notion: 'notion-integrations',
  upstash: 'upstash-accounts',
  zeabur: 'zeabur-providers',
  onprem: 'onprem-clusters',
  github: 'github-installations',
  gitlab: 'gitlab-bindings',
  linear: 'linear-workspaces',
  jira: 'jira-sites',
  asana: 'asana-accounts',
  sentry: 'sentry-accounts',
  trello: 'trello-integrations',
  posthog: 'posthog-integrations',
  plaud: 'plaud-accounts',
  figma: 'figma-integrations',
  supabase: 'supabase-integrations',
  vercel: 'vercel-integrations',
  canva: 'canva-integrations',
} as const
