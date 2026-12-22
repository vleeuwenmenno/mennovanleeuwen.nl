import { artifactIconType, type ArtifactSummary } from './artifacts.ts'
import type { Launcher } from './launcherFiles.ts'

// Artifacts installed as apps: launchers with app 'artifacts' and props.installed. The launcher
// carries the name, icon and kind, so the dock, All apps, Spotlight, the games and the desktop
// need only the launcher. It follows the artifact (src/os/useArtifactApps.ts) as long as the
// user has not given it a name or icon of its own: props.title and props.icon record what was
// written from the artifact. Pure, so scripts/artifacts-store.ts runs it.

type Installable = Pick<ArtifactSummary, 'id' | 'title' | 'icon' | 'iconUrl' | 'kind'>

/** The name, icon and props of a launcher for an artifact. A picture's address is this site's own
 * owner-only one (never a render token's), stable but for the picture's tag. */
export function artifactLauncher(a: Installable) {
  const image = a.iconUrl ?? undefined
  const glyph = !image && a.icon && artifactIconType(a.icon) === 'emoji' ? a.icon : undefined
  return { label: a.title, glyph, image, props: { installed: a.id, title: a.title, icon: glyph ?? image ?? '', ...(a.kind === 'game' ? { kind: 'game' } : {}) } as Record<string, string> }
}

const same = (a: Record<string, string>, b: Record<string, string>) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v)

/** What to change in an installed artifact's launcher so it matches the artifact; null when nothing. */
export function followArtifact(l: Launcher, a: Installable): Pick<Launcher, 'label' | 'glyph' | 'image' | 'props'> | null {
  const want = artifactLauncher(a)
  const had: Record<string, string> = l.props ?? {}
  const shown = l.glyph ?? l.image ?? ''
  const ownName = had.title !== undefined && l.label !== had.title
  // Installed before icons were recorded: the default icon or the artifact's own emoji follows.
  const ownIcon = had.icon !== undefined ? shown !== had.icon : shown !== '' && shown !== want.glyph
  const props: Record<string, string> = { ...had }
  if (!ownName) props.title = want.props.title
  if (!ownIcon) props.icon = want.props.icon
  if (want.props.kind) props.kind = want.props.kind
  else delete props.kind
  const next = { label: ownName ? l.label : want.label, glyph: ownIcon ? l.glyph : want.glyph, image: ownIcon ? l.image : want.image, props }
  return next.label === l.label && next.glyph === l.glyph && next.image === l.image && same(props, had) ? null : next
}

export const isArtifactGame = (l: Pick<Launcher, 'app' | 'props'>) => l.app === 'artifacts' && !!l.props?.installed && l.props.kind === 'game'

/** The launcher an artifact is installed as (a pinned one first, when there are several). */
export function installedLauncher<L extends Launcher>(launchers: readonly L[], id: string | undefined, pinned: readonly string[] = []): L | undefined {
  if (!id) return undefined
  const mine = launchers.filter((l) => l.app === 'artifacts' && l.props?.installed === id)
  return mine.find((l) => pinned.includes(`launcher:${l.id}`)) ?? mine[0]
}
