// Reading a PDF to attach in Agents (README → Agents → "PDF attachments"): its text page by page,
// and a picture (a JPEG) of only the pages whose content is not all in that text: a scanned page
// (no text, something painted), a page with a photo, chart or diagram that is not a tiny logo, or a
// page that is mostly vector drawing. Pure: it gets pdf.js and a canvas maker from its caller, so
// the browser (data/pdfjs.ts), the browser sidecar (browser/server.ts, for PDFs in Seafile, a few
// pages at a time) and scripts/agents-pdf.ts (Node) run the same code.

import type * as PdfJs from 'pdfjs-dist'
import { PDF_LIMITS } from './pdfLimits.ts'

type PdfLib = Pick<typeof PdfJs, 'getDocument' | 'OPS'>

export { PDF_LIMITS }

export type PdfPicture = { page: number; mime: 'image/jpeg'; data: string; width: number; height: number }
export type PdfRead = {
  /** The text, `[page N]` before each page and `[page N: picture]` where its picture belongs */
  text: string
  pages: number
  /** Pages read (the first maxPages) */
  read: number
  pictures: PdfPicture[]
  /** Pages that wanted a picture but are over the caps */
  unpictured: number[]
}
export type PdfProgress = { phase: 'reading' | 'pictures'; done: number; total: number }

/** Where a page is drawn and how it becomes a JPEG: a DOM canvas in the browser, @napi-rs/canvas in Node. */
export type PdfCanvas = {
  make: (width: number, height: number) => { canvas: unknown; context: unknown }
  jpeg: (canvas: unknown, quality: number) => Promise<Uint8Array>
}

export type PageLook = { text: number; image: number; paths: number }

type Matrix = [number, number, number, number, number, number]
const times = (m: Matrix, n: number[]): Matrix => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]]
const area = (m: Matrix) => Math.abs(m[0] * m[3] - m[1] * m[2])

/**
 * What a page paints, from its operator list: the largest image as a share of the page (an image is
 * drawn into the unit square, so its size is the transform's), and how many vector paths it has.
 */
export function pageLook(ops: PdfLib['OPS'], fns: number[], args: unknown[][], pageArea: number): { image: number; paths: number } {
  let ctm: Matrix = [1, 0, 0, 1, 0, 0]
  const stack: Matrix[] = []
  let image = 0, paths = 0
  const seen = (share: number) => { if (share > image) image = share }
  for (let i = 0; i < fns.length; i++) {
    const fn = fns[i], a = args[i] ?? []
    if (fn === ops.save) stack.push(ctm)
    else if (fn === ops.restore) ctm = stack.pop() ?? ctm
    else if (fn === ops.transform) ctm = times(ctm, a as number[])
    else if (fn === ops.paintFormXObjectBegin) {
      stack.push(ctm)
      if (Array.isArray(a[0]) && a[0].length === 6) ctm = times(ctm, a[0] as number[])
    } else if (fn === ops.paintFormXObjectEnd) ctm = stack.pop() ?? ctm
    else if (fn === ops.paintImageXObject || fn === ops.paintInlineImageXObject || fn === ops.paintImageMaskXObject) seen(area(ctm) / pageArea)
    else if (fn === ops.paintImageXObjectRepeat) seen((area(ctm) * Math.abs(Number(a[1]) * Number(a[2]))) / pageArea)
    else if (fn === ops.constructPath) paths++
  }
  return { image, paths }
}

/** Whether a page needs a picture: its text alone does not carry it. */
export function needsPicture(look: PageLook, limits = PDF_LIMITS): boolean {
  if (look.image >= limits.minImageShare || look.paths >= limits.drawingPaths) return true
  return look.text < limits.minText && (look.image > 0 || look.paths >= limits.blankPaths)
}

