// Exporting an artifact as a ZIP or a folder, and importing one back (src/data/artifactPackage.ts
// has the package format and the pure parts).

import { ARTIFACT_LIMITS, type ArtifactDetail, type ArtifactSummary } from './artifacts'
import { createArtifact, listFiles, readFile } from './artifactsClient'
import { MANIFEST, readArtifactZip, slugOf, zipFiles, type ArtifactManifest } from './artifactPackage.ts'
import { pickFolder } from '../os/FolderPicker'
import { uploadFiles, type Picked } from './uploads'

export { MANIFEST, readArtifactZip, slugOf } from './artifactPackage.ts'
export type { ImportedFiles } from './artifactPackage.ts'

/** The version's files and its manifest, as a ZIP. */
export async function artifactZip(a: ArtifactSummary, version: number): Promise<Blob> {
  const { files } = await listFiles(a.id, version)
  const bytes: { path: string; bytes: Uint8Array }[] = []
  for (const f of files) {
    if (f.path === MANIFEST) continue
    const blob = await readFile(a.id, version, f.path)
    bytes.push({ path: f.path, bytes: new Uint8Array(await blob.arrayBuffer()) })
  }
  const manifest: ArtifactManifest = { format: 'mvlos-artifact', formatVersion: 1, title: a.title, icon: a.icon, kind: a.kind, network: a.network, version }
  return zipFiles(manifest, bytes)
}

export async function downloadArtifact(a: ArtifactSummary, version: number): Promise<void> {
  const blob = await artifactZip(a, version)
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${slugOf(a.title)}-v${version}.zip`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

/** Writes the version's files into a folder in Files (no manifest), under the title's slug. */
export async function exportToFolder(a: ArtifactSummary, version: number): Promise<string | null> {
  const target = await pickFolder({ title: 'Export artifact to…' })
  if (!target) return null
  const { files } = await listFiles(a.id, version)
  const slug = slugOf(a.title)
  const picked: Picked[] = []
  for (const f of files) {
    const blob = await readFile(a.id, version, f.path)
    const slash = f.path.lastIndexOf('/')
    const name = slash < 0 ? f.path : f.path.slice(slash + 1)
    const folder = slash < 0 ? '' : f.path.slice(0, slash)
    const rel = folder ? `${slug}/${folder}` : slug
    picked.push({ file: new File([blob], name), rel })
  }
  await uploadFiles(picked, target)
  return `${target}/${slug}`
}

export async function importArtifact(file: File): Promise<ArtifactDetail> {
  const pkg = await readArtifactZip(file)
  const fallback = file.name.replace(/\.zip$/i, '').trim().slice(0, ARTIFACT_LIMITS.titleChars) || 'Imported artifact'
  const title = (pkg.title ?? fallback).trim().slice(0, ARTIFACT_LIMITS.titleChars) || fallback
  const icon = pkg.icon?.trim() || null
  // The manifest's network switch is not taken over: a downloaded zip should not open the network
  // by itself. The user turns it on in the app.
  const make = (icon: string | null) => createArtifact({ title, icon, kind: pkg.kind, files: pkg.files, note: 'Imported' })
  // An icon that isn't here (a library picture of someone else's) or isn't one any more: without it.
  return make(icon).catch((e: Error) => {
    if (icon && /icon/i.test(e.message)) return make(null)
    throw e
  })
}
