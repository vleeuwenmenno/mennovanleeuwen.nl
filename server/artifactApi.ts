import type { IncomingMessage, ServerResponse } from 'node:http'
import type { User } from './auth.ts'
import { ARTIFACT_LIMITS, type ArtifactDetail, type ArtifactFileInput, type ArtifactKind, type ArtifactShareKind } from '../src/data/artifacts.ts'
import {
  addVersion,
  createArtifact,
  deleteArtifact,
  getArtifact,
  listArtifacts,
  listFiles,
  readFile,
  readIconPicture,
  renderInfo,
  rotateEpoch,
  setPinned,
  updateArtifact,
  usage,
} from './artifactStore.ts'
import { artifactsOrigin, contentTypeFor } from './artifactHeaders.ts'
import { renderToken } from './artifactTokens.ts'
import { createShare, deleteShare, hideShares, listShares, updateShare } from './artifactShares.ts'
import { APP_ICON_BODY, appIconInfo, putAppIcon } from './artifactApp.ts'
import { clearSaves, listSaves, putSave, SAVE_BODY, saveStamps } from './artifactSaves.ts'
import { commitGit, createFromGit, diffPart, gitStatus, linkGit, lookAtRepo, lookForEntries, reviewGit, syncGit, unlinkGit } from './artifactGit.ts'
import { HttpError, json, readJson, SECURITY, UNTRUSTED } from './http.ts'

// /api/artifacts…: the HTTP API in src/data/artifacts.ts, over server/artifactStore.ts.

// A whole version as base64 (4/3 of its bytes), plus room for the JSON around it.
const BIG_BODY = Math.ceil((ARTIFACT_LIMITS.versionBytes * 4) / 3) + 1024 * 1024
const SMALL_BODY = 16 * 1024

const ID = '([0-9a-f]{16})'
const VERSION = '([1-9][0-9]{0,8})'

const R_ARTIFACT = new RegExp(`^/api/artifacts/${ID}$`)
const R_VERSIONS = new RegExp(`^/api/artifacts/${ID}/versions$`)
const R_VERSION = new RegExp(`^/api/artifacts/${ID}/versions/${VERSION}$`)
const R_FILES = new RegExp(`^/api/artifacts/${ID}/versions/${VERSION}/files$`)
const R_RAW = new RegExp(`^/api/artifacts/${ID}/versions/${VERSION}/raw$`)
const R_ICON = new RegExp(`^/api/artifacts/${ID}/icon$`)
const R_RENDER = new RegExp(`^/api/artifacts/${ID}/render$`)
const R_ROTATE = new RegExp(`^/api/artifacts/${ID}/rotate$`)
const R_SHARES = new RegExp(`^/api/artifacts/${ID}/shares$`)
const R_SAVES = new RegExp(`^/api/artifacts/${ID}/saves$`)
const R_APP_ICON = new RegExp(`^/api/artifacts/${ID}/app-icon$`)
const R_GIT = new RegExp(`^/api/artifacts/${ID}/git$`)
const R_GIT_ACT = new RegExp(`^/api/artifacts/${ID}/git/(sync|commit|review|diff)$`)
const R_PUBLISH = new RegExp(`^/api/artifacts/${ID}/publish$`)
const R_SHARE = new RegExp(`^/api/artifacts/${ID}/shares/([A-Za-z0-9_-]+)$`)

function bad(): never {
  throw new HttpError(400, 'Bad request')
}

function notFound(): never {
  throw new HttpError(404, 'Not found')
}

const isShareKind = (v: unknown): v is ArtifactShareKind => v === 'version' || v === 'latest' || v === 'choose'
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) bad()
  return value as Record<string, unknown>
}

function fileInputs(value: unknown): ArtifactFileInput[] {
  if (!Array.isArray(value)) bad()
  for (const f of value) {
    if (!f || typeof f !== 'object' || Array.isArray(f)) bad()
    const r = f as Record<string, unknown>
    if (typeof r.path !== 'string') bad()
    if (typeof r.text !== 'string' && typeof r.base64 !== 'string') bad()
  }
  return value as ArtifactFileInput[]
}

