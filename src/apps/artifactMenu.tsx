import type { MouseEvent } from 'react'
import { artifactLauncher } from '../data/artifactApps'
import { ARTIFACT_LIMITS, artifactIconType, type ArtifactDetail, type ArtifactSummary, type UpdateArtifactRequest } from '../data/artifacts'
import { loadArtifactList } from '../data/artifactfs'
import { deleteArtifact, getArtifact, updateArtifact } from '../data/artifactsClient'
import { downloadArtifact, exportToFolder } from '../data/artifactExport'
import { addLauncher, type Launcher } from '../data/launchers'
import { openContextMenu, type MenuItem } from '../os/ContextMenu'
import { ask, askText, tell } from '../os/Dialogs'
import { uiScale } from '../os/uiScale'
import type { useWM } from '../os/wm'
import { clearSavedData, knownSavedBytes } from './ArtifactFrame'
import { openArtifactGit } from './ArtifactGit'
import { openArtifactShares } from './ArtifactShare'
import { copyShareLink, publish, unpublish } from './artifactPublish'
import './Artifacts.css'

// What can be done with an artifact, as menu items: shared by the Artifacts viewer's ≡ menu
// (src/apps/Artifacts.tsx) and the artifact card in an Agents thread (AgentsArtifactCard.tsx), so
// both offer the same things the same way, and by the cards of the gallery. A summary is all it takes,
// so the gallery's menu opens at once. Each action shows its own errors in a dialog.

type WM = ReturnType<typeof useWM>

export type ArtifactMenuCtx = {
  d: ArtifactSummary
  /** The version on show (shared, downloaded, opened in Xed) */
  v: number
  admin: boolean
  wm: WM
  launchers: Launcher[]
  /** The artifact as changed (renamed, network switched) */
  onDetail?: (next: ArtifactDetail) => void
  /** The network switch changed: the frame needs a new address */
  onNetwork?: () => void
  onDeleted?: () => void
}

const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong')

/** A menu action: its own errors in a dialog. An artifact that turns out to be deleted meanwhile says so, and goes. */
const actOn = (ctx: ArtifactMenuCtx) => (fn: () => unknown) => () =>
  void (async () => {
    try {
      await fn()
    } catch (e) {
      const gone = await getArtifact(ctx.d.id).then(() => false, (x) => /not found/i.test(message(x)))
      if (gone) {
        ctx.onDeleted?.()
        void loadArtifactList(true).catch(() => {})
        return void (await tell({ title: 'Deleted meanwhile', body: `“${ctx.d.title}” is not there any more.` }))
      }
      await tell({ title: 'Something went wrong', body: message(e) })
    }
  })()

/** Xed with the artifact as its project (~/Artifacts/<title>), at version `v`: an older one opens as <title>@v<N>. */
export function openArtifactInXed(wm: WM, id: string, v?: number) {
  // Xed finds the folder itself (Zed.tsx), so this works from the Agents page too (/?open=zed&artifact=…).
  wm.openNew('zed', { artifact: id, ...(v ? { version: String(v) } : {}), t: String(Date.now()) })
}

async function rename(d: ArtifactSummary, onDetail?: (next: ArtifactDetail) => void) {
  const title = await askText({
    title: 'Rename artifact',
    label: 'Title',
    value: d.title,
    confirm: 'Rename',
    validate: (text) => (!text ? 'Type a title.' : text.length > ARTIFACT_LIMITS.titleChars ? `Use at most ${ARTIFACT_LIMITS.titleChars} characters.` : null),
  })
  if (title === null) return
  await change(d, { title }, onDetail)
}

/** A change to what the artifact is called or looks like; installed, its launcher follows. */
async function change(d: ArtifactSummary, patch: UpdateArtifactRequest, onDetail?: (next: ArtifactDetail) => void) {
  onDetail?.(await updateArtifact(d.id, patch))
  void loadArtifactList(true).catch(() => {})
}

async function changeIcon(d: ArtifactSummary, onDetail?: (next: ArtifactDetail) => void) {
  const icon = await askText({
    title: 'Change icon',
    label: 'Icon',
    body: 'An emoji, icon:name from your icon library, or a picture file in the artifact such as icon.svg. Empty for the default icon.',
    value: d.icon ?? '',
    confirm: 'Change',
    validate: (text) => (!text || artifactIconType(text) ? null : 'Use an emoji, icon:name or a picture file’s path.'),
  })
  if (icon === null) return
  await change(d, { icon: icon || null }, onDetail)
}

async function remove(d: ArtifactSummary, onDeleted?: () => void) {
  if (!(await ask({ title: 'Delete artifact?', body: `“${d.title}” and all its versions will be deleted. This cannot be undone.`, confirm: 'Delete', danger: true }))) return
  await deleteArtifact(d.id)
  void loadArtifactList(true).catch(() => {})
  onDeleted?.()
}

async function clearSaves(d: ArtifactSummary, onDetail?: (next: ArtifactDetail) => void) {
  if (!(await ask({ title: 'Clear saved data?', body: `What “${d.title}” saved for you (progress, settings, high scores) will be deleted, on all your devices. The artifact and its versions stay. This cannot be undone.`, confirm: 'Clear', danger: true }))) return
  await clearSavedData(d.id)
  onDetail?.(await getArtifact(d.id))
}

