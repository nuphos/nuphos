import { z } from 'zod'

import { vercelDomainName, vercelId, vercelScope } from '@/lib/byos/vercel-read-tools'

const snakeScope = { team_id: vercelId.optional(), slug: vercelId.optional() }
const envTarget = z.enum(['production', 'preview', 'development'])
const envType = z.enum(['plain', 'encrypted', 'sensitive'])
const redirectCode = z.union([z.literal(301), z.literal(302), z.literal(307), z.literal(308)])
const dnsType = z.enum(['A', 'AAAA', 'ALIAS', 'CAA', 'CNAME', 'HTTPS', 'MX', 'SRV', 'TXT', 'NS'])
const shortText = z.string().max(256)
const commandText = z.string().max(1024)
const blobRegion = z.enum([
  'arn1',
  'bom1',
  'cdg1',
  'cle1',
  'cpt1',
  'dub1',
  'dxb1',
  'fra1',
  'gru1',
  'hkg1',
  'hnd1',
  'iad1',
  'icn1',
  'kix1',
  'lhr1',
  'pdx1',
  'sfo1',
  'sin1',
  'syd1',
  'yul1',
])

const deploymentFile = z
  .object({
    file: z.string().min(1).max(512),
    data: z.string().max(2_000_000).optional(),
    sha: z
      .string()
      .regex(/^[a-f0-9]{40}$/u)
      .optional(),
    size: z.number().int().nonnegative().optional(),
    encoding: z.enum(['utf-8', 'base64']).optional(),
  })
  .strict()

const gitSource = z
  .object({
    type: z.enum(['github', 'gitlab', 'bitbucket']),
    repoId: z.union([z.string().min(1).max(128), z.number().int().positive()]).optional(),
    projectId: z.union([z.string().min(1).max(128), z.number().int().positive()]).optional(),
    repoUuid: z.string().min(1).max(128).optional(),
    workspaceUuid: z.string().min(1).max(128).optional(),
    ref: z.string().min(1).max(250).optional(),
    sha: z
      .string()
      .regex(/^[a-f0-9]{7,40}$/u)
      .optional(),
  })
  .strict()

const projectSettings = z
  .object({
    buildCommand: commandText.nullable().optional(),
    devCommand: commandText.nullable().optional(),
    framework: z.string().max(64).nullable().optional(),
    installCommand: commandText.nullable().optional(),
    outputDirectory: shortText.nullable().optional(),
    rootDirectory: shortText.nullable().optional(),
    nodeVersion: z.string().max(16).optional(),
  })
  .strict()

const createProjectEnv = z
  .object({
    key: z.string().min(1).max(256),
    value: z.string().max(65_536),
    type: envType.optional(),
    target: z.union([envTarget, z.array(envTarget).min(1).max(3)]).optional(),
    gitBranch: z.string().max(250).optional(),
  })
  .strict()

const dnsFields = {
  ttl: z.number().int().min(60).max(2_147_483_647).optional(),
  mxPriority: z.number().int().min(0).max(65_535).optional(),
  comment: z.string().max(500).optional(),
}

const projectBuildFields = {
  framework: z.string().max(64).optional(),
  buildCommand: commandText.optional(),
  devCommand: commandText.optional(),
  installCommand: commandText.optional(),
  outputDirectory: shortText.optional(),
  rootDirectory: shortText.optional(),
  publicSource: z.boolean().optional(),
  serverlessFunctionRegion: z.string().max(32).optional(),
}

