import type { ArtifactAppIcon, ArtifactDetail } from './artifacts'
import { api } from '../os/account'

// The installed page's icon (server/artifactApp.ts): drawn here from the artifact's icon, whatever
// it is, as the opaque square PNG a home screen wants. An SVG drawn through an <img> runs no script
// and loads nothing.

const SIZE = 512

function picture(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('No picture'))
    img.src = url
  })
}

async function draw(d: ArtifactDetail): Promise<string> {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SIZE
  const g = canvas.getContext('2d')!
  const css = getComputedStyle(document.documentElement)
  const background = () => {
    g.fillStyle = css.getPropertyValue('--bg-light').trim()
    g.fillRect(0, 0, SIZE, SIZE)
  }
  const glyph = (text: string) => {
    background()
    g.fillStyle = css.getPropertyValue('--accent').trim()
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.font = `${SIZE * 0.64}px system-ui, sans-serif`
    g.fillText(text, SIZE / 2, SIZE * 0.53)
    return canvas.toDataURL('image/png')
  }
  const fallback = d.icon && !/^icon:|\.\w+$/.test(d.icon) ? d.icon : '◈'
  if (!d.iconUrl) return glyph(fallback)
  try {
    const img = await picture(d.iconUrl)
    background()
    // Fitted, keeping its shape; an SVG without a size of its own fills the square.
    const w = img.naturalWidth || SIZE
    const h = img.naturalHeight || SIZE
    const scale = SIZE / Math.max(w, h)
    g.drawImage(img, (SIZE - w * scale) / 2, (SIZE - h * scale) / 2, w * scale, h * scale)
    return canvas.toDataURL('image/png')
  } catch {
    canvas.width = SIZE
    return glyph(fallback)
  }
}

/** The key of the artifact's manifest and icons, after drawing the icon again if it changed. */
export async function appIcon(d: ArtifactDetail): Promise<string> {
  const url = `/api/artifacts/${d.id}/app-icon`
  const info = await api<ArtifactAppIcon>(url)
  const source = d.iconUrl ?? d.icon ?? ''
  if (info.source !== source) await api(url, { method: 'PUT', json: { source, png: (await draw(d)).split(',')[1] } })
  return info.k
}
