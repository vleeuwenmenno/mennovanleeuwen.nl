import { requirePrivateRequest, withPrivateTarget } from './privateRequest.ts'
import { privateFetch as fetch } from './privateRequest.ts'
import { stopTurnsOf } from './agents.ts'
import { forgetAppCodes, isAdmin, signInProviders, type User } from './auth.ts'
import { database, decrypt, userGone } from './db.ts'
import { disconnectBank } from './bank.ts'
import { sourceGone } from './forges.ts'
import { disconnectGoogle } from './google.ts'
import { HttpError } from './http.ts'
import { endAccount } from './liveSessions.ts'
import { unlinkSeafile } from './seafile.ts'

// What happens to a whole account: signed out everywhere, banned (and let back in), deleted.
// Used by Settings → Account (deleting your own) and the admin's Settings → Users (server/admin.ts).

type Row = { id: number; github_id: number | null; login: string; name: string | null; avatar: string | null; github_token: string }

function userById(id: number): User {
  const row = database().prepare('SELECT id, github_id, login, name, avatar, github_token FROM users WHERE id = ?').get(id) as Row | undefined
  if (!row) throw new HttpError(404, 'No such user')
  let githubToken = ''
  try {
    githubToken = decrypt(row.github_token)
  } catch {
    /* sealed with another SESSION_SECRET: nothing to revoke */
  }
  return { id: row.id, githubId: row.github_id, login: row.login, name: row.name, avatar: row.avatar, githubToken, githubScopes: [], admin: isAdmin(row.github_id) }
}

/** Ends every session the account has, closes every stream and socket they opened, and stops its running Agents turns. */
export function signOutEverywhere(id: number) {
  // App sign-ins still waiting to be redeemed would make new sessions: they go too.
  forgetAppCodes(id)
  database().prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(id)
  database().prepare('DELETE FROM sessions WHERE user_id = ?').run(id)
  endAccount(id)
  stopTurnsOf(id)
}

/** Keeps the account (and its spot) but signs it out and lets it no longer sign in. */
export function ban(id: number, reason: string) {
  userById(id)
  database().prepare('UPDATE users SET banned_at = ?, ban_reason = ? WHERE id = ?').run(Date.now(), reason.trim().slice(0, 200) || null, id)
  signOutEverywhere(id)
}

export function unban(id: number) {
  userById(id)
  database().prepare('UPDATE users SET banned_at = NULL, ban_reason = NULL WHERE id = ?').run(id)
}

/** Takes this app off the GitHub account, so the token stops working there too. */
async function revokeGithub(token: string) {
  const id = process.env.GITHUB_CLIENT_ID
  const secret = process.env.GITHUB_CLIENT_SECRET
  if (!token || !id || !secret) return
  await fetch(`https://api.github.com/applications/${id}/grant`, {
    method: 'DELETE',
    headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'mvlos' },
    body: JSON.stringify({ access_token: token }),
    signal: AbortSignal.timeout(8000),
  }).catch(() => {})
}

/**
 * Deletes an account and everything it stored: tokens are revoked where the service allows
 * (GitHub, Google, Seafile, and the bank consents at Enable Banking), then the row goes and every table that belongs to it with it
 * (ON DELETE CASCADE), and the modules forget what they kept in memory (onUserGone).
 */
export async function deleteUser(id: number) {
  const user = userById(id)
  signOutEverywhere(id)
  await withPrivateTarget(user, () => Promise.all([disconnectGoogle(user).catch(() => {}), disconnectBank(user).catch(() => {}), unlinkSeafile(user).catch(() => {}), revokeGithub(user.githubToken)]))
  requirePrivateRequest()
  database().prepare('DELETE FROM users WHERE id = ?').run(id)
  withPrivateTarget(user, () => userGone(id))
}

/**
 * Settings → Account: removes one sign-in (GitHub or Google) from the account, which keeps
 * everything else. The last sign-in can't go: the account would have no way in (delete it
 * instead). Without GitHub the account is no admin and loses the GitHub token, which is revoked;
 * Google sign-in keeps no token, so there is nothing to revoke. Its sessions stay signed in, except
 * when GitHub made the account an admin: then every session ends (signOutEverywhere), so no request
 * already authorised as admin can still finish after the rights are gone. Answers whether it did.
 */
export async function unlinkIdentity(user: User, provider: string): Promise<{ signedOut: boolean }> {
  if (provider !== 'github' && provider !== 'google') throw new HttpError(404, 'No such sign-in')
  const db = database()
  const has = db.prepare('SELECT provider FROM identities WHERE user_id = ?').all(user.id) as { provider: string }[]
  if (!has.some((r) => r.provider === provider)) throw new HttpError(404, 'That sign-in is not linked')
  // At least one other sign-in must remain that this server offers now (a linked Google account is
  // no way in while Google sign-in is switched off).
  const offered = signInProviders()
  if (!has.some((r) => r.provider !== provider && offered[r.provider as keyof typeof offered])) throw new HttpError(409, 'This is the only way to sign in to this account right now. Link another one first, or delete the account.')
  requirePrivateRequest()
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare('DELETE FROM identities WHERE user_id = ? AND provider = ?').run(user.id, provider)
    if (provider === 'github') db.prepare("UPDATE users SET github_id = NULL, github_token = '', github_scopes = '', updated_at = ? WHERE id = ?").run(Date.now(), user.id)
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  forgetAppCodes(user.id)
  if (provider === 'github') sourceGone(user.id, 'github')
  const demoted = provider === 'github' && user.admin
  if (demoted) signOutEverywhere(user.id)
  if (provider === 'github') await withPrivateTarget(user, () => revokeGithub(user.githubToken))
  return { signedOut: demoted }
}