// Curated write allow-list (requires `writeEnabled: true`). Excludes env-var
// read APIs, tokens, sandbox exec, protection bypasses, webhooks, drains,
// membership/transfer tools, domain purchases, and irreversible deletions.
export const VERCEL_WRITE_TOOL_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  VERCEL_CREATE_PROJECT2: z
    .object({
      ...vercelScope,
      ...projectBuildFields,
      name: z.string().min(1).max(100),
      gitRepository: z
        .object({
          type: z.enum(['github', 'gitlab', 'bitbucket']),
          repo: z.string().min(1).max(200),
        })
        .strict()
        .optional(),
      environmentVariables: z.array(createProjectEnv).max(50).optional(),
    })
    .strict(),
  VERCEL_UPDATE_PROJECT2: z
    .object({
      ...vercelScope,
      ...projectBuildFields,
      idOrName: vercelId,
      name: z.string().min(1).max(100).optional(),
      nodeVersion: z.string().max(16).optional(),
      autoAssignCustomDomains: z.boolean().optional(),
      previewDeploymentsDisabled: z.boolean().optional(),
    })
    .strict(),
  VERCEL_CREATE_NEW_DEPLOYMENT: z
    .object({
      ...vercelScope,
      name: z.string().min(1).max(100),
      project: vercelId.optional(),
      deploymentId: vercelId.optional(),
      target: z.enum(['production', 'staging']).optional(),
      forceNew: z.enum(['0', '1']).optional(),
      skipAutoDetectionConfirmation: z.enum(['0', '1']).optional(),
      files: z.array(deploymentFile).max(200).optional(),
      gitSource: gitSource.optional(),
      meta: z.record(z.string().max(64), z.string().max(512)).optional(),
      projectSettings: projectSettings.optional(),
    })
    .strict(),
  VERCEL_CANCEL_DEPLOYMENT: z.object({ ...snakeScope, id: vercelId }).strict(),
  VERCEL_REQUEST_PROMOTE: z
    .object({ ...vercelScope, projectId: vercelId, deploymentId: vercelId })
    .strict(),
  VERCEL_REQUEST_ROLLBACK: z
    .object({
      ...snakeScope,
      project_id: vercelId,
      deployment_id: vercelId,
      description: z.string().max(500).optional(),
    })
    .strict(),
  VERCEL_ADD_PROJECT_DOMAIN: z
    .object({
      ...vercelScope,
      idOrName: vercelId,
      name: vercelDomainName,
      redirect: vercelDomainName.optional(),
      redirectStatusCode: redirectCode.optional(),
      gitBranch: z.string().max(250).optional(),
      customEnvironmentId: vercelId.optional(),
    })
    .strict(),
  VERCEL_VERIFY_PROJECT_DOMAIN: z
    .object({ ...vercelScope, idOrName: vercelId, domain: vercelDomainName })
    .strict(),
  VERCEL_UPDATE_PROJECT_DOMAIN: z
    .object({
      ...vercelScope,
      idOrName: vercelId,
      domain: vercelDomainName,
      redirect: vercelDomainName.optional(),
      redirectStatusCode: redirectCode.optional(),
      gitBranch: z.string().max(250).optional(),
    })
    .strict(),
  VERCEL_REMOVE_PROJECT_DOMAIN: z
    .object({
      ...vercelScope,
      idOrName: vercelId,
      domain: vercelDomainName,
      removeRedirects: z.boolean().optional(),
    })
    .strict(),
  VERCEL_CREATE_DNS_RECORD: z
    .object({
      ...vercelScope,
      ...dnsFields,
      domain: vercelDomainName,
      name: z.string().max(253),
      type: dnsType,
      value: z.string().max(1024).optional(),
    })
    .strict(),
  VERCEL_UPDATE_DNS_RECORD: z
    .object({
      ...vercelScope,
      ...dnsFields,
      recordId: vercelId,
      name: z.string().max(253).optional(),
      type: dnsType.optional(),
      value: z.string().max(1024).optional(),
    })
    .strict(),
  VERCEL_DELETE_DNS_RECORD: z
    .object({ ...vercelScope, domain: vercelDomainName, recordId: vercelId })
    .strict(),
  VERCEL_ADD_ENVIRONMENT_VARIABLE: z
    .object({
      ...vercelScope,
      idOrName: vercelId,
      key: z.string().min(1).max(256),
      value: z.string().max(65_536),
      type: envType,
      target: z.array(envTarget).min(1).max(3),
      upsert: z.boolean().optional(),
      comment: z.string().max(500).optional(),
      gitBranch: z.string().max(250).optional(),
      customEnvironmentIds: z.array(vercelId).max(20).optional(),
    })
    .strict(),
  VERCEL_EDIT_PROJECT_ENV: z
    .object({
      ...vercelScope,
      idOrName: vercelId,
      id: vercelId,
      key: z.string().min(1).max(256).optional(),
      value: z.string().max(65_536).optional(),
      type: envType.optional(),
      target: z.array(envTarget).min(1).max(3).optional(),
      comment: z.string().max(500).optional(),
      gitBranch: z.string().max(250).optional(),
      customEnvironmentIds: z.array(vercelId).max(20).optional(),
    })
    .strict(),
  VERCEL_DELETE_PROJECT_ENV: z
    .object({
      ...vercelScope,
      idOrName: vercelId,
      id: vercelId,
      customEnvironmentId: vercelId.optional(),
    })
    .strict(),
  VERCEL_CREATE_BLOB_STORE: z
    .object({
      name: z.string().min(1).max(70),
      access: z.enum(['public', 'private']).optional(),
      region: blobRegion.optional(),
      projectId: vercelId.optional(),
    })
    .strict(),
  VERCEL_CONNECT_BLOB_STORE: z
    .object({
      storeId: vercelId,
      projectId: vercelId,
      envVarPrefix: z
        .string()
        .regex(/^[A-Z0-9_]{1,64}$/u)
        .optional(),
      envVarEnvironments: z.array(envTarget).min(1).max(3).optional(),
    })
    .strict(),
}