async function createFromRequest(userId: number, req: IncomingMessage): Promise<ArtifactDetail> {
  const b = object(await readJson<unknown>(req, BIG_BODY))
  if (typeof b.title !== 'string') bad()
  if (b.icon !== undefined && b.icon !== null && typeof b.icon !== 'string') bad()
  if (b.note !== undefined && typeof b.note !== 'string') bad()
  if (b.kind !== undefined && typeof b.kind !== 'string') bad()
  const files = fileInputs(b.files)
  return createArtifact(userId, {
    title: b.title,
    files,
    author: 'user',
    ...(b.icon !== undefined ? { icon: b.icon as string | null } : {}),
    ...(b.note !== undefined ? { note: b.note as string } : {}),
    ...(b.kind !== undefined ? { kind: b.kind as ArtifactKind } : {}),
  })
}

async function updateFromRequest(userId: number, id: string, req: IncomingMessage): Promise<ArtifactDetail> {
  const b = object(await readJson<unknown>(req, SMALL_BODY))
  if (b.title !== undefined && typeof b.title !== 'string') bad()
  if (b.icon !== undefined && b.icon !== null && typeof b.icon !== 'string') bad()
  if (b.network !== undefined && typeof b.network !== 'boolean') bad()
  if (b.kind !== undefined && typeof b.kind !== 'string') bad()
  if (b.currentVersion !== undefined && !isInt(b.currentVersion)) bad()
  return updateArtifact(userId, id, {
    ...(b.title !== undefined ? { title: b.title as string } : {}),
    ...(b.icon !== undefined ? { icon: b.icon as string | null } : {}),
    ...(b.network !== undefined ? { network: b.network as boolean } : {}),
    ...(b.kind !== undefined ? { kind: b.kind as ArtifactKind } : {}),
    ...(b.currentVersion !== undefined ? { currentVersion: b.currentVersion as number } : {}),
  })
}

async function addVersionFromRequest(userId: number, id: string, req: IncomingMessage): Promise<ArtifactDetail> {
  const b = object(await readJson<unknown>(req, BIG_BODY))
  if (b.base !== undefined && !isInt(b.base)) bad()
  if (b.note !== undefined && typeof b.note !== 'string') bad()
  if (b.remove !== undefined && (!Array.isArray(b.remove) || !b.remove.every((p) => typeof p === 'string'))) bad()
  const files = b.files === undefined ? undefined : fileInputs(b.files)
  return addVersion(userId, id, {
    author: 'user',
    ...(b.base !== undefined ? { base: b.base as number } : {}),
    ...(files !== undefined ? { files } : {}),
    ...(b.remove !== undefined ? { remove: b.remove as string[] } : {}),
    ...(b.note !== undefined ? { note: b.note as string } : {}),
  })
}

function needArtifact(userId: number, id: string): ArtifactDetail {
  const art = getArtifact(userId, id)
  if (!art) notFound()
  return art
}

