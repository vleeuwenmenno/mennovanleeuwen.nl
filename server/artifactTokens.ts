import { randomBytes, timingSafeEqual } from 'node:crypto'
import { privateDigest } from './db.ts'

// Render tokens for /a/r/<token>/…: `<id>.<version>.<mac>`, where mac is the first 32 hex
// characters of privateDigest(`artifact-render:<id>:<version>:<epoch>`) (an HMAC with the
// server's secret). Bumping an artifact's epoch (server/artifactStore.ts) makes every earlier
// token for it invalid. Share tokens are separate: random, stored in the database.

export type RenderTarget = { id: string; version: number }

const TOKEN_RE = /^([0-9a-f]{16})\.([1-9][0-9]{0,8})\.([0-9a-f]{32})$/

function macFor(id: string, version: number | string, epoch: number): string {
  return privateDigest(`artifact-render:${id}:${version}:${epoch}`).slice(0, 32)
}

/** The token for a version of an artifact at its current epoch. */
export function renderToken(id: string, version: number, epoch: number): string {
  return `${id}.${version}.${macFor(id, version, epoch)}`
}

/**
 * Checks a token from a URL. `epochOf` gives an artifact's current epoch, or null when it does not
 * exist. Returns the target, or null when the token is malformed (id: 16 lowercase hex; version: a
 * positive integer without leading zeros, at most 9 digits; mac: 32 lowercase hex), the artifact is
 * gone, or the mac does not match (compared in constant time).
 */
export function verifyRenderToken(token: string, epochOf: (id: string) => number | null): RenderTarget | null {
  const match = TOKEN_RE.exec(token)
  if (!match) return null
  const [, id, versionText, mac] = match
  const epoch = epochOf(id)
  if (epoch === null) return null
  const expected = Buffer.from(macFor(id, versionText, epoch))
  const given = Buffer.from(mac)
  if (!timingSafeEqual(expected, given)) return null
  return { id, version: Number(versionText) }
}

/** A new random share token: 32 base64url characters (24 random bytes). */
export function newShareToken(): string {
  return randomBytes(24).toString('base64url')
}