const base64 = (bytes: Uint8Array) => {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** A PDF opened. `options`: more of pdf.js's own (where its fonts and decoders are). Throws when it has a password or is not a PDF. */
export async function openPdf(m: PdfLib, data: ArrayBuffer | Uint8Array, options: Record<string, unknown> = {}): Promise<{ doc: PdfJs.PDFDocumentProxy; close: () => void }> {
  const task = m.getDocument({ ...options, data: data instanceof Uint8Array ? data : new Uint8Array(data) })
  const close = () => void task.destroy()
  try {
    return { doc: await task.promise, close }
  } catch (e) {
    close()
    throw new Error((e as Error).name === 'PasswordException' ? 'it has a password' : 'it could not be read as a PDF')
  }
}

/** One page's text, how many letters that is, and whether the page needs a picture beside it. */
export async function readPage(m: PdfLib, doc: PdfJs.PDFDocumentProxy, n: number, limits = PDF_LIMITS): Promise<{ text: string; letters: number; wanted: boolean }> {
  const page = await doc.getPage(n)
  try {
    const content = await page.getTextContent()
    let text = ''
    for (const item of content.items) if ('str' in item) text += item.str + (item.hasEOL ? '\n' : '')
    const letters = text.replace(/\s/g, '').length
    const ops = await page.getOperatorList()
    const [x0, y0, x1, y1] = page.view
    const look = pageLook(m.OPS, ops.fnArray, ops.argsArray as unknown[][], Math.max(1, Math.abs((x1 - x0) * (y1 - y0))))
    return { text: text.replace(/[ \t]+\n/g, '\n').trim(), letters, wanted: needsPicture({ text: letters, ...look }, limits) }
  } finally {
    page.cleanup()
  }
}

/**
 * Reads a PDF: its text, and pictures of the pages that need one within the caps. Throws when it
 * has a password or is not a PDF, and when it has neither text nor a page that could be pictured.
 */
export async function readPdfWith(m: PdfLib, data: ArrayBuffer | Uint8Array, draw: PdfCanvas, onProgress?: (p: PdfProgress) => void, limits = PDF_LIMITS): Promise<PdfRead> {
  const { doc, close } = await openPdf(m, data)
  try {
    const read = Math.min(doc.numPages, limits.maxPages)
    const texts: string[] = []
    const wanted: number[] = []
    for (let i = 1; i <= read; i++) {
      const page = await readPage(m, doc, i, limits)
      texts.push(page.text)
      if (page.wanted) wanted.push(i)
      onProgress?.({ phase: 'reading', done: i, total: read })
    }
    const pictures: PdfPicture[] = []
    const unpictured: number[] = []
    let budget = limits.pictureBudget
    for (const n of wanted) {
      if (pictures.length >= limits.maxPictures) { unpictured.push(n); continue }
      onProgress?.({ phase: 'pictures', done: pictures.length + unpictured.length, total: wanted.length })
      // A fair share of what is left of the budget, so 30 heavy pages all fit, smaller, rather than the first few big.
      const slots = Math.min(wanted.length - pictures.length - unpictured.length, limits.maxPictures - pictures.length)
      const picture = await pagePicture(doc, n, draw, limits, Math.min(limits.maxPicture, Math.floor((budget * 3) / 4 / Math.max(1, slots)))).catch(() => null)
      if (!picture) { unpictured.push(n); continue }
      budget -= picture.data.length
      pictures.push(picture)
    }
    if (wanted.length) onProgress?.({ phase: 'pictures', done: wanted.length, total: wanted.length })
    const pictured = new Set(pictures.map((p) => p.page))
    const skipped = new Set(unpictured)
    const why = pictures.length >= limits.maxPictures ? `over the limit of ${limits.maxPictures} pictured pages` : 'over the size limit for page pictures'
    const text = texts
      .map((t, i) => {
        const n = i + 1
        const mark = pictured.has(n) ? `[page ${n}: picture]` : skipped.has(n) ? `[page ${n}: it has a picture or drawing that was not kept (${why})]` : ''
        return [`[page ${n}]`, t, mark].filter(Boolean).join('\n')
      })
      .join('\n\n')
    if (!texts.some(Boolean) && !pictures.length) throw new Error(wanted.length ? 'its pages could not be pictured' : 'it has no text or pictures in it')
    return { text, pages: doc.numPages, read, pictures, unpictured }
  } finally {
    close()
  }
}

/** One page as a JPEG of at most `max` bytes: smaller and softer until it fits, or null. */
export async function pagePicture(doc: PdfJs.PDFDocumentProxy, n: number, draw: PdfCanvas, limits: typeof PDF_LIMITS, max: number): Promise<PdfPicture | null> {
  if (max < 20_000) return null
  const page = await doc.getPage(n)
  try {
    const base = page.getViewport({ scale: 1 })
    let side = limits.longSide
    for (let attempt = 0; attempt < 4; attempt++) {
      const scale = side / Math.max(base.width, base.height)
      const viewport = page.getViewport({ scale })
      const width = Math.max(1, Math.round(viewport.width)), height = Math.max(1, Math.round(viewport.height))
      const { canvas, context } = draw.make(width, height)
      // Drawn through the context (pdf.js takes its canvas from it): a DOM canvas's or @napi-rs/canvas's.
      await page.render({ canvasContext: context as CanvasRenderingContext2D, viewport, background: 'white' } as unknown as Parameters<typeof page.render>[0]).promise
      for (const quality of attempt ? [0.7, 0.55] : [limits.quality, 0.65]) {
        const bytes = await draw.jpeg(canvas, quality)
        if (bytes.length <= max) return { page: n, mime: 'image/jpeg', data: base64(bytes), width, height }
      }
      side = Math.round(side * 0.75)
    }
    return null
  } finally {
    page.cleanup()
  }
}
