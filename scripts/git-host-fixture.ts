// A stand-in for GitHub's and Gitea/Forgejo's APIs, as far as artifacts linked to Git use them
// (server/artifactGitHost.ts): repositories in memory, with real Git ids for their files. One server
// speaks both: GitHub's under /github, Gitea's under /api/v1. For scripts/artifact-git.ts.

import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

type File = { mode: string; type: 'blob' | 'commit'; sha: string }
type Tree = Map<string, File>
type Commit = { tree: Tree; parents: string[]; message: string }
export type Repo = { id: number; owner: string; name: string; push: boolean; archived: boolean; /** Null: the host doesn't say */ visibility: 'public' | 'internal' | 'private' | null; branches: Map<string, string>; commits: Map<string, Commit> }
type J = Record<string, any>

const sha1 = (s: string | Buffer) => createHash('sha1').update(s).digest('hex')
export const blobSha = (b: Buffer) => sha1(Buffer.concat([Buffer.from(`blob ${b.length}\0`), b]))
const treeSha = (t: Tree) => sha1(`tree ${[...t].sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, f]) => `${p} ${f.mode} ${f.sha}`).join('\n')}`)

export class GitHost {
  repos: Repo[] = []
  blobs = new Map<string, Buffer>()
  /** Every request: "METHOD path", in order. */
  seen: string[] = []
  /** The Authorization headers that got in. */
  tokens = new Set<string>()
  /** Runs on every request, before it is answered: answer it yourself and return true, or change the repositories first. */
  hook: ((method: string, path: string, body: J | null, res: ServerResponse) => boolean | void) | null = null
  truncate = false
  /** Entries a page of Gitea's tree holds at most. */
  page = 1000
  private trees = new Map<string, Tree>()
  private made = 0
  private server = createServer((req, res) => void this.answer(req, res))
  origin = ''