/** Handles /api/artifacts and /api/artifacts/…; false for every other path. */
export async function handleArtifactsApi(req: IncomingMessage, res: ServerResponse, url: URL, method: string, user: User): Promise<boolean> {
  const path = url.pathname
  if (path !== '/api/artifacts' && !path.startsWith('/api/artifacts/')) return false

  if (path === '/api/artifacts') {
    if (method === 'GET') return json(res, 200, { artifacts: listArtifacts(user.id), usage: usage(user.id) }), true
    if (method === 'POST') return json(res, 200, await createFromRequest(user.id, req)), true
    throw new HttpError(405, 'Method not allowed')
  }

  // The linked repository (server/artifactGit.ts, src/data/artifactGit.ts).
  if (path === '/api/artifacts/git') {
    if (method === 'POST') return json(res, 200, await createFromGit(user, object(await readJson<unknown>(req, SMALL_BODY)))), true
    throw new HttpError(405, 'Method not allowed')
  }

  if (path === '/api/artifacts/git/entries') {
    if (method === 'GET') return json(res, 200, await lookForEntries(user, Object.fromEntries(url.searchParams))), true
    throw new HttpError(405, 'Method not allowed')
  }
  if (path === '/api/artifacts/git/repo') {
    if (method === 'GET') return json(res, 200, await lookAtRepo(user, Object.fromEntries(url.searchParams))), true
    throw new HttpError(405, 'Method not allowed')
  }

  let m = R_ARTIFACT.exec(path)
  if (m) {
    const id = m[1]
    if (method === 'GET') return json(res, 200, needArtifact(user.id, id)), true
    if (method === 'PATCH') return json(res, 200, await updateFromRequest(user.id, id, req)), true
    if (method === 'DELETE') {
      needArtifact(user.id, id)
      await deleteArtifact(user.id, id)
      return json(res, 200, { ok: true }), true
    }
    throw new HttpError(405, 'Method not allowed')
  }

  m = R_VERSIONS.exec(path)
  if (m) {
    if (method === 'POST') return json(res, 200, await addVersionFromRequest(user.id, m[1], req)), true
    throw new HttpError(405, 'Method not allowed')
  }

  m = R_VERSION.exec(path)
  if (m) {
    const id = m[1]
    const version = Number(m[2])
    if (method === 'PATCH') {
      const b = object(await readJson<unknown>(req, SMALL_BODY))
      if (typeof b.pinned !== 'boolean') bad()
      return json(res, 200, setPinned(user.id, id, version, b.pinned)), true
    }
    throw new HttpError(405, 'Method not allowed')
  }

  m = R_FILES.exec(path)
  if (m) {
    if (method === 'GET') return json(res, 200, { files: listFiles(user.id, m[1], Number(m[2])) }), true
    throw new HttpError(405, 'Method not allowed')
  }

  m = R_RAW.exec(path)
  if (m) {
    if (method === 'GET') {
      const filePath = url.searchParams.get('path')
      if (!filePath) bad()
      const bytes = await readFile(user.id, m[1], Number(m[2]), filePath)
      if (!bytes) notFound()
      res
        .writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(bytes.length),
          'Cache-Control': 'no-store',
          ...SECURITY,
          ...UNTRUSTED,
          'Content-Disposition': 'attachment',
        })
        .end(bytes)
      return true
    }
    throw new HttpError(405, 'Method not allowed')
  }

  // The icon's picture, for this site's own <img> (launchers keep this address): owner only, and
  // sandboxed by header, so an SVG runs nothing even when opened by itself.
  m = R_ICON.exec(path)
  if (m) {
    if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Method not allowed')
    const picture = await readIconPicture(user.id, m[1])
    const type = picture && contentTypeFor(picture.name)
    if (!picture || !type) notFound()
    const tag = `"${picture.tag}"`
    const headers = { ETag: tag, 'Cache-Control': 'private, no-cache', ...SECURITY, 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:", 'Cross-Origin-Resource-Policy': 'same-origin' }
    if (req.headers['if-none-match'] === tag) return res.writeHead(304, headers).end(), true
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': String(picture.bytes.length), ...headers }).end(method === 'HEAD' ? undefined : picture.bytes)
    return true
  }

  m = R_RENDER.exec(path)
  if (m) {
    if (method === 'POST') {
      const id = m[1]
      const b = object(await readJson<unknown>(req, SMALL_BODY))
      if (b.version !== undefined && !isInt(b.version)) bad()
      const art = needArtifact(user.id, id)
      const version = b.version === undefined ? art.currentVersion : (b.version as number)
      if (!art.versionList.some((v) => v.version === version)) notFound()
      const info = renderInfo(id)
      if (!info) notFound()
      const token = renderToken(id, version, info.epoch)
      return json(res, 200, { url: `${artifactsOrigin() ?? ''}/a/r/${token}/`, version }), true
    }
    throw new HttpError(405, 'Method not allowed')
  }

  m = R_ROTATE.exec(path)
  if (m) {
    if (method === 'POST') {
      const id = m[1]
      needArtifact(user.id, id)
      rotateEpoch(user.id, id)
      return json(res, 200, { ok: true }), true
    }
    throw new HttpError(405, 'Method not allowed')
  }

  m = R_SHARES.exec(path)
  if (m) {
    const id = m[1]
    if (method === 'GET') {
      needArtifact(user.id, id)
      return json(res, 200, { shares: listShares(user.id, id) }), true
    }
    if (method === 'POST') {
      const b = object(await readJson<unknown>(req, SMALL_BODY))
      if (b.version !== undefined && !isInt(b.version)) bad()
      if (b.kind !== undefined && !isShareKind(b.kind)) bad()
      if (!(b.expiresIn === null || (isInt(b.expiresIn) && b.expiresIn > 0))) bad()
      needArtifact(user.id, id)
      return (
        json(
          res,
          200,
          createShare(user.id, user.admin, id, {
            expiresIn: b.expiresIn as number | null,
            ...(b.version !== undefined ? { version: b.version as number } : {}),
            ...(b.kind !== undefined ? { kind: b.kind } : {}),
          }),
        ),
        true
      )
    }
    throw new HttpError(405, 'Method not allowed')
  }

  m = R_SAVES.exec(path)
  if (m) {
    const id = m[1]
    if (method === 'GET') return json(res, 200, url.searchParams.has('stamps') ? saveStamps(user.id, id) : listSaves(user.id, id)), true
    if (method === 'PUT') return json(res, 200, putSave(user.id, id, object(await readJson<unknown>(req, SAVE_BODY)))), true
    if (method === 'DELETE') return clearSaves(user.id, id), json(res, 200, { ok: true }), true
    throw new HttpError(405, 'Method not allowed')
  }

  m = R_APP_ICON.exec(path)
  if (m) {
    const id = m[1]
    needArtifact(user.id, id)
    if (method === 'GET') return json(res, 200, appIconInfo(user.id, id)), true
    if (method === 'PUT') return putAppIcon(user.id, id, object(await readJson<unknown>(req, APP_ICON_BODY))), json(res, 200, { ok: true }), true
    throw new HttpError(405, 'Method not allowed')
  }

  m = R_GIT.exec(path)
  if (m) {
    const id = m[1]
    needArtifact(user.id, id)
    if (method === 'GET') return json(res, 200, url.searchParams.has('check') && getArtifact(user.id, id)?.git ? await syncGit(user, id, { look: true }) : gitStatus(user, id)), true
    if (method === 'POST') return json(res, 200, await linkGit(user, id, object(await readJson<unknown>(req, SMALL_BODY)))), true
    if (method === 'DELETE') return json(res, 200, await unlinkGit(user, id)), true
    throw new HttpError(405, 'Method not allowed')
  }

  m = R_GIT_ACT.exec(path)
  if (m) {
    const id = m[1]
    needArtifact(user.id, id)
    const reads = m[2] === 'review' || m[2] === 'diff'
    if (method !== (reads ? 'GET' : 'POST')) throw new HttpError(405, 'Method not allowed')
    if (m[2] === 'review') return json(res, 200, await reviewGit(user, id)), true
    if (m[2] === 'diff') {
      const q = url.searchParams
      return json(res, 200, await diffPart(user, id, { version: Number(q.get('version')), base: q.get('base') ?? '', path: q.get('path') ?? '', from: Number(q.get('from') ?? 0) })), true
    }
    const b = object(await readJson<unknown>(req, 2 * SMALL_BODY))
    if (m[2] === 'commit') return json(res, 200, await commitGit(user, id, { message: b.message, version: b.version, base: b.base, visibility: b.visibility, newBranch: b.newBranch, secrets: b.secrets })), true
    if (b.take !== undefined && b.take !== 'git') bad()
    return json(res, 200, await syncGit(user, id, { take: b.take === 'git' })), true
  }

  m = R_PUBLISH.exec(path)
  if (m) {
    if (method !== 'POST') throw new HttpError(405, 'Method not allowed')
    const b = object(await readJson<unknown>(req, SMALL_BODY))
    if (typeof b.hidden !== 'boolean') bad()
    return json(res, 200, { shares: hideShares(user.id, user.admin, m[1], b.hidden) }), true
  }

  m = R_SHARE.exec(path)
  if (m) {
    const id = m[1]
    if (method === 'PATCH') {
      const b = object(await readJson<unknown>(req, SMALL_BODY))
      if (b.hidden !== undefined) {
        if (typeof b.hidden !== 'boolean' || b.kind !== undefined || b.version !== undefined) bad()
        return json(res, 200, hideShares(user.id, user.admin, id, b.hidden, m[2]).find((s) => s.token === m![2])), true
      }
      // Fixing a share needs the version meant: the current one may have changed since it was read.
      if (!isShareKind(b.kind) || (b.kind === 'version' ? !isInt(b.version) : b.version !== undefined)) bad()
      needArtifact(user.id, id)
      return json(res, 200, updateShare(user.id, user.admin, id, m[2], b.kind === 'version' ? { kind: b.kind, version: b.version as number } : { kind: b.kind })), true
    }
    if (method === 'DELETE') {
      needArtifact(user.id, id)
      deleteShare(user.id, id, m[2])
      return json(res, 200, { ok: true }), true
    }
    throw new HttpError(405, 'Method not allowed')
  }

  throw new HttpError(404, 'Not found')
}
