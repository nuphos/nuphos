import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { makeS3Client } from '@/lib/storage/s3-client'

import { untilAborted } from './until-aborted'
import { conditionalWriteError, conditionHeaders } from './write-condition'

import type { WriteCondition } from './write-condition'
import type { S3Client, _Object } from '@aws-sdk/client-s3'

export type SkillS3Object = {
  key: string
  etag: string
  size: number
  lastModified: Date | undefined
}

function normalizeEtag(etag: string | undefined): string {
  return (etag ?? '').replace(/^"|"$/g, '')
}

function toSkillObject(obj: _Object): SkillS3Object | null {
  if (!obj.Key || obj.Key.endsWith('/')) return null
  const etag = normalizeEtag(obj.ETag)

  if (!etag) return null

  return {
    key: obj.Key,
    etag,
    size: obj.Size ?? 0,
    lastModified: obj.LastModified,
  }
}

let kept: { options: string; client: S3Client } | undefined

// Every sync lists the store, so reads keep their client and its connections for
// as long as the configuration stays the same.
function keptReader(options: Parameters<typeof makeS3Client>[0]): S3Client {
  const key = JSON.stringify(options)

  if (kept?.options !== key) {
    // Turns wait on reads, so a server that stops answering has to fail them. No
    // socket cap: reads stuck on the store must not keep the others waiting.
    const client = makeS3Client({ ...options, idleTimeoutMs: 5_000, maxSockets: Infinity })

    kept = { options: key, client }
  }

  return kept.client
}

// Later requests on a client join its pending credential lookup, so the next read needs another.
function dropReader(): void {
  kept = undefined
}

export class SkillsS3Client {
  readonly bucket: string
  private readonly client: S3Client
  private readonly reader: S3Client

  private constructor(client: S3Client, reader: S3Client, bucket: string) {
    this.client = client
    this.reader = reader
    this.bucket = bucket
  }

  /** A bucket is all it takes: without keys the client signs with the SDK's default credential chain, like the file store. */
  static fromConfig(): SkillsS3Client {
    const { bucket, region, accessKeyId, secretAccessKey, endpoint } = config.skillsStore.s3

    if (!bucket || !hasWholeKeys(accessKeyId, secretAccessKey)) {
      throw new AppError(503, 'skills_store_unconfigured', unconfiguredMessage(bucket))
    }

    const options = {
      region,
      accessKeyId,
      secretAccessKey,
      endpoint,
      requestChecksumCalculation: 'WHEN_REQUIRED' as const,
    }

    // Writes have no time limit, since retrying a conditional write that was applied
    // reports a conflict. So each gets a client, and a connection, of its own.
    return new SkillsS3Client(makeS3Client(options), keptReader(options), bucket)
  }

  async listCommonPrefixes(prefix: string): Promise<string[]> {
    const out: string[] = []
    let continuationToken: string | undefined

    do {
      const page = await this.reader.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          Delimiter: '/',
          ContinuationToken: continuationToken,
        }),
      )

      for (const entry of page.CommonPrefixes ?? []) {
        if (entry.Prefix) out.push(entry.Prefix)
      }
      continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined
    } while (continuationToken)

    return out
  }

  async listUnderPrefix(prefix: string, signal?: AbortSignal): Promise<SkillS3Object[]> {
    const out: SkillS3Object[] = []
    let continuationToken: string | undefined

    do {
      const page = await untilAborted(
        this.reader.send(
          new ListObjectsV2Command({
            Bucket: this.bucket,
            Prefix: prefix,
            ContinuationToken: continuationToken,
          }),
          { abortSignal: signal },
        ),
        signal,
        dropReader,
      )

      for (const obj of page.Contents ?? []) {
        const mapped = toSkillObject(obj)

        if (mapped) out.push(mapped)
      }
      continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined
    } while (continuationToken)

    return out
  }

  async getObjectBody(
    key: string,
    options?: { ifMatch?: string; maxBytes?: number; signal?: AbortSignal },
  ): Promise<Buffer> {
    const out = await untilAborted(
      this.reader.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          IfMatch: options?.ifMatch ? `"${options.ifMatch}"` : undefined,
        }),
        { abortSignal: options?.signal },
      ),
      options?.signal,
      dropReader,
    )

    if (!out.Body) {
      throw new AppError(404, 'skill_object_not_found', `S3 object not found: ${key}`)
    }
    if (!options?.maxBytes) return Buffer.from(await out.Body.transformToByteArray())
    const chunks: Uint8Array[] = []
    let size = 0

    for await (const chunk of out.Body as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength
      if (size > options.maxBytes)
        throw new AppError(413, 'migration_limit', 'Skill exceeds migration limit')
      chunks.push(chunk)
    }

    return Buffer.concat(chunks)
  }

  async headObject(key: string): Promise<{
    size: number
    etag: string
    contentType: string | null
    lastModified: Date | undefined
  } | null> {
    try {
      const out = await this.reader.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      )
      const etag = normalizeEtag(out.ETag)

      if (!etag) return null

      return {
        size: out.ContentLength ?? 0,
        etag,
        contentType: out.ContentType ?? null,
        lastModified: out.LastModified,
      }
    } catch (err: unknown) {
      if (isNotFound(err)) return null
      throw err
    }
  }

  async putObject(
    key: string,
    body: Buffer,
    contentType?: string | null,
    condition?: WriteCondition,
  ): Promise<string> {
    try {
      const out = await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: body,
          ...(contentType ? { ContentType: contentType } : {}),
          ...conditionHeaders(condition),
        }),
      )

      return normalizeEtag(out.ETag)
    } catch (err: unknown) {
      throw conditionalWriteError(err, key, condition)
    }
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }))
  }

  async presignDownload(key: string, expiresInSeconds: number): Promise<string> {
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      expiresIn: expiresInSeconds,
    })
  }
}

/**
 * Skills store backend resolution (hosted Mode 1 default).
 *
 * Today every caller gets the process-level Nuphos/self-host bucket from
 * `ATLAS_SKILLS_*`. `teamId` / `scope` are accepted so a future per-team BYOS
 * provider (Mode 3) can plug in without touching routes or agent tools — same
 * shape as `getStorageProvider(teamId?)` for file transfer.
 *
 * Callers should prefer this over `SkillsS3Client.fromConfig()` so the seam stays single.
 */
export function getSkillsStore(_opts?: { teamId?: string | null; scope?: string }): SkillsS3Client {
  return SkillsS3Client.fromConfig()
}

function isNotFound(err: unknown): boolean {
  const name = (err as { name?: string }).name
  const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode

  return name === 'NotFound' || name === 'NoSuchKey' || status === 404
}

export function isSkillsS3Configured(): boolean {
  const { bucket, accessKeyId, secretAccessKey } = config.skillsStore.s3

  return Boolean(bucket) && hasWholeKeys(accessKeyId, secretAccessKey)
}

// One key without the other is a typo, and must not fall back to a wider role.
function hasWholeKeys(
  accessKeyId: string | undefined,
  secretAccessKey: string | undefined,
): boolean {
  return Boolean(accessKeyId) === Boolean(secretAccessKey)
}

function unconfiguredMessage(bucket: string | undefined): string {
  if (!bucket) return 'Skills store is not configured on this server (set ATLAS_SKILLS_BUCKET)'

  return (
    'Skills store has only one of ATLAS_SKILLS_S3_ACCESS_KEY_ID and ' +
    'ATLAS_SKILLS_S3_SECRET_ACCESS_KEY: set both, or neither to use the default credential chain'
  )
}
