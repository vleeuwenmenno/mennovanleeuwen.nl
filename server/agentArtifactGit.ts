import type { User } from './auth.ts'
import { VISIBILITY, type ArtifactGitStatus } from '../src/data/artifactGit.ts'
import type { Prepared } from './agentCalendar.ts'
import { GIT_DATA_NOTE, gitStatus, prepareCommit, syncGit } from './artifactGit.ts'
import { plain, shortSha } from './artifactGitHost.ts'
import { getArtifact } from './artifactStore.ts'
import { HttpError } from './http.ts'

// The agent's tools for artifacts linked to Git (server/artifactGit.ts), in the Artifacts group and
// only offered while the account has a linked artifact: how the link stands, syncing, and
// committing. A commit leaves the site, so it asks in every permission mode (server/agents.ts
// decide), on a card made from what the server checked. Nothing here makes, changes or removes a
// link, picks a side when both changed, or commits CI files: those are the user's. Not in task runs
// or subagents.

export const ARTIFACT_GIT_STATUS = 'artifact_git_status'
export const ARTIFACT_GIT_SYNC = 'artifact_git_sync'
export const ARTIFACT_GIT_COMMIT = 'artifact_git_commit'
export const ARTIFACT_GIT_TOOLS = new Set([ARTIFACT_GIT_STATUS, ARTIFACT_GIT_SYNC, ARTIFACT_GIT_COMMIT])

type ToolDef = { type: 'function'; function: { name: string; description: string; parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[] } } }
const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[]): ToolDef => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } })

export function artifactGitTools(): ToolDef[] {
  const id = { type: 'string', description: 'The artifact id' }
  return [
    tool(ARTIFACT_GIT_STATUS, "How an artifact linked to a Git branch stands: host, repository, branch, folder, last synced commit, the files changed here and not committed yet, and whether the branch has newer commits (state: clean, ahead, behind or diverged). Only the user can link, unlink or change a link (Artifacts → ≡ → Git…).", { id }, ['id']),
    tool(ARTIFACT_GIT_SYNC, 'Take newer commits on the linked branch into the artifact, as one new version. When there are also changes here that are not committed it changes nothing and says so: the user then picks a side in Artifacts → ≡ → Git….', { id }, ['id']),
    tool(ARTIFACT_GIT_COMMIT, "Commit the artifact's changes since the last sync to its linked branch, as one commit with all of them. Only when the user asked for a commit; they always approve it on a card first. Changes to CI files, or with what looks like a secret in them, can't be committed from here.", { id, message: { type: 'string', description: 'The commit message: a short first line, then details after an empty line if needed' } }, ['id', 'message']),
  ]
}

const shown = (s: ArtifactGitStatus, title: string) => ({
  artifact: { title, version: s.version },
  ...(s.link
    ? {
        link: { host: s.link.label, repository: `${s.link.owner}/${s.link.repo}`, visibility: s.link.visibility, branch: s.link.branch, folder: s.link.folder || '(the whole repository)' },
        state: s.state,
        lastCommit: { sha: shortSha(s.link.head), message: s.link.message },
        synced: new Date(s.link.syncedAt).toISOString(),
        ...(s.link.error ? { problem: s.link.error } : {}),
        uncommitted: s.changes.slice(0, 100).map((c) => ({ path: plain(c.path), change: c.kind, ...(c.ci ? { ci: 'only the user may commit this' } : {}) })),
        ...(s.changes.length > 100 ? { uncommittedInAll: s.changes.length } : {}),
        ...(s.state === 'diverged' ? { next: 'Both sides changed. Only the user can settle it, in Artifacts → ≡ → Git…: take Git’s version, or commit these changes to a new branch.' } : {}),
        ...(s.liveShares ? { public: 'A public link shows every new version of this artifact at once.' } : {}),
      }
    : { link: null }),
  ...(s.note ? { result: s.note } : {}),
  note: GIT_DATA_NOTE,
})

const MARK = { added: '+', modified: '~', deleted: '−' } as const

/** A call checked and ready, with a commit's card. What is wrong with it is thrown (HttpError) before anyone is asked. */
export async function prepareArtifactGit(user: User, name: string, args: Record<string, unknown>): Promise<Prepared> {
  if (typeof args.id !== 'string') throw new HttpError(400, 'id must be a string')
  const id = args.id
  const artifact = getArtifact(user.id, id)
  if (!artifact) throw new HttpError(404, 'Artifact not found')
  if (!artifact.git) return { run: async () => JSON.stringify({ link: null, note: 'This artifact is not linked to Git. The user can link it in Artifacts → ≡ → Git….' }) }
  if (name === ARTIFACT_GIT_STATUS)
    return {
      // A host that doesn't answer still leaves what is known here.
      run: async () => JSON.stringify(shown(await syncGit(user, id, { look: true }).catch((e) => { if (e instanceof HttpError) return gitStatus(user, id); throw e }), artifact.title)),
    }
  if (name === ARTIFACT_GIT_SYNC) return { run: async () => JSON.stringify(shown(await syncGit(user, id), artifact.title)) }
  const c = await prepareCommit(user, id, args.message)
  const count = (kind: keyof typeof MARK) => c.changes.filter((x) => x.kind === kind).length
  const files = [[count('added'), 'added'], [count('modified'), 'changed'], [count('deleted'), 'deleted']].filter(([n]) => n).map(([n, what]) => `${n} ${what}`).join(', ')
  return {
    summary: {
      title: `Commit “${artifact.title}” to ${c.row.owner}/${c.row.repo}`,
      rows: [
        ['Host', c.src.label],
        ['Repository', `${c.row.owner}/${c.row.repo}`],
        ['Visibility', VISIBILITY[c.review.visibility]],
        ['Branch', c.row.branch],
        ...(c.row.folder ? [['Folder', c.row.folder] as [string, string]] : []),
        ['Files', `${files} (version ${c.version})`],
        ['Message', c.message],
      ],
      body: c.changes.map((x) => `${MARK[x.kind]} ${plain(x.path)}`).join('\n'),
      commit: c.review,
    },
    run: async () => {
      const made = await c.run()
      return JSON.stringify({ committed: { sha: shortSha(made.commit.sha), url: made.commit.url, branch: made.commit.branch }, ...shown(made, artifact.title) })
    },
  }
}
