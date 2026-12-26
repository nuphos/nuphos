// The provider key shapes of the secretlint preset, for the scans that cannot await it. Each
// starts where the preset's does and has no upper length unless the shape can restart inside
// itself. Kinds are the preset rules' names.

import { arriving, atTokenStart, opened } from './token-start'

import type { TokenShape } from './token-start'

type Provider = [
  kind: string,
  /** What a key begins with, for one that is still arriving. */
  openings: string[],
  /** The characters it goes on with. */
  body: string,
  pattern: RegExp,
]

const ALNUM = '[A-Za-z0-9]'
const WORD = String.raw`\w`
const DASHED = String.raw`[\w-]`
const DOTTED = String.raw`[\w.-]`
const NPMRC_VALUE = String.raw`[^\s"'\\]`

const PROVIDERS: Provider[] = [
  ['npm', ['npm_'], WORD, /npm_\w{36,}/dg],
  ['sendgrid', ['SG.'], DOTTED, /SG\.[\w-]{16,128}\.[\w-]{16,128}/dg],
  [
    'slack-token',
    ['https://hooks.slack.com/services/'],
    '[A-Za-z0-9/.:]',
    /https:\/\/hooks\.slack\.com\/services\/T[a-z0-9]{1,40}\/B[a-z0-9]{1,40}\/[a-z0-9]{1,40}/dgi,
  ],
  [
    'shopify',
    ['shppa_', 'shpca_', 'shpat_', 'shpss_'],
    ALNUM,
    /shp(?:pa|ca|at|ss)_[A-Za-z0-9]{32,}/dg,
  ],
  ['linear', ['lin_api_'], WORD, /lin_api_\w{32,}/dg],
  ['huggingface', ['hf_'], ALNUM, /hf_[A-Za-z0-9]{34,}/dg],
  ['vercel', ['vcp_', 'vci_', 'vca_', 'vcr_', 'vck_'], ALNUM, /vc[piark]_[A-Za-z0-9]{20,}/dg],
  ['groq', ['gsk_'], ALNUM, /gsk_[A-Za-z0-9]{52,}/dg],
  ['gitlab', ['glpat-'], DASHED, /glpat-[\w-]{20,}/dg],
  ['docker', ['dckr_pat_'], DASHED, /dckr_pat_[\w-]{27,}/dg],
  ['figma', ['figd_'], DASHED, /figd_[\w-]{40,}/dg],
  ['grafana', ['glc_'], '[A-Za-z0-9+/=]', /glc_[A-Za-z0-9+/]{32,}={0,2}/dg],
  ['grafana', ['glsa_'], WORD, /glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8,}/dg],
  [
    'stripe',
    ['sk_live_', 'sk_test_', 'rk_live_', 'rk_test_'],
    ALNUM,
    /[rs]k_(?:live|test)_[A-Za-z0-9]{24,}/dg,
  ],
  ['1password', ['ops_ey'], '[A-Za-z0-9+/=]', /ops_ey[A-Za-z0-9+/]{98,}={0,2}/dg],
  ['cloudflare', ['cfk_', 'cfut_', 'cfat_'], ALNUM, /cf(?:k|ut|at)_[A-Za-z0-9]{48,}/dg],
  ['databricks', ['dapi'], '[A-Fa-f0-9-]', /dapi[A-Fa-f0-9]{32,}(?:-\d)?/dg],
  ['hashicorp-vault', ['hvs.', 'hvr.'], DASHED, /hv[rs]\.[\w-]{90,}/dg],
  ['hashicorp-vault', ['hvb.'], DASHED, /hvb\.[\w-]{138,}/dg],
  ['notion', ['ntn_'], ALNUM, /ntn_\d{11}[A-Za-z0-9]{35,}/dg],
  ['tailscale', ['tskey-'], DASHED, /tskey-[a-z]{2,20}-\w{8,40}-\w{16,60}/dg],
  ['github-token', ['github_pat_'], WORD, /github_pat_\w{82,}/dg],
  // An installation token that carries a JWT.
  ['github-token', ['ghs_'], DOTTED, /ghs_\d{1,20}_[\w-]{1,1000}\.[\w-]{1,10000}\.[\w-]{1,1000}/dg],
]

export const PROVIDER_SHAPES: TokenShape[] = [
  ...PROVIDERS.map(([kind, openings, body, pattern]) => ({
    kind,
    pattern: atTokenStart(pattern),
    arriving: arriving(openings, body),
  })),
  // Two the preset knows by what stands around them: an .npmrc line and a git remote.
  {
    kind: 'npm',
    pattern: /_authToken=(?!\$|\[REDACTED)([^\s"'\\]{8,})/dg,
    group: 1,
    // Waited for from `_authT` on: two letters would also hold the end of `_access`.
    arriving: {
      source: opened(['_authToken='], `${NPMRC_VALUE}*`, '_authT'.length),
      body: NPMRC_VALUE,
    },
  },
  {
    kind: 'github-token',
    pattern: /https?:\/\/([^\s:@/"'\\[]{1,256}):x-oauth-basic@github\.com/dg,
    group: 1,
    // The suffix that marks it comes after it.
    arriving: null,
  },
]
