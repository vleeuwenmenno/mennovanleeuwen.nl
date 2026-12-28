// Artifacts: small web projects (HTML, CSS, JS and assets) a user or an agent makes, stored per
// version, and shown in a sandboxed frame from /a/r/<token>/… (server/artifactRender.ts).
//
// The shared contract: types and limits used by the client (src/apps/Artifacts.tsx,
// src/data/artifactsClient.ts) and the server (server/artifact*.ts). The server imports this
// file, so it is in the Dockerfile's COPY list. No browser or Node APIs here.

// How many artifacts an account may have, how many versions each keeps, and how much it may store
// (artifacts count toward the account's Storage) are per-account limits (src/data/limits.ts).
export const ARTIFACT_LIMITS = {
  /** Files in one version */
  files: 300,
  /** Bytes of one file */
  fileBytes: 10 * 1024 * 1024,
  /** Bytes of all files of one version together */
  versionBytes: 25 * 1024 * 1024,
  /** Characters of a title */
  titleChars: 80,
  /** Characters of a file path */
  pathChars: 200,
  /** Characters of a version note */
  noteChars: 200,
  /** Bytes of a picture file used as the artifact's icon */
  iconBytes: 512 * 1024,
} as const

/** A game is one the user plays: installed, it is listed with the games. */
export type ArtifactKind = 'normal' | 'game'

/** What an icon value is: an emoji, a picture from the icon library (`icon:<slug>`), or a picture
 * file in the artifact (a path like icon.svg). Null: none of those (old words are kept as stored). */
export function artifactIconType(icon: string): 'emoji' | 'library' | 'file' | null {
  if (/^icon:[a-z0-9_-]{1,64}$/.test(icon)) return 'library'
  if (icon.length <= ARTIFACT_LIMITS.pathChars && /\.(svg|png|jpe?g|gif|webp|avif|ico)$/i.test(icon) && !icon.includes(':')) return 'file'
  return icon.length <= 16 && [...icon].length <= 8 && /[^\x00-\x7f]/.test(icon) && !/[\s\/:;]/.test(icon) ? 'emoji' : null
}

/** The icon as text, for where no picture is: an emoji, else the default mark. */
export const artifactGlyph = (icon: string | null) => (icon && artifactIconType(icon) === 'emoji' ? icon : '◈')

/** What an artifact's page may keep through the frame's storage messages (src/data/artifactSaves.ts,
 * server/artifactSaves.ts), per account and artifact. Bytes are UTF-8 bytes; the total counts keys too. */
export const ARTIFACT_SAVE_LIMITS = {
  keyChars: 128,
  keys: 100,
  valueBytes: 256 * 1024,
  totalBytes: 2 * 1024 * 1024,
} as const

/** A save's key: 1 to keyChars characters, no control characters or half surrogate pairs. */
export const isSaveKey = (key: unknown): key is string =>
  typeof key === 'string' && key.length > 0 && key.length <= ARTIFACT_SAVE_LIMITS.keyChars && !/[\u0000-\u001f\u007f]|\p{Surrogate}/u.test(key)

export const utf8Bytes = (s: string) => new TextEncoder().encode(s).length

/** The iframe's sandbox flags; the server sends the same in its CSP sandbox directive
 * (server/artifactHeaders.ts). Never allow-same-origin, allow-modals or allow-top-navigation. */
export const ARTIFACT_SANDBOX = 'allow-scripts allow-forms allow-popups allow-pointer-lock allow-downloads'

/** Who made a version: `git`, one that came in from the linked repository (server/artifactGit.ts). */
export type ArtifactAuthor = 'user' | 'agent' | 'git'