  async start() {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r))
    this.origin = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`
  }
  stop() {
    this.server.closeAllConnections()
    this.server.close()
  }

  repo(owner: string, name: string, more: Partial<Repo> = {}): Repo {
    const r: Repo = { id: this.repos.length + 1, owner, name, push: true, archived: false, visibility: 'private', branches: new Map(), commits: new Map(), ...more }
    this.repos.push(r)
    return r
  }
  blob(content: string | Buffer) {
    const b = Buffer.from(content)
    const sha = blobSha(b)
    this.blobs.set(sha, b)
    return sha
  }
  private add(r: Repo, tree: Tree, parents: string[], message: string) {
    const sha = sha1(`commit ${++this.made} ${treeSha(tree)} ${parents} ${message}`)
    r.commits.set(sha, { tree, parents, message })
    this.trees.set(treeSha(tree), tree)
    return sha
  }
  /** A commit somebody makes elsewhere; null takes a file out. */
  commit(r: Repo, branch: string, message: string, files: Record<string, string | Buffer | File | null>): string {
    const parent = r.branches.get(branch)
    const tree: Tree = new Map(parent ? r.commits.get(parent)!.tree : [])
    for (const [path, v] of Object.entries(files)) {
      if (v === null) tree.delete(path)
      else if (typeof v === 'string' || Buffer.isBuffer(v)) tree.set(path, { mode: tree.get(path)?.mode ?? '100644', type: 'blob', sha: this.blob(v) })
      else tree.set(path, v)
    }
    const sha = this.add(r, tree, parent ? [parent] : [], message)
    r.branches.set(branch, sha)
    return sha
  }
  files(r: Repo, ref: string): Record<string, string> {
    const c = r.commits.get(r.branches.get(ref) ?? ref)!
    return Object.fromEntries([...c.tree].sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, f]) => [p, this.blobs.get(f.sha)?.toString() ?? `(${f.type})`]))
  }
  head = (r: Repo, branch: string) => ({ sha: r.branches.get(branch)!, ...r.commits.get(r.branches.get(branch)!)! })

  /** The entries of a tree or commit, folders included, as the hosts list them. */
  private entries(r: Repo, sha: string, recursive: boolean) {
    const tree = r.commits.get(sha)?.tree ?? this.trees.get(sha)
    if (!tree) return null
    const out: J[] = []
    const dirs = new Set<string>()
    for (const [path, f] of tree) {
      const parts = path.split('/')
      for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'))
      if (recursive || parts.length === 1) out.push({ path, mode: f.mode, type: f.type, sha: f.sha, ...(f.type === 'blob' ? { size: this.blobs.get(f.sha)!.length } : {}) })
    }
    for (const d of dirs) {
      if (!recursive && d.includes('/')) continue
      const sub: Tree = new Map([...tree].filter(([p]) => p.startsWith(`${d}/`)).map(([p, f]) => [p.slice(d.length + 1), f]))
      this.trees.set(treeSha(sub), sub)
      out.push({ path: d, mode: '040000', type: 'tree', sha: treeSha(sub) })
    }
    this.trees.set(treeSha(tree), tree)
    return { sha: treeSha(tree), tree: out.sort((a, b) => (a.path < b.path ? -1 : 1)) }
  }

  private async answer(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, this.origin)
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString()) as J) : null
    const github = url.pathname.startsWith('/github/')
    const path = decodeURIComponent(url.pathname.replace(/^\/(github|api\/v1)/, ''))
    const method = req.method!
    this.seen.push(`${method} ${path}`)
    if (req.headers.authorization) this.tokens.add(req.headers.authorization)
    const say = (status: number, v: unknown) => void res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(v))
    if (this.hook?.(method, path, body, res)) return
    if (path === '/user') return say(200, { login: 'octo', id: 1 })
    if (path === '/user/repos' || path === '/repos/search') {
      const all = this.repos.map((r) => ({ id: r.id, name: r.name, full_name: `${r.owner}/${r.name}`, owner: { login: r.owner }, html_url: `${this.origin}/${r.owner}/${r.name}`, private: false, default_branch: 'main', stargazers_count: 0, stars_count: 0, open_issues_count: 0, updated_at: '2026-01-01T00:00:00Z', pushed_at: '2026-01-01T00:00:00Z', clone_url: '' }))
      return say(200, path === '/user/repos' ? (url.searchParams.get('page') ?? '1') === '1' ? all : [] : { ok: true, data: all })
    }
    const m = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path)
    const r = m && this.repos.find((x) => x.owner.toLowerCase() === m[1].toLowerCase() && x.name.toLowerCase() === m[2].toLowerCase())
    if (!m || !r) return say(404, { message: 'Not Found' })
    const rest = m[3] ?? ''
    const commitOf = (sha: string) => ({ sha, message: r.commits.get(sha)!.message, tree: { sha: treeSha(r.commits.get(sha)!.tree) }, parents: r.commits.get(sha)!.parents.map((s) => ({ sha: s })) })
    if (method === 'GET') {
      if (!rest) return say(200, { id: r.id, name: r.name, full_name: `${r.owner}/${r.name}`, archived: r.archived, ...(r.visibility === null ? {} : github ? { private: r.visibility !== 'public', visibility: r.visibility } : { private: r.visibility === 'private', internal: r.visibility === 'internal' }), permissions: { push: r.push, pull: true }, default_branch: 'main', html_url: '' })
      const branchOf = (name: string, sha: string) => ({ name, protected: false, commit: github ? { sha, commit: { message: r.commits.get(sha)!.message, tree: { sha: treeSha(r.commits.get(sha)!.tree) } } } : { id: sha, message: r.commits.get(sha)!.message } })
      if (rest === '/branches') return say(200, [...r.branches].map(([n, s]) => branchOf(n, s)))
      if (rest.startsWith('/branches/')) {
        const name = rest.slice('/branches/'.length)
        const sha = r.branches.get(name)
        return sha ? say(200, branchOf(name, sha)) : say(404, { message: 'Branch not found' })
      }
      if (rest.startsWith('/git/commits/')) return r.commits.has(rest.slice(13)) ? say(200, commitOf(rest.slice(13))) : say(404, { message: 'Not Found' })
      if (rest.startsWith('/git/blobs/')) {
        const b = this.blobs.get(rest.slice(11))
        return b ? say(200, { sha: rest.slice(11), size: b.length, encoding: 'base64', content: b.toString('base64').replace(/(.{60})/g, '$1\n') }) : say(404, { message: 'Not Found' })
      }
      if (rest.startsWith('/git/trees/')) {
        const found = this.entries(r, rest.slice(11), url.searchParams.has('recursive'))
        if (!found) return say(404, { message: 'Not Found' })
        if (github) return say(200, { ...found, truncated: this.truncate })
        const page = Number(url.searchParams.get('page') ?? 1)
        const per = Math.min(this.page, Number(url.searchParams.get('per_page') ?? 1000))
        const tree = found.tree.slice((page - 1) * per, page * per)
        return say(200, { sha: found.sha, tree, truncated: this.truncate || page * per < found.tree.length, page, total_count: found.tree.length })
      }
      return say(404, { message: 'Not Found' })
    }
    if (!r.push) return say(github ? 404 : 403, { message: github ? 'Not Found' : 'token does not have at least one of required scope(s): [write:repository]' })
    if (github) {
      if (method === 'POST' && rest === '/git/blobs') return say(201, { sha: this.blob(Buffer.from(body!.content, 'base64')) })
      if (method === 'POST' && rest === '/git/trees') {
        const tree: Tree = new Map(this.trees.get(body!.base_tree) ?? [...r.commits.values()].find((c) => treeSha(c.tree) === body!.base_tree)!.tree)
        for (const e of body!.tree as J[]) {
          if (e.sha === null) {
            if (!tree.delete(e.path)) return say(422, { message: 'GitRPC::BadObjectState' })
          } else tree.set(e.path, { mode: e.mode, type: 'blob', sha: e.sha ?? this.blob(e.content) })
        }
        this.trees.set(treeSha(tree), tree)
        return say(201, { sha: treeSha(tree) })
      }
      if (method === 'POST' && rest === '/git/commits') return say(201, { sha: this.add(r, this.trees.get(body!.tree)!, body!.parents, body!.message) })
      if (method === 'POST' && rest === '/git/refs') {
        const name = String(body!.ref).replace('refs/heads/', '')
        if (r.branches.has(name)) return say(422, { message: 'Reference already exists' })
        r.branches.set(name, body!.sha)
        return say(201, { ref: body!.ref })
      }
      if (method === 'PATCH' && rest.startsWith('/git/refs/heads/')) {
        const name = rest.slice('/git/refs/heads/'.length)
        if (body!.force) throw new Error('a forced update')
        if (!this.reaches(r, body!.sha, r.branches.get(name)!)) return say(422, { message: 'Update is not a fast forward' })
        r.branches.set(name, body!.sha)
        return say(200, { ref: `refs/heads/${name}` })
      }
      return say(404, { message: 'Not Found' })
    }
    if (method === 'POST' && rest === '/branches') {
      if (r.branches.has(body!.new_branch_name)) return say(409, { message: 'The branch already exists.' })
      r.branches.set(body!.new_branch_name, body!.old_ref_name)
      return say(201, {})
    }
    if (method === 'POST' && rest === '/contents') {
      const parent = r.branches.get(body!.branch)!
      const tree: Tree = new Map(r.commits.get(parent)!.tree)
      for (const f of body!.files as J[]) {
        const had = tree.get(f.path)
        if (f.operation === 'create' ? had : had?.sha !== f.sha) return say(422, { message: had ? `sha does not match [given: ${f.sha}, expected: ${had.sha}]` : 'repository file does not exist' })
        if (f.operation === 'delete') tree.delete(f.path)
        else tree.set(f.path, { mode: had?.mode ?? '100644', type: 'blob', sha: this.blob(Buffer.from(f.content, 'base64')) })
      }
      const sha = this.add(r, tree, [parent], body!.message)
      r.branches.set(body!.branch, sha)
      return say(201, { files: [], commit: commitOf(sha) })
    }
    say(404, { message: 'Not Found' })
  }

  private reaches(r: Repo, from: string, to: string): boolean {
    return from === to || !!r.commits.get(from)?.parents.some((p) => this.reaches(r, p, to))
  }
}
