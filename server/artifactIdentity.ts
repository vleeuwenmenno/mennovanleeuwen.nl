import { readManifest, MANIFEST } from '../src/data/artifactPackage.ts'
import { checkArtifactPath } from '../src/data/artifactPaths.ts'
import { ARTIFACT_LIMITS, artifactIconType, type ArtifactKind } from '../src/data/artifacts.ts'
import { plain } from './artifactGitHost.ts'
import { decodeEntities, tokens } from './mailhtml.ts'

// What an artifact made from a repository (server/artifactGit.ts) is called and looks like, by its own
// files: an artifact package's manifest, a web app manifest, then the page itself. Each of the
// name, the icon and the kind comes from the first of them that has one that can be used.
//
// The files are someone else's: only the start of each is read, an address is only ever looked up among
// the artifact's own files, and what can't be read or used is passed over, never an error.

export type ArtifactIdentity = { title?: string; icon?: string; kind?: ArtifactKind }
export type IdentityFiles = {
  /** The artifact's files, by their path in it */
  paths: ReadonlySet<string>
  read: (path: string) => Promise<Uint8Array | null>
  /** Whether the account has this picture in its icon library */
  library: (slug: string) => boolean
}

const WEB_MANIFESTS = ['manifest.webmanifest', 'site.webmanifest', 'manifest.json']
const ICON_FILES = ['icon.svg', 'icon.png', 'favicon.svg', 'favicon.png', 'apple-touch-icon.png', 'favicon.ico']
const MANIFEST_BYTES = 128 * 1024
const PAGE_BYTES = 256 * 1024
/** How many icons one source may name. */
const ICONS_MAX = 40
/** What tools put there until someone thinks of a name, and marks of a template that was never filled in. */
const NO_NAME = /^(?:document|untitled(?: (?:document|page))?|(?:page )?title|index(?:\.html)?|home|(?:vite|react|vue|svelte|angular|solid|preact|next) app|create (?:react|next) app(?: sample)?|vite \+ .*|__msg_.*)$|\{\{|<%|%[A-Z][A-Z0-9_]*%/i

function cleanTitle(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return
  const cut = plain(raw.slice(0, 2000)).replace(/\s+/g, ' ').trim().slice(0, ARTIFACT_LIMITS.titleChars)
  // Not half of a character that takes two.
  return cut.replace(/[\ud800-\udbff]$/, '').trim() || undefined
}
const nameIn = (raw: unknown) => {
  const title = cleanTitle(raw)
  return title && !NO_NAME.test(title) ? title : undefined
}

/** The file an address means, written in the file `from`; null when that is not one of the artifact's. `/` is the artifact's own top folder. */
function fileAt(paths: ReadonlySet<string>, address: string, from = ''): string | null {
  let path = address.trim().split(/[?#]/)[0]
  if (!path || path.length > 1000 || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(path)) return null
  try {
    path = decodeURIComponent(path)
  } catch {
    /* a % that is just that */
  }
  const out = path.startsWith('/') ? [] : from.split('/').slice(0, -1)
  for (const s of path.split('/')) {
    if (s === '..') {
      if (!out.length) return null
      out.pop()
    } else if (s && s !== '.') out.push(s)
  }
  const checked = checkArtifactPath(out.join('/'))
  return checked.ok && paths.has(checked.path) ? checked.path : null
}

/** Higher is better: a drawing that fits any size, then the largest it says to be. */
function iconRank(path: string, sizes: unknown, otherwise = 0): number {
  if (/\.svg$/i.test(path)) return Infinity
  const said = typeof sizes === 'string' ? [...sizes.slice(0, 200).matchAll(/(\d{1,5})x\d{1,5}/gi)].map((m) => Number(m[1])) : []
  return said.length ? Math.max(...said) : otherwise
}
/** Best first; as written among equals. */
const ranked = (icons: { path: string; rank: number }[]) => icons.sort((a, b) => (a.rank === b.rank ? 0 : b.rank > a.rank ? 1 : -1)).map((i) => i.path)

type Said = { title?: string; icons: string[]; kind?: ArtifactKind }

function fromPackage(text: string, f: IdentityFiles): Said {
  const m = readManifest(text)
  const icon = m?.icon?.trim() ?? ''
  const type = artifactIconType(icon)
  const usable = type === 'file' ? (f.paths.has(icon) ? icon : fileAt(f.paths, icon)) : type === 'emoji' || (type === 'library' && f.library(icon.slice(5))) ? icon : null
  return { title: cleanTitle(m?.title), icons: usable ? [usable] : [], kind: m?.kind ?? undefined }
}

function fromWebManifest(text: string, at: string, f: IdentityFiles): Said {
  const m = JSON.parse(text) as Record<string, unknown> | null
  if (!m || typeof m !== 'object') return { icons: [] }
  const icons: { path: string; rank: number }[] = []
  for (const i of (Array.isArray(m.icons) ? m.icons.slice(0, ICONS_MAX) : []) as (Record<string, unknown> | null)[]) {
    if (typeof i?.src !== 'string') continue
    const purpose = typeof i.purpose === 'string' ? i.purpose.toLowerCase().split(/\s+/).filter(Boolean) : []
    const path = purpose.length && purpose.every((p) => p === 'monochrome') ? null : fileAt(f.paths, i.src, at)
    if (path) icons.push({ path, rank: iconRank(path, i.sizes) })
  }
  const game = Array.isArray(m.categories) && m.categories.some((c) => typeof c === 'string' && /^games?$/i.test(c.trim()))
  return { title: nameIn(m.name) ?? nameIn(m.short_name), icons: ranked(icons), ...(game ? { kind: 'game' as const } : {}) }
}

/** The page's name, icons and web manifest, by its head: what comes after is not about the page. */
function fromPage(html: string, f: IdentityFiles): Said & { manifest: string | null } {
  let title: string | undefined
  let manifest: string | null = null
  let inTitle = false
  const icons: { path: string; rank: number }[] = []
  for (const t of tokens(html)) {
    if (t.k === 'text') {
      if (inTitle) title ??= nameIn(decodeEntities(t.v.slice(0, 2000)))
      continue
    }
    inTitle = t.k === 'start' && t.name === 'title'
    if (t.k !== 'start') continue
    // A drawing has titles of its own.
    if (t.name === 'body' || t.name === 'svg') break
    if (t.name !== 'link') continue
    const rel = decodeEntities(t.attrs.get('rel') ?? '').toLowerCase().split(/\s+/)
    const path = fileAt(f.paths, decodeEntities(t.attrs.get('href') ?? ''), 'index.html')
    if (!path) continue
    if (rel.includes('manifest')) manifest ??= path
    const apple = rel.some((r) => r === 'apple-touch-icon' || r === 'apple-touch-icon-precomposed')
    if ((apple || rel.includes('icon')) && icons.length < ICONS_MAX) icons.push({ path, rank: iconRank(path, t.attrs.get('sizes'), apple ? 180 : 0) })
  }
  return { title, icons: [...ranked(icons), ...ICON_FILES.filter((p) => f.paths.has(p))], manifest }
}

/** Never throws: with nothing to go by, or when something can't be read, it says less. */
export async function identityOf(f: IdentityFiles): Promise<ArtifactIdentity> {
  const said: Said[] = []
  const attempt = async <T>(run: () => Promise<T> | T): Promise<T | null> => {
    try {
      return await run()
    } catch {
      return null
    }
  }
  /** A file's text; the start of it when `cut`, else null when it is longer than this reads. */
  const textOf = (path: string, max: number, cut = false) =>
    attempt(async () => {
      const bytes = f.paths.has(path) ? await f.read(path) : null
      return bytes && (cut || bytes.length <= max) ? new TextDecoder().decode(bytes.subarray(0, max)) : null
    })

  const pkg = await textOf(MANIFEST, MANIFEST_BYTES)
  if (pkg !== null) said.push((await attempt(() => fromPackage(pkg, f))) ?? { icons: [] })
  const html = await textOf('index.html', PAGE_BYTES, true)
  const page = html === null ? null : await attempt(() => fromPage(html, f))
  const at = page?.manifest ?? WEB_MANIFESTS.find((p) => f.paths.has(p))
  const web = at ? await textOf(at, MANIFEST_BYTES) : null
  if (at && web !== null) said.push((await attempt(() => fromWebManifest(web, at, f))) ?? { icons: [] })
  if (page) said.push(page)

  const usable = async (icon: string) => {
    if (artifactIconType(icon) !== 'file') return true
    const bytes = await attempt(() => f.read(icon))
    return !!bytes?.length && bytes.length <= ARTIFACT_LIMITS.iconBytes
  }
  let icon: string | undefined
  for (const i of new Set(said.flatMap((s) => s.icons.filter((x) => artifactIconType(x) !== null)))) {
    if (!(await usable(i))) continue
    icon = i
    break
  }
  const title = said.find((s) => s.title)?.title
  const kind = said.find((s) => s.kind)?.kind
  return { ...(title ? { title } : {}), ...(icon ? { icon } : {}), ...(kind ? { kind } : {}) }
}
