import { useState } from 'react'
import { AppIcon } from './icons'

/** An installed artifact's icon where there is no tile (lists, the games): its emoji or picture,
 * and the Artifacts icon when it has neither or the picture won't load. */
export function LauncherMark({ glyph, image, size }: { glyph?: string; image?: string; size: number }) {
  const [broken, setBroken] = useState<string>()
  if (glyph) return <span className="om-glyph">{glyph}</span>
  if (!image || broken === image) return <AppIcon app="artifacts" size={size} tone />
  return <img src={image} alt="" width={size} height={size} style={{ objectFit: 'contain' }} draggable={false} onError={() => setBroken(image)} />
}
