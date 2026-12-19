import type { WinState } from '../os/wm'

// The Artifacts app: a placeholder until the viewer lands.
export function Artifacts({ win }: { win: WinState }) {
  void win
  return <div className="artifacts">Artifacts</div>
}
