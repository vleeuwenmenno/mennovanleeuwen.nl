// Artifacts: small web projects (HTML, CSS, JS and assets) a user or an agent makes, stored per
// version, and shown in a sandboxed frame from /a/r/<token>/… (server/artifactRender.ts).
//
// The shared contract: types and limits used by the client (src/apps/Artifacts.tsx,
// src/data/artifactsClient.ts) and the server (server/artifact*.ts). The server imports this
// file, so it is in the Dockerfile's COPY list. No browser or Node APIs here.

export const ARTIFACT_LIMITS = {
  /** Files in one version */
  files: 300,
  /** Bytes of one file */
  fileBytes: 10 * 1024 * 1024,
  /** Bytes of all files of one version together */
  versionBytes: 25 * 1024 * 1024,
  /** Unique bytes (each distinct file content once) one account may keep over all its artifacts */
  userBytes: 100 * 1024 * 1024,
  /** Artifacts one account may have */
  artifacts: 200,
  /** Versions kept per artifact: older ones are pruned, except pinned, current and shared ones */
  keepVersions: 50,
  /** Characters of a title */
  titleChars: 80,
  /** Characters of a file path */
  pathChars: 200,
  /** Characters of a version note */
  noteChars: 200,
} as const

/** The iframe's sandbox flags; the server sends the same in its CSP sandbox directive
 * (server/artifactHeaders.ts). Never allow-same-origin, allow-modals or allow-top-navigation. */
export const ARTIFACT_SANDBOX = 'allow-scripts allow-forms allow-popups allow-pointer-lock allow-downloads'

/** Who made a version. */
export type ArtifactAuthor = 'user' | 'agent'

export type ArtifactSummary = {
  /** 16 lowercase hex characters */
  id: string
  title: string
  /** An emoji or a short word, or null for the default icon */
  icon: string | null
  /** The version shown by default (the newest one unless the user picked another) */
  currentVersion: number
  /** How many versions are kept */
  versions: number
  /** Bytes of the current version's files */
  bytes: number
  /** The frame may reach any https: address (off: only its own files and the library CDNs) */
  network: boolean
  createdAt: number
  updatedAt: number
}

export type ArtifactVersion = {
  version: number
  createdAt: number
  note: string
  author: ArtifactAuthor
  files: number
  bytes: number
  /** Kept when older versions are pruned */
  pinned: boolean
}

export type ArtifactDetail = ArtifactSummary & { versionList: ArtifactVersion[] }

export type ArtifactFile = {
  /** Canonical path, relative, '/'-separated, no leading slash (see src/data/artifactPaths.ts) */
  path: string
  size: number
  /** sha256 of the bytes, lowercase hex */
  hash: string
}

/** A file to write: text (UTF-8) or base64 bytes. */
export type ArtifactFileInput = { path: string; text: string } | { path: string; base64: string }

export type ArtifactUsage = { bytes: number; limit: number; artifacts: number }

export type ArtifactShare = {
  /** The share's own token (never a render token) */
  token: string
  artifactId: string
  version: number
  createdAt: number
  /** null: until removed */
  expiresAt: number | null
  /** Path of the public page: /a/s/<token> */
  url: string
}

// ---- HTTP API (server/artifactApi.ts) ----------------------------------------------------------
// Every route needs a signed-in user and only ever sees that user's artifacts (404 otherwise).
//
// GET    /api/artifacts                              -> ArtifactListResponse
// POST   /api/artifacts                    CreateArtifactRequest  -> ArtifactDetail
// GET    /api/artifacts/:id                          -> ArtifactDetail
// PATCH  /api/artifacts/:id                UpdateArtifactRequest  -> ArtifactDetail
// DELETE /api/artifacts/:id                          -> { ok: true }
// POST   /api/artifacts/:id/versions       NewVersionRequest      -> ArtifactDetail
// PATCH  /api/artifacts/:id/versions/:v    { pinned: boolean }    -> ArtifactDetail
// GET    /api/artifacts/:id/versions/:v/files        -> { files: ArtifactFile[] }
// GET    /api/artifacts/:id/versions/:v/raw?path=p   -> the file's bytes (application/octet-stream, sandboxed, no-store)
// POST   /api/artifacts/:id/render         { version?: number }   -> RenderResponse
// POST   /api/artifacts/:id/rotate                   -> { ok: true }  (every render URL so far stops working)
// GET    /api/artifacts/:id/shares                   -> { shares: ArtifactShare[] }
// POST   /api/artifacts/:id/shares         CreateShareRequest     -> ArtifactShare   (admins only)
// DELETE /api/artifacts/:id/shares/:token            -> { ok: true }

export type ArtifactListResponse = { artifacts: ArtifactSummary[]; usage: ArtifactUsage }
export type CreateArtifactRequest = { title: string; icon?: string | null; files: ArtifactFileInput[]; note?: string }
export type UpdateArtifactRequest = { title?: string; icon?: string | null; network?: boolean; currentVersion?: number }
/** A new version: the files of `base` (default: the current version), with `files` written over
 * them and `remove` taken out. It becomes the current version. */
export type NewVersionRequest = { base?: number; files?: ArtifactFileInput[]; remove?: string[]; note?: string }
/** `url` is a path: /a/r/<token>/ (the version's index.html) */
export type RenderResponse = { url: string; version: number }
/** expiresIn: seconds from now, null for no expiry */
export type CreateShareRequest = { version?: number; expiresIn: number | null }
