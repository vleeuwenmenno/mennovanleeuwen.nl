// Artifact ZIP packages: the manifest, the file layout and the pure parts of exporting and
// importing an artifact (src/data/artifactExport.ts has the browser and API side). Shared with the
// server (server/artifactIdentity.ts, so it is in the Dockerfile's COPY list) and
// scripts/artifacts-export.ts: no browser-only APIs.

import { ARTIFACT_LIMITS, type ArtifactFileInput, type ArtifactKind } from './artifacts.ts'
import { checkArtifactPath } from './artifactPaths.ts'
import { readEntry, readZip, writeZip, type ZipInput } from './zip.ts'

export const MANIFEST = 'mvlos-artifact.json'

export type ArtifactManifest = {
  format: 'mvlos-artifact'
  formatVersion: 1
  title: string
  icon: string | null
  /** Absent in packages from before games */
  kind?: ArtifactKind
  network: boolean
  version: number
}

export type ImportedFiles = { title: string | null; icon: string | null; kind: ArtifactKind; network: boolean; files: ArtifactFileInput[] }

/** The fields of a manifest's text that are what they should be (null: not said); null when it is not one, or not JSON. */
export function readManifest(text: string): { title: string | null; icon: string | null; kind: ArtifactKind | null; network: boolean } | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const m = parsed as Record<string, unknown>
  if (m.format !== 'mvlos-artifact') return null
  return {
    title: typeof m.title === 'string' ? m.title : null,
    icon: typeof m.icon === 'string' ? m.icon : null,
    kind: m.kind === 'game' || m.kind === 'normal' ? m.kind : null,
    network: m.network === true,
  }
}

/** A file name for downloads and folders: lower-case, dashes, at most 60 characters. */
export function slugOf(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'artifact'
}

/** Base64 of bytes, in chunks (each a multiple of 3, so the parts join cleanly). */
export function toBase64(bytes: Uint8Array): string {
  const CHUNK = 3 * 1024
  let out = ''
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const part = bytes.subarray(i, i + CHUNK)
    let s = ''
    for (let j = 0; j < part.length; j++) s += String.fromCharCode(part[j])
    out += btoa(s)
  }
  return out
}

/** The package's ZIP: the manifest first, then the files. */
export async function zipFiles(manifest: ArtifactManifest, files: { path: string; bytes: Uint8Array }[]): Promise<Blob> {
  const inputs: ZipInput[] = []
  const add = (path: string, bytes: Uint8Array) => {
    inputs.push({ name: path, mtime: Date.now(), open: async () => ({ body: [bytes], size: bytes.length }) })
  }
  add(MANIFEST, new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`))
  // One of its own (from a repository, say) gives way to this one: a name is in a ZIP once.
  for (const f of files) if (f.path !== MANIFEST) add(f.path, f.bytes)
  const chunks: Uint8Array[] = []
  for await (const chunk of writeZip(inputs, { folders: true })) chunks.push(chunk)
  return new Blob(chunks as BlobPart[], { type: 'application/zip' })
}

const JUNK = (path: string) => path === '__MACOSX' || path.startsWith('__MACOSX/') || path === '.DS_Store' || path.endsWith('/.DS_Store')

/** Reads an artifact package: its files as base64, and the manifest's fields when it has a valid one. */
export async function readArtifactZip(zip: Blob): Promise<ImportedFiles> {
  const index = await readZip(zip)
  const range = async (from: number, to: number) => new Uint8Array(await zip.slice(from, to + 1).arrayBuffer())

  const manifestEntry = index.entries.find((e) => e.path === MANIFEST && !e.dir)
  // One that can't be unpacked is as good as none.
  const manifest = manifestEntry ? readManifest(new TextDecoder().decode(await readEntry(manifestEntry, range).catch(() => new Uint8Array()))) : null

  let entries = index.entries.filter((e) => !e.dir && e.path !== MANIFEST && !JUNK(e.path))

  // A ZIP of one top folder (as a zip tool makes it) has its index.html inside that folder.
  if (!entries.some((e) => e.path === 'index.html')) {
    const tops = new Set(entries.map((e) => e.path.split('/')[0]))
    const top = tops.size === 1 ? [...tops][0] : null
    const prefix = top ? `${top}/` : ''
    if (top && entries.every((e) => e.path.startsWith(prefix)) && entries.some((e) => e.path === `${prefix}index.html`)) {
      entries = entries.map((e) => ({ ...e, path: e.path.slice(prefix.length) }))
    }
  }

  if (entries.length > ARTIFACT_LIMITS.files) throw new Error(`more than ${ARTIFACT_LIMITS.files} files`)
  // The sizes the zip states, checked before anything is unpacked (a small zip can unpack huge).
  let total = 0
  for (const e of entries) {
    if (e.size > ARTIFACT_LIMITS.fileBytes || e.compressed > ARTIFACT_LIMITS.fileBytes) throw new Error(`${e.path}: larger than ${ARTIFACT_LIMITS.fileBytes / 1024 / 1024} MB`)
    total += e.size
  }
  if (total > ARTIFACT_LIMITS.versionBytes) throw new Error(`larger than ${ARTIFACT_LIMITS.versionBytes / 1024 / 1024} MB unpacked`)

  const files: ArtifactFileInput[] = []
  for (const entry of entries) {
    const checked = checkArtifactPath(entry.path)
    if (!checked.ok) throw new Error(`${entry.path}: ${checked.reason}`)
    const bytes = await readEntry(entry, range)
    if (bytes.length !== entry.size) throw new Error(`${entry.path}: not the size the zip says`)
    files.push({ path: checked.path, base64: toBase64(bytes) })
  }
  if (!files.some((f) => f.path === 'index.html')) throw new Error('No index.html in this zip')

  return { title: manifest?.title ?? null, icon: manifest?.icon ?? null, kind: manifest?.kind ?? 'normal', network: manifest?.network ?? false, files }
}
