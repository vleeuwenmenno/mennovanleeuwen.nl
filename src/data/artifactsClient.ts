import { api } from '../os/account'
import type { ArtifactDetail, ArtifactFile, ArtifactListResponse, ArtifactShare, CreateArtifactRequest, CreateShareRequest, NewVersionRequest, RenderResponse, UpdateArtifactRequest, UpdateShareRequest } from './artifacts'

// The browser side of the artifacts API (src/data/artifacts.ts lists the routes).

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
