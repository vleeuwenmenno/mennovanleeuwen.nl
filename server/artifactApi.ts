import type { IncomingMessage, ServerResponse } from 'node:http'
import type { User } from './auth.ts'
import { ARTIFACT_LIMITS, type ArtifactDetail, type ArtifactFileInput } from '../src/data/artifacts.ts'
import {
  addVersion,
  createArtifact,
  deleteArtifact,
  getArtifact,
  listArtifacts,
  listFiles,
  readFile,
  renderInfo,
  rotateEpoch,
  setPinned,
  updateArtifact,
  usage,
} from './artifactStore.ts'
import { artifactsOrigin } from './artifactHeaders.ts'
import { renderToken } from './artifactTokens.ts'
import { createShare, deleteShare, listShares } from './artifactShares.ts'
import { clearSaves, listSaves, putSave, SAVE_BODY } from './artifactSaves.ts'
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
const R_RENDER = new RegExp(`^/api/artifacts/${ID}/render$`)
const R_ROTATE = new RegExp(`^/api/artifacts/${ID}/rotate$`)
const R_SHARES = new RegExp(`^/api/artifacts/${ID}/shares$`)
const R_SAVES = new RegExp(`^/api/artifacts/${ID}/saves$`)
const R_SHARE = new RegExp(`^/api/artifacts/${ID}/shares/([A-Za-z0-9_-]+)$`)

function bad(): never {
  throw new HttpError(400, 'Bad request')
}

function notFound(): never {
  throw new HttpError(404, 'Not found')
}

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
  const files = fileInputs(b.files)
  return createArtifact(userId, {
    title: b.title,
    files,
    author: 'user',
    ...(b.icon !== undefined ? { icon: b.icon as string | null } : {}),
    ...(b.note !== undefined ? { note: b.note as string } : {}),
  })
}

async function updateFromRequest(userId: number, id: string, req: IncomingMessage): Promise<ArtifactDetail> {
  const b = object(await readJson<unknown>(req, SMALL_BODY))
  if (b.title !== undefined && typeof b.title !== 'string') bad()
  if (b.icon !== undefined && b.icon !== null && typeof b.icon !== 'string') bad()
  if (b.network !== undefined && typeof b.network !== 'boolean') bad()
  if (b.currentVersion !== undefined && !isInt(b.currentVersion)) bad()
  return updateArtifact(userId, id, {
    ...(b.title !== undefined ? { title: b.title as string } : {}),
    ...(b.icon !== undefined ? { icon: b.icon as string | null } : {}),
    ...(b.network !== undefined ? { network: b.network as boolean } : {}),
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
      if (!(b.expiresIn === null || (isInt(b.expiresIn) && b.expiresIn > 0))) bad()
      needArtifact(user.id, id)
      return (
        json(
          res,
          200,
          createShare(user.id, user.admin, id, {
            expiresIn: b.expiresIn as number | null,
            ...(b.version !== undefined ? { version: b.version as number } : {}),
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
    if (method === 'GET') return json(res, 200, listSaves(user.id, id)), true
    if (method === 'PUT') return json(res, 200, putSave(user.id, id, object(await readJson<unknown>(req, SAVE_BODY)))), true
    if (method === 'DELETE') return clearSaves(user.id, id), json(res, 200, { ok: true }), true
    throw new HttpError(405, 'Method not allowed')
  }

  m = R_SHARE.exec(path)
  if (m) {
    const id = m[1]
    if (method === 'DELETE') {
      needArtifact(user.id, id)
      deleteShare(user.id, id, m[2])
      return json(res, 200, { ok: true }), true
    }
    throw new HttpError(405, 'Method not allowed')
  }

  throw new HttpError(404, 'Not found')
}
