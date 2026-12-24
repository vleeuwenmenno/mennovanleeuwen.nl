import { useState } from 'react'
import { artifactGlyph, type ArtifactSummary } from '../data/artifacts'

/** An artifact's picture (a file of its own, or one from the icon library), or its emoji; the
 * default mark when it has neither or the picture won't load. The element around it sets the size. */
export function ArtifactIcon({ icon, iconUrl: url }: Pick<ArtifactSummary, 'icon' | 'iconUrl'>) {
  const [broken, setBroken] = useState<string>()
  if (url && broken !== url) return <img src={url} alt="" draggable={false} onError={() => setBroken(url)} />
  return <>{artifactGlyph(icon)}</>
}
