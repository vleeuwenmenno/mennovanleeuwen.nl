// pdf.js and its worker, fetched the first time something needs a PDF: the PDF viewer, or a PDF
// attached in Agents (its text and page pictures are read here, in the browser). Kept out of the main bundle.

import type { PdfCanvas, PdfProgress, PdfRead } from './pdfRead.ts'

let lib: Promise<typeof import('pdfjs-dist')> | null = null

export function pdfjs() {
  lib ??= Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]).then(([m, worker]) => {
    m.GlobalWorkerOptions.workerSrc = worker.default
    return m
  })
  return lib
}

/** Pages drawn on a canvas of their own, made into a JPEG by the browser. */
const browserCanvas: PdfCanvas = {
  make(width, height) {
    if (typeof document === 'undefined') {
      const canvas = new OffscreenCanvas(width, height)
      return { canvas, context: canvas.getContext('2d') }
    }
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    return { canvas, context: canvas.getContext('2d') }
  },
  async jpeg(canvas, quality) {
    const blob = canvas instanceof HTMLCanvasElement
      ? await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', quality))
      : await (canvas as OffscreenCanvas).convertToBlob({ type: 'image/jpeg', quality })
    if (!blob) throw new Error('the page could not be drawn')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    // Give the canvas's memory back now: a phone holds only a few page-sized canvases.
    if (canvas instanceof HTMLCanvasElement) canvas.width = canvas.height = 0
    return bytes
  },
}

/**
 * A PDF to attach: its text page by page (up to 300 pages), and JPEGs of the pages that need a
 * picture (data/pdfRead.ts). Parsing runs in pdf.js's worker; only the drawing of a pictured page
 * is on this thread. Throws when it has a password, or neither text nor anything to picture.
 */
export async function readPdf(data: ArrayBuffer, onProgress?: (p: PdfProgress) => void): Promise<PdfRead> {
  const [m, { readPdfWith }] = await Promise.all([pdfjs(), import('./pdfRead.ts')])
  return readPdfWith(m, data, browserCanvas, onProgress)
}
