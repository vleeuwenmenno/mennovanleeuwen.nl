// PDFs written by hand for the checks (agents-pdf.ts, agents-seafile-pdf.ts, browser-pdf.ts): made up,
// with text, a photo-like picture, or many vector paths on each page. Drawing uses pdf.js's own
// canvas for Node.

import { createRequire } from 'node:module'
import { deflateSync } from 'node:zlib'

export type Napi = { createCanvas: (w: number, h: number) => { getContext: (k: '2d') => CanvasRenderingContext2D; encode: (f: 'jpeg', q: number) => Promise<Uint8Array> } }
export const napi = createRequire(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))('@napi-rs/canvas') as Napi

/** A photo-like JPEG: noise over a gradient, so it does not compress to nothing. */
export async function photo(w: number, h: number, seed: number): Promise<Uint8Array> {
  const c = napi.createCanvas(w, h)
  const g = c.getContext('2d')
  const img = g.createImageData(w, h)
  let x = seed
  for (let i = 0; i < img.data.length; i += 4) {
    x = (x * 1103515245 + 12345) & 0x7fffffff
    img.data[i] = ((i / 4) % w) * 255 / w
    img.data[i + 1] = x & 255
    img.data[i + 2] = (x >> 8) & 255
    img.data[i + 3] = 255
  }
  g.putImageData(img, 0, 0)
  return c.encode('jpeg', 85)
}

/** An all-black 64×64 picture as scanners write them: JBIG2, which needs a decoder of pdf.js's own (a wasm file). */
function jbig2(): Uint8Array {
  const u32 = (...n: number[]) => n.flatMap((v) => [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255])
  // CCITT G4: the first line is a run of 0 white and 64 black, every next one is the same as the one above.
  const bits = `001${'00110101'}${'0000001111'}${'0000110111'}${'11'.repeat(63)}${'000000000001'.repeat(2)}`
  const lines = (bits.match(/.{1,8}/g) ?? []).map((b) => parseInt(b.padEnd(8, '0'), 2))
  const region = [...u32(64, 64, 0, 0), 0, 1, ...lines]
  return new Uint8Array([...u32(0), 48, 0, 1, ...u32(19), ...u32(64, 64, 0, 0), 0, 0, 0, ...u32(1), 38, 0, 1, ...u32(region.length), ...region])
}

export type Page = { text?: string[]; image?: [number, number, number, number]; /** The black JBIG2 picture there */ scan?: [number, number, number, number]; paths?: number; /** Its content compressed */ flate?: boolean }
/** A PDF of US Letter pages: lines of Helvetica, an image placed at x y w h, and filled rectangles. */
export async function makePdf(pages: Page[], more: { /** Locked with a password nobody knows */ password?: boolean; /** Entries of its catalog, like an /OpenAction */ catalog?: string } = {}): Promise<Uint8Array> {
  const jpeg = await photo(400, 300, 7)
  const objs: (string | Uint8Array)[][] = []
  const add = (...parts: (string | Uint8Array)[]) => (objs.push(parts), objs.length)
  const catalog = add('')
  const tree = add('')
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  const image = add(`<< /Type /XObject /Subtype /Image /Width 400 /Height 300 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, '\nendstream')
  const black = jbig2()
  const scan = add(`<< /Type /XObject /Subtype /Image /Width 64 /Height 64 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode /Length ${black.length} >>\nstream\n`, black, '\nendstream')
  const kids: number[] = []
  for (const p of pages) {
    let ops = ''
    if (p.text?.length) ops += `BT /F1 12 Tf 72 720 Td 14 TL ${p.text.map((t) => `(${t.replace(/[()\\]/g, '')}) Tj T*`).join(' ')} ET\n`
    if (p.image) ops += `q ${p.image[2]} 0 0 ${p.image[3]} ${p.image[0]} ${p.image[1]} cm /Im1 Do Q\n`
    if (p.scan) ops += `q ${p.scan[2]} 0 0 ${p.scan[3]} ${p.scan[0]} ${p.scan[1]} cm /Im2 Do Q\n`
    for (let i = 0; i < (p.paths ?? 0); i++) ops += `${(i % 40) * 13 + 40} ${Math.floor(i / 40) * 9 + 60} 10 6 re f\n`
    const packed = p.flate ? deflateSync(ops) : null
    const content = packed ? add(`<< /Filter /FlateDecode /Length ${packed.length} >>\nstream\n`, packed, '\nendstream') : add(`<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`)
    kids.push(add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> /XObject << /Im1 ${image} 0 R /Im2 ${scan} 0 R >> >> /Contents ${content} 0 R >>`))
  }
  objs[catalog - 1] = [`<< /Type /Catalog /Pages ${tree} 0 R ${more.catalog ?? ''} >>`]
  objs[tree - 1] = [`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`]
  const enc = new TextEncoder()
  const chunks: Uint8Array[] = [enc.encode('%PDF-1.4\n%âã\n')]
  let size = chunks[0].length
  const offsets: number[] = []
  objs.forEach((parts, i) => {
    offsets.push(size)
    for (const part of [`${i + 1} 0 obj\n`, ...parts, '\nendobj\n']) {
      const b = typeof part === 'string' ? enc.encode(part) : part
      chunks.push(b)
      size += b.length
    }
  })
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R${more.password ? ` /ID [<${'ab'.repeat(16)}> <${'ab'.repeat(16)}>] /Encrypt << /Filter /Standard /V 1 /R 2 /Length 40 /P -4 /O <${'5a'.repeat(32)}> /U <${'c3'.repeat(32)}> >>` : ''} >>\nstartxref\n${size}\n%%EOF\n`
  chunks.push(enc.encode(xref))
  return new Uint8Array(Buffer.concat(chunks))
}
