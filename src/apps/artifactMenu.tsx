import type { MouseEvent } from 'react'
import { artifactLauncher } from '../data/artifactApps'
import { ARTIFACT_LIMITS, artifactIconType, type ArtifactDetail, type UpdateArtifactRequest } from '../data/artifacts'
import { loadArtifactList } from '../data/artifactfs'
import { createShare, deleteArtifact, renderUrl, updateArtifact } from '../data/artifactsClient'
import { downloadArtifact, exportToFolder } from '../data/artifactExport'
import { addLauncher, type Launcher } from '../data/launchers'
import { openContextMenu, type MenuItem } from '../os/ContextMenu'
import { ask, askText, choose, tell } from '../os/Dialogs'
import { uiScale } from '../os/uiScale'
import type { useWM } from '../os/wm'
import { clearSavedData, knownSavedBytes } from './ArtifactFrame'
import './Artifacts.css'

// What can be done with an artifact, as menu items: shared by the Artifacts viewer's ≡ menu
// (src/apps/Artifacts.tsx) and the artifact card in an Agents thread (AgentsArtifactCard.tsx), so
// both offer the same things the same way. Each action shows its own errors in a dialog.

type WM = ReturnType<typeof useWM>

export type ArtifactMenuCtx = {
  d: ArtifactDetail
  /** The version on show (shared, downloaded, opened in Xed) */
  v: number
  admin: boolean
  wm: WM
  launchers: Launcher[]
  /** The frame's address when one is loaded already (else Open in new tab asks for one) */
  frameUrl?: string | null
  /** The artifact as changed (renamed, network switched) */
  onDetail?: (next: ArtifactDetail) => void
  /** The network switch changed: the frame needs a new address */
  onNetwork?: () => void
  onDeleted?: () => void
}

const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong')

/** A menu action: its own errors in a dialog. */
const act = (fn: () => unknown) => () =>
  void (async () => {
    try {
      await fn()
    } catch (e) {
      await tell({ title: 'Something went wrong', body: message(e) })
    }
  })()

/** Xed with the artifact as its project (~/Artifacts/<title>), at version `v`: an older one opens as <title>@v<N>. */
export function openArtifactInXed(wm: WM, id: string, v?: number) {
  // Xed finds the folder itself (Zed.tsx), so this works from the Agents page too (/?open=zed&artifact=…).
  wm.openNew('zed', { artifact: id, ...(v ? { version: String(v) } : {}), t: String(Date.now()) })
}

async function share(d: ArtifactDetail, v: number) {
  const pick = await choose({
    title: `Share v${v} publicly?`,
    body: 'Anyone with the link can open this version, in a sandbox, until the link expires or you remove it.',
    buttons: [
      { id: '86400', label: 'For a day' },
      { id: '604800', label: 'For a week', primary: true },
      { id: 'none', label: 'Until removed' },
    ],
  })
  if (pick === null) return
  const made = await createShare(d.id, { version: v, expiresIn: pick === 'none' ? null : Number(pick) })
  const link = `${location.origin}${made.url}`
  await navigator.clipboard?.writeText(link).catch(() => {})
  await tell({
    title: 'Share link',
    body: (
      <p className="art-link">
        {link}
        <br />
        <span className="muted">Copied to the clipboard, where the browser allows it.</span>
      </p>
    ),
  })
}

async function rename(d: ArtifactDetail, onDetail?: (next: ArtifactDetail) => void) {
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
async function change(d: ArtifactDetail, patch: UpdateArtifactRequest, onDetail?: (next: ArtifactDetail) => void) {
  onDetail?.(await updateArtifact(d.id, patch))
  void loadArtifactList(true).catch(() => {})
}

async function changeIcon(d: ArtifactDetail, onDetail?: (next: ArtifactDetail) => void) {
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

async function remove(d: ArtifactDetail, onDeleted?: () => void) {
  if (!(await ask({ title: 'Delete artifact?', body: `“${d.title}” and all its versions will be deleted. This cannot be undone.`, confirm: 'Delete', danger: true }))) return
  await deleteArtifact(d.id)
  void loadArtifactList(true).catch(() => {})
  onDeleted?.()
}

async function clearSaves(d: ArtifactDetail, onDetail?: (next: ArtifactDetail) => void) {
  if (!(await ask({ title: 'Clear saved data?', body: `What “${d.title}” saved for you (progress, settings, high scores) will be deleted, on all your devices. The artifact and its versions stay. This cannot be undone.`, confirm: 'Clear', danger: true }))) return
  await clearSavedData(d.id)
  onDetail?.({ ...d, savedBytes: 0 })
}

const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1).replace(/\.0$/, '')} KB` : `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`)

async function toggleNetwork(ctx: ArtifactMenuCtx) {
  const on = !ctx.d.network
  if (on && !(await ask({ title: 'Allow network?', body: 'The artifact may then load and send data to any https address. It still cannot reach your account.', confirm: 'Allow' }))) return
  ctx.onDetail?.(await updateArtifact(ctx.d.id, { network: on }))
  ctx.onNetwork?.()
}

/** The actions on one artifact at version `v`, after whatever the caller puts first. */
export function artifactMenuItems(ctx: ArtifactMenuCtx): MenuItem[] {
  const { d, v, wm } = ctx
  const saved = knownSavedBytes(d.id) ?? d.savedBytes ?? 0
  const installed = ctx.launchers.some((l) => l.app === 'artifacts' && l.props?.installed === d.id)
  return [
    {
      label: 'Open in new tab',
      hint: 'Just the artifact, in its sandbox',
      onSelect: () => {
        if (ctx.frameUrl) return void window.open(ctx.frameUrl, '_blank', 'noopener,noreferrer')
        // The tab opens now (a popup blocker allows it during the tap) and goes to the frame once known.
        const tab = window.open('about:blank', '_blank')
        renderUrl(d.id, v).then(
          (r) => {
            if (!tab) return void window.open(r.url, '_blank', 'noopener,noreferrer')
            tab.opener = null
            tab.location.href = r.url
          },
          (e) => {
            tab?.close()
            void tell({ title: 'Could not open it', body: message(e) })
          },
        )
      },
    },
    { label: 'Open in Xed', hint: v === d.currentVersion ? 'Every save is a new version' : `v${v}: saving makes a new version on top of it`, onSelect: act(() => openArtifactInXed(wm, d.id, v)) },
    { separator: true },
    ...(ctx.admin ? [{ label: `Share v${v}…`, onSelect: act(() => share(d, v)) }] : []),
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
  openContextMenu({ clientX: Math.max(8, r.right - 220 * uiScale()), clientY: r.bottom + 4, preventDefault() {}, stopPropagation() {} }, items)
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
