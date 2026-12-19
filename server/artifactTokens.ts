import { privateDigest } from './db.ts'

// Render tokens for /a/r/<token>/…: `<id>.<version>.<mac>`, where mac is the first 32 hex
// characters of privateDigest(`artifact-render:<id>:<version>:<epoch>`) (an HMAC with the
// server's secret). Bumping an artifact's epoch (server/artifactStore.ts) makes every earlier
// token for it invalid. Share tokens are separate: random, stored in the database.

export type RenderTarget = { id: string; version: number }

/** The token for a version of an artifact at its current epoch. */
export function renderToken(id: string, version: number, epoch: number): string {
  void privateDigest
  void id, version, epoch
  throw new Error('not implemented')
}

/**
 * Checks a token from a URL. `epochOf` gives an artifact's current epoch, or null when it does not
 * exist. Returns the target, or null when the token is malformed (id: 16 lowercase hex; version: a
 * positive integer without leading zeros, at most 9 digits; mac: 32 lowercase hex), the artifact is
 * gone, or the mac does not match (compared in constant time).
 */
export function verifyRenderToken(token: string, epochOf: (id: string) => number | null): RenderTarget | null {
  void token, epochOf
  throw new Error('not implemented')
}

/** A new random share token: 32 base64url characters (24 random bytes). */
export function newShareToken(): string {
  throw new Error('not implemented')
}