const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1).replace(/\.0$/, '')} KB` : `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`)

async function toggleNetwork(ctx: ArtifactMenuCtx) {
  const on = !ctx.d.network
  if (on && !(await ask({ title: 'Allow network?', body: 'The artifact may then load and send data to any https address. It still cannot reach your account.', confirm: 'Allow' }))) return
  ctx.onDetail?.(await updateArtifact(ctx.d.id, { network: on }))
  ctx.onNetwork?.()
}

/** The artifact's own page (src/appPage.tsx), at an older version when that is the one on show. */
function pageUrl(d: ArtifactSummary, v: number, install = false) {
  const query = [v === d.currentVersion ? '' : `v=${v}`, install ? 'install' : ''].filter(Boolean).join('&')
  return `/app/${d.id}${query ? `?${query}` : ''}`
}

/** The actions on one artifact at version `v`, after whatever the caller puts first. */
export function artifactMenuItems(ctx: ArtifactMenuCtx): MenuItem[] {
  const { d, v, wm } = ctx
  const act = actOn(ctx)
  const { live, hidden } = d.links
  const links = (n: number) => `${n} ${n === 1 ? 'link' : 'links'}`
  const saved = knownSavedBytes(d.id) ?? d.savedBytes
  const installed = ctx.launchers.some((l) => l.app === 'artifacts' && l.props?.installed === d.id)
  return [
    { label: 'Open in new tab', hint: 'Just the artifact, on a page of its own', onSelect: () => void window.open(pageUrl(d, v), '_blank', 'noopener') },
    { label: 'Add to home screen…', onSelect: () => void window.open(pageUrl(d, v, true), '_blank', 'noopener') },
    { label: 'Open in Xed', hint: v === d.currentVersion ? 'Every save is a new version' : `v${v}: saving makes a new version on top of it`, onSelect: act(() => openArtifactInXed(wm, d.id, v)) },
    { separator: true },
    ...(ctx.admin && live > 0 ? [{ label: 'Copy share link', hint: live > 1 ? `Pick one of ${live}` : undefined, onSelect: act(() => copyShareLink(d)) }] : []),
    ...(ctx.admin ? [{ label: 'Share…', hint: 'Public links: make, change, hide, remove', onSelect: act(() => openArtifactShares(d, v, ctx.onDetail)) }] : []),
    // Anyone may take their own links down; putting them up takes an admin, like making them.
    ...(live > 0 ? [{ label: 'Unpublish', hint: `Hides ${live > 1 ? `all ${links(live)}` : 'the public link'}; can be undone`, onSelect: act(() => unpublish(d, ctx.onDetail)) }] : []),
    ...(ctx.admin && hidden > 0 ? [{ label: live > 0 ? 'Publish the hidden links' : 'Publish', hint: `Brings back ${hidden > 1 ? `the same ${links(hidden)}` : 'the same link'}`, onSelect: act(() => publish(d, v, ctx.onDetail)) }] : []),
    ...(ctx.admin && !live && !hidden ? [{ label: 'Publish…', hint: 'Make a public link', onSelect: act(() => publish(d, v, ctx.onDetail)) }] : []),
    { label: d.git ? 'Git…' : 'Link to Git…', hint: d.git ? `Sync and commit: ${d.git}` : 'Follow a branch, and commit to it', onSelect: act(() => openArtifactGit(d, wm, ctx.onDetail)) },
    installed
      ? { label: 'Installed ✓ — open launchers', onSelect: () => wm.open('settings', { section: 'launchers', t: String(Date.now()) }) }
      : {
          label: 'Install as app…',
          onSelect: act(async () => {
            addLauncher({ ...artifactLauncher(d), url: '', app: 'artifacts', desktop: false })
            await tell({ title: 'Installed', body: `“${d.title}” is in ${d.kind === 'game' ? 'Games, ' : ''}All apps and Spotlight. You can put it in the dock, and remove it in Settings → Launchers.` })
          }),
        },
    { label: 'Download .zip', onSelect: act(() => downloadArtifact(d, v)) },
    {
      label: 'Save to Files…',
      onSelect: act(async () => {
        const where = await exportToFolder(d, v)
        if (where) await tell({ title: 'Saved to Files', body: where })
      }),
    },
    { label: d.network ? 'Turn network off' : 'Allow network…', onSelect: act(() => toggleNetwork(ctx)) },
    { separator: true },
    { label: 'Rename…', onSelect: act(() => rename(d, ctx.onDetail)) },
    { label: 'Change icon…', onSelect: act(() => changeIcon(d, ctx.onDetail)) },
    { label: d.kind === 'game' ? 'Not a game' : 'Mark as game', onSelect: act(() => change(d, { kind: d.kind === 'game' ? 'normal' : 'game' }, ctx.onDetail)) },
    ...(saved > 0 ? [{ label: 'Clear saved data…', hint: `${sizeText(saved)} saved by the artifact`, onSelect: act(() => clearSaves(d, ctx.onDetail)) }] : []),
    { label: 'Delete…', danger: true, onSelect: act(() => remove(d, ctx.onDeleted)) },
  ]
}

/** Opens a ≡ menu under its button, right-aligned; from the keyboard, the first item takes focus. */
export function openMenuButton(e: MouseEvent<HTMLElement>, items: MenuItem[]) {
  const r = e.currentTarget.getBoundingClientRect()
  openContextMenu({ clientX: Math.max(8, Math.min(r.right, window.innerWidth - 8) - 220 * uiScale()), clientY: r.bottom + 4, preventDefault() {}, stopPropagation() {} }, items)
  if (e.detail === 0) requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.ctx-menu .ctx-item:not(:disabled)')?.focus())
}

/** The ≡ icon. */
export function MenuIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </svg>
  )
}
