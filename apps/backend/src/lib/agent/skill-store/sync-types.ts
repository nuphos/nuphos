export type ManifestEntry = {
  etag: string
  size: number
  lastModified: string | null
}

export type ScopeManifest = {
  scope: string
  syncedAt: string
  objects: Record<string, ManifestEntry>
}

export type SkillSyncResult = {
  scope: string
  cacheDir: string
  downloaded: number
  deleted: number
  skipped: number
  totalBytes: number
}
