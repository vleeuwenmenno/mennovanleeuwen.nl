// An artifact an agent made or changed, as a card under its step in the chat (src/apps/Agents.tsx
// ToolCard): its title and version, Open (beside the chat: AgentsArtifactPanel.tsx) and a ≡ menu.
// The menu has Open in Artifacts and then the same actions as the Artifacts viewer's menu
// (artifactMenu.tsx): Open in new tab, Open in Xed, Share (admins), Install as app, Download .zip,
// Save to Files, the network switch, Rename and Delete.

import { useEffect, useState } from 'react'
import type { ArtifactDetail } from '../data/artifacts'
import { getArtifact } from '../data/artifactsClient'
import { noteArtifactVersion } from '../data/artifactfs'
import { useLaunchers } from '../data/launchers'
import { useAccount } from '../os/account'
import { useWM } from '../os/wm'
import { artifactMenuItems, MenuIcon, openMenuButton } from './artifactMenu'
import { ArtifactIcon } from './ArtifactIcon'
import './AgentsArtifactCard.css'

type DetailState = { detail: ArtifactDetail | null; loading: boolean; gone: boolean }

export function AgentsArtifactCard({ id, onOpen, onOpenFull }: { /** 16 hex: the artifact */ id: string; /** Show it beside the chat */ onOpen: (id: string) => void; /** Show it in the Artifacts view */ onOpenFull?: (id: string) => void }) {
  const [detail, setDetail] = useState<DetailState>({ detail: null, loading: true, gone: false })
  const wm = useWM()
  const launchers = useLaunchers()
  const account = useAccount()
  const admin = account.status === 'user' && !!account.user?.admin

  useEffect(() => {
    let alive = true
    setDetail({ detail: null, loading: true, gone: false })
    getArtifact(id).then(
      (d) => {
        if (!alive) return
        setDetail({ detail: d, loading: false, gone: false })
        // An agent's new version: Xed and the terminal (~/Artifacts) pick it up.
        noteArtifactVersion(d.id, d.currentVersion, d)
      },
      () => {
        if (alive) setDetail({ detail: null, loading: false, gone: true })
      },
    )
    return () => {
      alive = false
    }
  }, [id])

  const d = detail.detail
  if (detail.gone) return <p className="agt-art agt-art-slim is-muted">This artifact is no longer there.</p>
  if (!d) return <p className="agt-art agt-art-slim is-muted">Artifact…</p>

  return (
    <div className="agt-art">
      <div className="agt-art-head">
        <span className="agt-art-icon" aria-hidden>
          <ArtifactIcon icon={d.icon} iconUrl={d.iconUrl} />
        </span>
        <span className="agt-art-title" title={d.title}>
          {d.title}
        </span>
        <span className="agt-art-version">v{d.currentVersion}</span>
        <button type="button" className="btn btn-small" onClick={() => onOpen(id)}>
          Open
        </button>
        <button
          type="button"
          className="btn btn-small agt-art-menu"
          aria-label="More for this artifact"
          aria-haspopup="menu"
          title="More"
          onClick={(e) =>
            openMenuButton(e, [
              ...(onOpenFull ? [{ label: 'Open in Artifacts', hint: 'Its own view: edit, all versions', onSelect: () => onOpenFull(id) }, { separator: true as const }] : []),
              ...artifactMenuItems({
                d,
                v: d.currentVersion,
                admin,
                wm,
                launchers,
                onDetail: (next) => setDetail({ detail: next, loading: false, gone: false }),
                onDeleted: () => setDetail({ detail: null, loading: false, gone: true }),
              }),
            ])
          }
        >
          <MenuIcon />
        </button>
      </div>
    </div>
  )
}
