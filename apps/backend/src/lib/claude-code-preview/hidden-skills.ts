import { CLUSTER_PROVIDERS } from '@/routes/agent/credential-prompt-selection'

// Claude Code lists every skill it loads on each model call. A provider's skill is
// listed only when the conversation selected a credential for that provider, so the
// runtime leaves the rest out of the session's plugin. The files stay on disk: a
// credential selected later names its skill's path in its setup hint, and the
// Kubernetes guidance names the cluster skills'.
const SKILL_PROVIDERS: Record<string, string[]> = {
  argocd: CLUSTER_PROVIDERS,
  fluxcd: CLUSTER_PROVIDERS,
  helm: CLUSTER_PROVIDERS,
  'k8s-monitoring': CLUSTER_PROVIDERS,
  kubectl: CLUSTER_PROVIDERS,
  loki: ['grafana', ...CLUSTER_PROVIDERS],
  'monitoring-workflow': ['grafana', 'betterstack', 'uptime-kuma', ...CLUSTER_PROVIDERS],
  'git-signing': ['github', 'gitlab'],
  aws: ['aws'],
  'aws-ec2-ssh': ['aws'],
  gcloud: ['gcp'],
  'gcp-compute-engine-ssh': ['gcp'],
  firebase: ['gcp'],
  linode: ['linode'],
  hetzner: ['hetzner'],
  tencent: ['tencent'],
  aliyun: ['aliyun'],
  volcengine: ['volcengine'],
  azure: ['azure'],
  huawei: ['huawei'],
  asana: ['asana'],
  betterstack: ['betterstack'],
  cloudflare: ['cloudflare'],
  gitlab: ['gitlab'],
  grafana: ['grafana'],
  jira: ['jira'],
  linear: ['linear'],
  figma: ['figma'],
  supabase: ['supabase'],
  vercel: ['vercel'],
  canva: ['canva'],
  notion: ['notion'],
  plaud: ['plaud'],
  posthog: ['posthog'],
  resend: ['resend'],
  secureframe: ['secureframe'],
  sentry: ['sentry'],
  sonarqube: ['sonarqube'],
  tailscale: ['tailscale'],
  'tailnet-ssh': ['tailscale'],
  trello: ['trello'],
  upstash: ['upstash'],
  vanta: ['vanta'],
  zeabur: ['zeabur'],
  'google-workspace': [
    'gmail',
    'google-drive',
    'google-calendar',
    'google-sheets',
    'google-docs',
    'google-slides',
  ],
  'microsoft-365': ['outlook', 'outlook-calendar', 'onedrive', 'microsoft-teams'],
  robinhood: ['robinhood'],
}

/** The provider skills a conversation with these selected credentials does not list. */
export function hiddenSkills(selected: { provider: string; id: string }[]): string[] {
  // A Personal Credential's id is its provider: github, linear, gmail, …
  const providers = new Set(selected.map((c) => (c.provider === 'personal' ? c.id : c.provider)))

  return Object.entries(SKILL_PROVIDERS)
    .filter(([, needs]) => !needs.some((provider) => providers.has(provider)))
    .map(([skill]) => skill)
}