export type ArtifactSummary = {
  /** 16 lowercase hex characters */
  id: string
  title: string
  /** An emoji, `icon:<slug>` or a picture file's path (artifactIconType), or null for the default icon */
  icon: string | null
  kind: ArtifactKind
  /** Where the signed-in owner's browser gets the icon's picture, when it has one that is there
   * (stable but for `?v=`, which changes with the picture); null for an emoji or no icon */
  iconUrl: string | null
  /** The version shown by default (the newest one unless the user picked another) */
  currentVersion: number
  /** How many versions are kept */
  versions: number
  /** Bytes of the current version's files */
  bytes: number
  /** The frame may reach any https: address (off: only its own files and the library CDNs) */
  network: boolean
  /** Its public links that work now, and the hidden ones that can be brought back; expired ones are in neither */
  links: { live: number; hidden: number }
  /** Bytes of the data its page saved */
  savedBytes: number
  /** The linked repository (src/data/artifactGit.ts), as text: `owner/repo@branch` */
  git?: string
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

/** `bytes`: the artifacts' own unique bytes; `used`/`limit`: the whole account's storage (limit null
 * when Unlimited); `maxArtifacts`: the account's Artifacts limit (null when Unlimited). */
export type ArtifactUsage = { bytes: number; used: number; limit: number | null; artifacts: number; maxArtifacts: number | null }

/** What a public link shows: `version`, always one version; `latest`, the artifact's current version
 * each time it is opened, so every new one is public at once; `choose`, that one too, with every kept
 * version, older and future, for visitors to pick from. */
export type ArtifactShareKind = 'version' | 'latest' | 'choose'

export type ArtifactShare = {
  /** The share's own token (never a render token) */
  token: string
  artifactId: string
  kind: ArtifactShareKind
  /** The version it opens at; unless `kind` is 'version', the current one when this was read */
  version: number
  createdAt: number
  /** null: until removed */
  expiresAt: number | null
  /** Kept but shut: visitors get the same 404 as for a removed one, until it is shown again */
  hidden: boolean
  /** Path of the public page: /a/s/<token> */
  url: string
}

// ---- HTTP API (server/artifactApi.ts) ----------------------------------------------------------
// Every route needs a signed-in user and only ever sees that user's artifacts (404 otherwise).
//
// GET    /api/artifacts                              -> ArtifactListResponse
// POST   /api/artifacts                    CreateArtifactRequest  -> ArtifactDetail
// GET    /api/artifacts/:id                          -> ArtifactDetail
// GET    /api/artifacts/:id/icon                     -> the icon's picture (see ArtifactSummary.iconUrl)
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
// PATCH  /api/artifacts/:id/shares/:token  UpdateShareRequest     -> ArtifactShare   (admins only; the link stays the same)
// PATCH  /api/artifacts/:id/shares/:token  { hidden: boolean }    -> ArtifactShare   (showing: admins only)
// POST   /api/artifacts/:id/publish        { hidden: boolean }    -> { shares: ArtifactShare[] }  (all of them; showing: admins only)
// DELETE /api/artifacts/:id/shares/:token            -> { ok: true }
// GET    /api/artifacts/:id/saves                    -> ArtifactSaves
// GET    /api/artifacts/:id/saves?stamps             -> { stamps }          (who wrote what, without the values)
// PUT    /api/artifacts/:id/saves          PutSaveRequest         -> PutSaveResponse
// DELETE /api/artifacts/:id/saves                    -> { ok: true }
// /api/artifacts/git and /api/artifacts/:id/git…     -> the linked repository: src/data/artifactGit.ts
// GET    /api/artifacts/:id/app-icon                 -> ArtifactAppIcon      (server/artifactApp.ts)
// PUT    /api/artifacts/:id/app-icon       { source, png }        -> { ok: true }

/** What the artifact's page saved: [key, value] pairs. */
export type ArtifactSaves = { saves: [string, string][]; stamps?: SaveStamps }
/** [key, "writer:seq"] per saved key: enough to tell whether anyone else has written since. */
export type SaveStamps = [string, string][]
/** The installed page's icon: what it was drawn from, and the key that opens its manifest and PNGs. */
export type ArtifactAppIcon = { source: string | null; k: string }
/** `writer` (one per page) and `seq` order one page's writes; `age` (ms since the page set it) orders
 * different pages': a write older than what is stored is answered `stale` with the stored value. */
export type PutSaveRequest = { key: string; value: string; writer: string; seq: number; age: number }
export type PutSaveResponse = { ok: true; stale?: true; value?: string | null }

export type ArtifactListResponse = { artifacts: ArtifactSummary[]; usage: ArtifactUsage }
export type CreateArtifactRequest = { title: string; icon?: string | null; kind?: ArtifactKind; files: ArtifactFileInput[]; note?: string }
export type UpdateArtifactRequest = { title?: string; icon?: string | null; kind?: ArtifactKind; network?: boolean; currentVersion?: number }
/** A new version: the files of `base` (default: the current version), with `files` written over
 * them and `remove` taken out. It becomes the current version. */
export type NewVersionRequest = { base?: number; files?: ArtifactFileInput[]; remove?: string[]; note?: string }
/** `url` is a path: /a/r/<token>/ (the version's index.html) */
export type RenderResponse = { url: string; version: number }
/** `kind` defaults to 'version', the only one that takes a `version` (default: the current one).
 * expiresIn: seconds from now, null for no expiry */
export type CreateShareRequest = { version?: number; kind?: ArtifactShareKind; expiresIn: number | null }
/** What a share shows from now on */
export type UpdateShareRequest = { kind: 'latest' | 'choose' } | { kind: 'version'; version: number }
