// What the Agents app (Agents.tsx) keeps about artifacts opened from a chat.

/** Where a chat was: scrolled to `top` (and by message: it may load another part of the thread next time), or following its end. */
export type ChatScroll = { top: number; pinned: boolean; at?: { msg: number; off: number } | null }
/** The chat the Artifacts view was opened from, and the artifact. */
export type ArtifactReturn = ChatScroll & { id: string; thread: string | null }

/** What the page's history entry holds: the panel's artifact and chat, or the Artifacts view's way back. */
export const artifactHistory = () => (history.state ?? {}) as { agArt?: string; agKey?: string; agFrom?: ArtifactReturn; agScroll?: ChatScroll & { thread: string | null } }

/** A window's saved `artfrom` prop. */
export function parseArtifactReturn(raw: string | undefined): ArtifactReturn | null {
  try {
    const v = JSON.parse(raw || 'null') as ArtifactReturn | null
    return v && /^[0-9a-f]{16}$/.test(v.id) ? v : null
  } catch {
    return null
  }
}

/** The artifact a plain click on a link to this site's Artifacts app asks for (/?open=artifacts&artifact=…). */
export function artifactInLink(e: { target: EventTarget; button: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): string | null {
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return null
  const href = (e.target as Element).closest?.('a[href]')?.getAttribute('href')
  if (!href) return null
  try {
    const url = new URL(href, location.origin)
    const id = url.searchParams.get('artifact') ?? ''
    return url.origin === location.origin && url.pathname === '/' && url.searchParams.get('open') === 'artifacts' && /^[0-9a-f]{16}$/.test(id) ? id : null
  } catch {
    return null
  }
}
