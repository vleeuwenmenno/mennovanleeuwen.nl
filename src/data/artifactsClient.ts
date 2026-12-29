import { api } from '../os/account'
import type { ArtifactGitReview, ArtifactGitStatus, CommitGitAnswer, CommitGitRequest, DiffPart, LinkGitRequest, LinkGitResponse, RepoEntries, RepoLook } from './artifactGit'
import type { ArtifactDetail, ArtifactFile, ArtifactListResponse, ArtifactShare, CreateArtifactRequest, CreateShareRequest, NewVersionRequest, RenderResponse, UpdateArtifactRequest, UpdateShareRequest } from './artifacts'

// The browser side of the artifacts API (src/data/artifacts.ts lists the routes; artifactGit.ts those of the linked repository).

const base = (id: string) => `/api/artifacts/${encodeURIComponent(id)}`

export const listArtifacts = () => api<ArtifactListResponse>('/api/artifacts')
export const getArtifact = (id: string) => api<ArtifactDetail>(base(id))
export const createArtifact = (req: CreateArtifactRequest) => api<ArtifactDetail>('/api/artifacts', { method: 'POST', json: req })
export const updateArtifact = (id: string, req: UpdateArtifactRequest) => api<ArtifactDetail>(base(id), { method: 'PATCH', json: req })
export const deleteArtifact = (id: string) => api<{ ok: true }>(base(id), { method: 'DELETE' })
export const newVersion = (id: string, req: NewVersionRequest) => api<ArtifactDetail>(`${base(id)}/versions`, { method: 'POST', json: req })
export const pinVersion = (id: string, version: number, pinned: boolean) => api<ArtifactDetail>(`${base(id)}/versions/${version}`, { method: 'PATCH', json: { pinned } })
export const listFiles = (id: string, version: number) => api<{ files: ArtifactFile[] }>(`${base(id)}/versions/${version}/files`)
/** The bytes of one file, as a Blob. */
export const readFile = (id: string, version: number, path: string) =>
  api<Blob>(`${base(id)}/versions/${version}/raw?path=${encodeURIComponent(path)}`, { decode: (r) => (r.ok ? r.blob() : r.json().catch(() => null)) })
export const renderUrl = (id: string, version?: number) => api<RenderResponse>(`${base(id)}/render`, { method: 'POST', json: { version } })
export const rotateArtifact = (id: string) => api<{ ok: true }>(`${base(id)}/rotate`, { method: 'POST' })
export const listShares = (id: string) => api<{ shares: ArtifactShare[] }>(`${base(id)}/shares`)
export const createShare = (id: string, req: CreateShareRequest) => api<ArtifactShare>(`${base(id)}/shares`, { method: 'POST', json: req })
export const updateShare = (id: string, token: string, req: UpdateShareRequest) => api<ArtifactShare>(`${base(id)}/shares/${encodeURIComponent(token)}`, { method: 'PATCH', json: req })
export const deleteShare = (id: string, token: string) => api<{ ok: true }>(`${base(id)}/shares/${encodeURIComponent(token)}`, { method: 'DELETE' })
export const createFromGit = (req: LinkGitRequest & { title?: string }) => api<ArtifactDetail>('/api/artifacts/git', { method: 'POST', json: req })
/** As last known, or (`check`) after asking the host. */
export const gitStatus = (id: string, check = false) => api<ArtifactGitStatus>(`${base(id)}/git${check ? '?check' : ''}`)
export const linkGit = (id: string, req: LinkGitRequest) => api<LinkGitResponse>(`${base(id)}/git`, { method: 'POST', json: req })
export const unlinkGit = (id: string) => api<ArtifactGitStatus>(`${base(id)}/git`, { method: 'DELETE' })
export const syncGit = (id: string, req: { take?: 'git' } = {}) => api<ArtifactGitStatus>(`${base(id)}/git/sync`, { method: 'POST', json: req })
export const commitGit = (id: string, req: CommitGitRequest) => api<CommitGitAnswer>(`${base(id)}/git/commit`, { method: 'POST', json: req })
/** What a commit would hold now, with the repository looked at. */
export const reviewGit = (id: string) => api<ArtifactGitReview>(`${base(id)}/git/review`)
export const diffPart = (r: Pick<ArtifactGitReview, 'id' | 'version' | 'base'>, path: string, from: number) =>
  api<DiffPart>(`${base(r.id)}/git/diff?${new URLSearchParams({ version: String(r.version), base: r.base, path, from: String(from) })}`)
export const lookAtRepo = (at: { source: string; owner: string; repo: string }) => api<RepoLook>(`/api/artifacts/git/repo?${new URLSearchParams(at)}`)
/** Hides or shows one public link, or all of them. */
export const hideShare = (id: string, token: string, hidden: boolean) => api<ArtifactShare>(`${base(id)}/shares/${encodeURIComponent(token)}`, { method: 'PATCH', json: { hidden } })
export const hideShares = (id: string, hidden: boolean) => api<{ shares: ArtifactShare[] }>(`${base(id)}/publish`, { method: 'POST', json: { hidden } })
/** The folders of a branch with an index.html, best first. */
export const lookForEntries = (at: { source: string; owner: string; repo: string; branch: string }, signal?: AbortSignal) => api<RepoEntries>(`/api/artifacts/git/entries?${new URLSearchParams(at)}`, { signal })
