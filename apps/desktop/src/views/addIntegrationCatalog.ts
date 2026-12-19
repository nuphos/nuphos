// The "Add connector" catalog's data: which connectors exist, their copy, and
// the search haystacks. Split from AddIntegrationModal so the component file
// stays inside the max-lines limit; category membership and order still come
// from CONNECTOR_CATEGORIES, the shared source of truth.

import { t } from '../i18n/index.ts'
import { CONNECTOR_CATEGORIES } from '../lib/connectorCategories.ts'

import type { ConnectorCategoryId } from '../lib/connectorCategories.ts'

// Every connector the "Add connector" marketplace can start. Cloud/
// observability/etc. keys map to BindAccountDialog providers; the source-control
// & PM keys (github/gitlab/linear/jira/grafana/sentry) map to their own OAuth
// dialogs — sentry is filed under Observability but is one of these, not a
// BindAccountDialog provider;
// the messaging keys open the workspace settings section that owns their
// install/pairing flows.
export type AddIntegrationKey =
  | 'aws'
  | 'gcp'
  | 'cloudflare'
  | 'linode'
  | 'hetzner'
  | 'tencent'
  | 'aliyun'
  | 'volcengine'
  | 'huawei'
  | 'azure'
  | 'zeabur'
  | 'onprem-k8s'
  | 'betterstack'
  | 'uptime-kuma'
  | 'grafana'
  | 'sentry'
  | 'posthog'
  | 'tailscale'
  | 'vanta'
  | 'secureframe'
  | 'sonarqube'
  | 'github'
  | 'gitlab'
  | 'linear'
  | 'jira'
  | 'asana'
  | 'trello'
  | 'plaud'
  | 'monid'
  | 'google-meet'
  | 'notion'
  | 'figma'
  | 'supabase'
  | 'vercel'
  | 'canva'
  | 'upstash'
  | 'resend'
  | 'instabox'
  | 'slack'
  | 'discord'
  | 'lark'
  | 'whatsapp'
  | 'mcp'

export type CatalogItem = {
  key: AddIntegrationKey
  name: string
  description: string
  haystack: string
}
export type CatalogCategory = { id: ConnectorCategoryId; title: string; items: CatalogItem[] }

// Name and blurb per connector. Which category each one lives in — and the
// order both this catalog and the sidebar render — comes from
// CONNECTOR_CATEGORIES, so the two surfaces can't file the same tool
// differently or call the same category by two names.
const ITEM_META: Record<AddIntegrationKey, { name: string; description: string }> = {
  aws: { name: 'AWS', description: t('EC2, S3, EKS, Lambda, IAM, CloudWatch.') },
  gcp: {
    name: 'Google Cloud / Firebase',
    description: t(
      'GKE, Compute, Cloud Run, IAM. Firebase projects, Hosting, Firestore, Auth and Remote Config through the same service account.',
    ),
  },
  cloudflare: { name: 'Cloudflare', description: t('DNS, Workers, R2, Pages, D1, KV.') },
  linode: { name: 'Linode', description: t('Akamai cloud compute instances.') },
  hetzner: { name: 'Hetzner Cloud', description: t('European VPS & dedicated servers.') },
  tencent: { name: 'Tencent Cloud', description: t('TKE clusters & CVM instances.') },
  aliyun: { name: 'Alibaba Cloud', description: t('ACK clusters & ECS instances.') },
  volcengine: { name: 'Volcengine', description: t('VKE clusters & ECS instances.') },
  huawei: { name: 'Huawei Cloud', description: t('CCE clusters & ECS instances.') },
  azure: { name: 'Microsoft Azure', description: t('AKS clusters & subscription resources.') },
  zeabur: { name: 'Zeabur', description: t('Zeabur projects & services.') },
  'onprem-k8s': {
    name: 'Kubernetes',
    description: t('Connect a Kubernetes cluster through an outbound-only tunnel.'),
  },
  betterstack: { name: 'Better Stack', description: t('Uptime & telemetry monitoring.') },
  'uptime-kuma': { name: 'Uptime Kuma', description: t('Self-hosted uptime monitoring.') },
  grafana: { name: 'Grafana', description: t('Dashboards, alerts & datasources.') },
  sentry: { name: 'Sentry', description: t('Error tracking.') },
  posthog: { name: 'PostHog', description: t('Product analytics & HogQL queries.') },
  upstash: { name: 'Upstash', description: t('Serverless Redis & Vector databases.') },
  tailscale: { name: 'Tailscale', description: t('Private WireGuard mesh network.') },
  vanta: { name: 'Vanta', description: t('Continuous compliance monitoring.') },
  secureframe: { name: 'Secureframe', description: t('Security & compliance automation.') },
  sonarqube: { name: 'SonarQube', description: t('Code quality & security analysis.') },
  github: { name: 'GitHub', description: t('Repositories, PRs & installations.') },
  gitlab: { name: 'GitLab', description: t('Repositories & merge requests.') },
  linear: { name: 'Linear', description: t('Issues & projects.') },
  jira: { name: 'Jira', description: t('Issues & projects.') },
  trello: { name: 'Trello', description: t('Boards, lists, cards and comments.') },
  asana: { name: 'Asana', description: t('Tasks & projects.') },
  plaud: { name: 'Plaud', description: t('Recordings, transcripts & summaries.') },
  monid: {
    name: 'Monid',
    description: t(
      'Web search, scraping, and data enrichment endpoints on your team’s included budget.',
    ),
  },
  'google-meet': {
    name: 'Google Meet',
    description: t('Join live Google Meet calls with your Bots and auto-join from your calendar.'),
  },
  notion: { name: 'Notion', description: t('Pages, databases & docs.') },
  figma: { name: 'Figma', description: t('Design files, frames & comments.') },
  supabase: { name: 'Supabase', description: t('Projects, tables, logs, SQL & Edge Functions.') },
  vercel: { name: 'Vercel', description: t('Projects, deployments, logs & domains.') },
  canva: { name: 'Canva', description: t('Designs, folders, assets & comments.') },
  resend: { name: 'Resend', description: t('Send transactional email.') },
  instabox: {
    name: 'instabox',
    description: t('Computers for your Bots and tasks, billed to your instabox account.'),
  },
  slack: { name: 'Slack', description: t('Chat with Nuphos from Slack channels.') },
  discord: { name: 'Discord', description: t('Mention Nuphos in Discord channels.') },
  lark: { name: 'Lark (Feishu)', description: t('Chat with Nuphos from Lark (Feishu) groups.') },
  whatsapp: { name: 'WhatsApp', description: t('Chat with Nuphos from your own WhatsApp.') },
  mcp: {
    name: t('Custom MCP server'),
    description: t('Any remote MCP server, selectable in a conversation’s connector menu.'),
  },
}

