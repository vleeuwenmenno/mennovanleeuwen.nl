import type { McpTool } from './mcp.ts'

// What a plugin's tools do, as far as anyone can tell before calling them, for "Trust with bank data"
// (server/agentPlugins.ts): which ones are offered to run without a card, and which ask. A server
// writes its own names, descriptions and annotations, and many annotate nothing, or mark every change
// destructive (which is also what the protocol assumes when nothing is said). So a tool is offered to
// run only when it says that it reads, or when its name is a plain add or update and nothing about it
// points further; the user sees each one with the reason and decides. Tools that delete are the one
// thing they cannot let run.

const DELETES = ['delete', 'remove', 'erase', 'wipe', 'purge', 'destroy', 'trash', 'truncate', 'discard']
const DELETES_EXACT = new Set(['drop', 'del', 'rm', 'deletion', 'deleting', 'removal', 'removing'])
/** Words that take more than an add or an update: money that moves, things that go out, end or reach further. */
const MORE = new Set([
  'pay', 'pays', 'payment', 'payments', 'payout', 'payouts', 'transfer', 'transfers', 'withdraw', 'withdrawal', 'deposit', 'refund', 'charge', 'checkout', 'purchase', 'buy', 'sell', 'trade', 'order', 'wire', 'remit', 'money', 'funds', 'settle',
  'send', 'email', 'mail', 'notify', 'message', 'forward', 'share', 'invite', 'publish', 'upload', 'export', 'submit', 'webhook', 'webhooks',
  'archive', 'archived', 'archives', 'unarchive', 'close', 'cancel', 'void', 'reset', 'clear', 'empty', 'merge', 'replace', 'overwrite', 'rollback', 'bulk', 'batch', 'all',
  'execute', 'exec', 'run', 'eval', 'sql', 'script', 'shell', 'command',
  'user', 'users', 'member', 'members', 'permission', 'permissions', 'access', 'grant', 'revoke', 'approve', 'sign', 'password', 'secret', 'token', 'key', 'keys', 'connect', 'disconnect',
])
/** The verbs of a plain add or update. */
const CHANGES = new Set(['create', 'add', 'new', 'insert', 'record', 'log', 'import', 'update', 'edit', 'set', 'change', 'adjust', 'modify', 'patch', 'put', 'upsert', 'save', 'write', 'mark', 'match', 'reconcile', 'link', 'categorize', 'categorise', 'assign', 'rename', 'move', 'tag', 'label', 'note', 'annotate', 'duplicate', 'copy', 'restore', 'split', 'attach', 'recalculate', 'refresh'])

/** The first word of a tool that looks something up. */
const READS = new Set(['list', 'get', 'find', 'search', 'read', 'view', 'show', 'count', 'lookup'])

/** A name's words: delete_account, deleteAccount and delete-account alike. */
const words = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
/** "delete", "deletes", "deleteall"; not "deleted", which says what something is. */
const deletes = (w: string) => DELETES_EXACT.has(w) || DELETES.some((v) => w.startsWith(v) && w !== `${v}d` && w !== `${v}ed`)

/** Whether a tool's name says that it deletes: such a tool always asks, whatever was chosen. */
export const alwaysAsks = (t: Pick<McpTool, 'name'>) => words(t.name).some(deletes)

/** Whether an input schema has a way to delete: an option called that, or a choice between actions with it. */
function schemaDeletes(v: unknown, depth = 0): boolean {
  if (!v || typeof v !== 'object' || depth > 8) return false
  if (Array.isArray(v)) return v.some((x) => schemaDeletes(x, depth + 1))
  const o = v as Record<string, unknown>
  if (o.properties && typeof o.properties === 'object' && Object.keys(o.properties).some(deleteFlag)) return true
  if ([...(Array.isArray(o.enum) ? o.enum : []), o.const].some((x) => typeof x === 'string' && words(x).some(deletes))) return true
  return Object.values(o).some((x) => schemaDeletes(x, depth + 1))
}
const deleteFlag = (key: string) => words(key).some((w) => deletes(w) || w === 'deleted' || w === 'removed' || w === 'trashed')
/** Fields that say what a call does, rather than hold what it is about. */
const ACTION = new Set(['action', 'actions', 'op', 'operation', 'operations', 'method', 'verb', 'mode', 'command', 'type', 'kind'])

/**
 * Whether these arguments ask a tool of another name to delete: {"action": "delete"}, {"deleted":
 * true}, at any depth. Only what says what to do is looked at, not a description that has the word.
 */
export function argsDelete(v: unknown, depth = 0): boolean {
  if (!v || typeof v !== 'object') return false
  // Deeper than anyone writes by hand: not looked through, so not let through.
  if (depth > 20) return true
  if (Array.isArray(v)) return v.some((x) => argsDelete(x, depth + 1))
  return Object.entries(v).some(([k, x]) => {
    if (deleteFlag(k) && x !== false && x !== null && x !== undefined && x !== 0 && x !== '' && x !== 'false' && !(Array.isArray(x) && !x.length)) return true
    if (words(k).some((w) => ACTION.has(w)) && [x].flat().some((y) => typeof y === 'string' && words(y).some(deletes))) return true
    return argsDelete(x, depth + 1)
  })
}

export type TrustOffer = { /** Offered to run without a card */ run: boolean; /** Deletes: cannot be let run */ locked: boolean; /** Why, in the list the user goes through */ why: string }

/** What a tool is offered as when the user switches the trust on. `readOnly`: by its annotations. */
export function trustOffer(t: McpTool, readOnly: boolean): TrustOffer {
  if (alwaysAsks(t)) return { run: false, locked: true, why: 'Deletes: always asks' }
  const ask = (why: string): TrustOffer => ({ run: false, locked: false, why })
  if (t.annotations?.destructiveHint === true) return ask('The server says it can delete or overwrite')
  const name = words(t.name)
  const said = [...words(t.title ?? ''), ...words(t.annotations?.title ?? ''), ...words(t.description ?? '').slice(0, 4)]
  if (said.some(deletes)) return ask('Its description says it deletes')
  if (readOnly) return MORE.has(name[0]) ? ask('Marked read-only, but its name says more') : { run: true, locked: false, why: 'Only reads, the server says' }
  if (schemaDeletes(t.inputSchema)) return ask('Has an option to delete')
  if (READS.has(name[0])) return { run: true, locked: false, why: 'Looks things up, by its name' }
  if (name.some((w) => MORE.has(w))) return ask('May pay, send, close or reach further')
  return name.some((w) => CHANGES.has(w)) ? { run: true, locked: false, why: 'Adds or changes things' } : ask('Not clear what it does')
}
