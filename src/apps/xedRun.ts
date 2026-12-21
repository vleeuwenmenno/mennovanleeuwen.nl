import type { WinState } from '../os/wm'

// Xed's Run for artifacts (src/apps/Zed.tsx): what runs and where. The run window is the Artifacts
// app's frame-only window for that artifact (the `installed` mode of src/apps/Artifacts.tsx, with
// `run` set): one per artifact, shared with the artifact's installed-app window, so running again
// focuses it and an installed artifact runs in its own window.

/** The artifact's own window (a run or an installed one), if one is open. */
export const artifactWindow = (windows: readonly WinState[], id: string): WinState | null => windows.find((w) => w.app === 'artifacts' && w.props.installed === id) ?? null

/**
 * The version a Run shows. Unsaved changes in the artifact are saved first, as one version (as
 * Ctrl+S does), and that version runs; a failed save runs nothing (`save` has said why). Without
 * changes, the version the project shows runs: a pinned older one (`<title>@v<N>`), or the current.
 */
export async function runVersion(o: { dirty: number; pinned: number | null; current: number | null; save: () => Promise<number | null> }): Promise<number | null> {
  if (o.dirty > 0) return o.save()
  return o.pinned ?? o.current
}

/**
 * The props that open (or focus and reload) the run window. `version` is kept only for an older
 * version: the current one is what the window shows anyway, and follows from there. `xed` is the
 * Xed window to go back to; `t` makes asking again reload it.
 */
export const runWindowProps = (o: { id: string; title: string; version: number; current: number | null; xed?: number; now: number }): WinState['props'] => ({
  installed: o.id,
  title: o.title,
  run: '1',
  version: o.current !== null && o.version >= o.current ? '' : String(o.version),
  ...(o.xed !== undefined ? { xed: String(o.xed) } : {}),
  t: String(o.now),
})