// Alternate names people type instead of the official one. These have to be
// listed rather than computed: no amount of fuzzy matching bridges "amazon" and
// "aws", which share no character sequence at all. Vendor and product aliases
// only — never a capability the connector does not actually have, or the
// catalog starts advertising things it can't do.
const ALIASES: Partial<Record<AddIntegrationKey, string>> = {
  aws: 'amazon amazon web services',
  gcp: 'google firebase',
  azure: 'microsoft msft',
  cloudflare: 'cf',
  tencent: '騰訊 腾讯 qcloud',
  aliyun: '阿里雲 阿里云 alibaba',
  volcengine: '火山引擎 bytedance 字節跳動',
  huawei: '華為雲 华为云 hw',
  'onprem-k8s': 'on-premise self-hosted air-gapped',
  betterstack: 'logtail',
  tailscale: 'vpn',
  vanta: 'soc2 soc 2',
  secureframe: 'soc2 soc 2',
  sonarqube: 'sonar',
  posthog: 'hogql product analytics',
  plaud: 'meeting notes recordings transcripts notepin',
  'google-meet': 'meet video call conference transcript calendar auto join recall',
  figma: 'design ui mockup prototype frames',
  supabase: 'postgres sql database',
  vercel: 'deploy hosting nextjs',
  canva: 'design graphics presentation social poster',
  github: 'git',
  gitlab: 'git',
  jira: 'atlassian',
  resend: 'smtp',
  trello: 'smtp',
  lark: '飛書 飞书',
  mcp: 'model context protocol remote',
}

export function isAddIntegrationKey(key: unknown): key is AddIntegrationKey {
  return typeof key === 'string' && Object.hasOwn(ITEM_META, key)
}

export const CATALOG: CatalogCategory[] = CONNECTOR_CATEGORIES.map((category) => ({
  id: category.id,
  title: category.label,
  items: category.catalog.filter(isAddIntegrationKey).map((key) => ({
    key,
    ...ITEM_META[key],
    // Everything a query is matched against, folded once at module load: the
    // category title is in here too, so "messaging" surfaces that whole group.
    haystack:
      `${ITEM_META[key].name} ${ITEM_META[key].description} ${key} ${category.label} ${ALIASES[key] ?? ''}`.toLowerCase(),
  })),
})).filter((category) => category.items.length > 0)
