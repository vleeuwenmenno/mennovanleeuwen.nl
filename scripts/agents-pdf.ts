// Checks PDF attachments in Agents (README → Agents → "PDF attachments"), in two parts.
//
// 1. Reading (src/data/pdfRead.ts, the code the browser runs), here with pdf.js's Node build and
//    @napi-rs/canvas, on PDFs this script writes by hand: a text-only PDF makes no pictures; a
//    scan is pictured page by page and no longer refused; a mixed PDF pictures only its photo and
//    drawing pages, not a page with a tiny logo; the caps (30 pictured pages, the byte budget) hold
//    and the text says which pages were left out; a PDF with neither text nor pictures is refused.
// 2. The server (server/index.ts with a scratch DATA_DIR and a stand-in for Ollama): a vision
//    model gets the first 4 page pictures with the message on every turn and the rest by id
//    (view_attachment brings one into the conversation); a model that cannot see gets what the
//    vision model read off each page instead, read once and reused on the next turn; without a
//    vision model it is told so; a failed reading is said, not swallowed; the app gets page counts
//    and the page pictures, never their bytes in the thread.
//
//   node scripts/agents-pdf.ts
//   node scripts/agents-pdf.ts --write <dir>   (only writes the sample PDFs there, to try by hand)
//
// Exits 1 on any failure.

import { createRequire } from 'node:module'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { Server, check, finish } from './empires-harness.ts'
import { asPage } from './as-page.ts'
import { PDF_LIMITS, readPdfWith, type PdfCanvas, type PdfRead } from '../src/data/pdfRead.ts'

// --- PDFs, written by hand ------------------------------------------------------------------------

type Napi = { createCanvas: (w: number, h: number) => { getContext: (k: '2d') => CanvasRenderingContext2D; encode: (f: 'jpeg', q: number) => Promise<Uint8Array> } }
const napi = createRequire(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))('@napi-rs/canvas') as Napi
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')

/** A photo-like JPEG: noise over a gradient, so it does not compress to nothing. */
async function photo(w: number, h: number, seed: number): Promise<Uint8Array> {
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

type Page = { text?: string[]; image?: [number, number, number, number]; paths?: number; flate?: boolean }
/** A PDF of US Letter pages: lines of Helvetica, an image placed at x y w h, and filled rectangles. */
async function makePdf(pages: Page[]): Promise<Uint8Array> {
  const jpeg = await photo(400, 300, 7)
  const objs: (string | Uint8Array)[][] = []
  const add = (...parts: (string | Uint8Array)[]) => (objs.push(parts), objs.length)
  const catalog = add('')
  const tree = add('')
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  const image = add(`<< /Type /XObject /Subtype /Image /Width 400 /Height 300 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, '\nendstream')
  const kids: number[] = []
  for (const p of pages) {
    let ops = ''
    if (p.text?.length) ops += `BT /F1 12 Tf 72 720 Td 14 TL ${p.text.map((t) => `(${t.replace(/[()\\]/g, '')}) Tj T*`).join(' ')} ET\n`
    if (p.image) ops += `q ${p.image[2]} 0 0 ${p.image[3]} ${p.image[0]} ${p.image[1]} cm /Im1 Do Q\n`
    for (let i = 0; i < (p.paths ?? 0); i++) ops += `${(i % 40) * 13 + 40} ${Math.floor(i / 40) * 9 + 60} 10 6 re f\n`
    const content = add(`<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`)
    kids.push(add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> /XObject << /Im1 ${image} 0 R >> >> /Contents ${content} 0 R >>`))
  }
  objs[catalog - 1] = [`<< /Type /Catalog /Pages ${tree} 0 R >>`]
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
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${size}\n%%EOF\n`
  chunks.push(enc.encode(xref))
  return new Uint8Array(Buffer.concat(chunks))
}

const writeTo = process.argv.indexOf('--write')
if (writeTo > 0) {
  const { writeFileSync } = await import('node:fs')
  const dir = process.argv[writeTo + 1]
  const lines = (n: number) => [`Page ${n} of the sample has a paragraph of text here.`, 'It goes on for a few lines so the page has text.']
  writeFileSync(`${dir}/mixed.pdf`, await makePdf([{ text: lines(1), image: [520, 740, 40, 30] }, { text: lines(2), image: [100, 200, 400, 300] }, { text: lines(3) }, { text: lines(4), paths: 600 }]))
  writeFileSync(`${dir}/scan.pdf`, await makePdf(Array.from({ length: 6 }, () => ({ image: [0, 0, 612, 792] as [number, number, number, number] }))))
  process.exit(0)
}

const nodeCanvas: PdfCanvas = {
  make: (w, h) => { const canvas = napi.createCanvas(w, h); return { canvas, context: canvas.getContext('2d') } },
  jpeg: (canvas, quality) => (canvas as ReturnType<Napi['createCanvas']>).encode('jpeg', Math.round(quality * 100)),
}
const read = (pages: Page[], limits = PDF_LIMITS) => makePdf(pages).then((b) => readPdfWith(pdfjs, b, nodeCanvas, undefined, limits))
const words = (n: number) => [`Page ${n} of the report has a paragraph of text here.`, 'It goes on for a few lines so the page has text.', 'Third line.']
const pictured = (r: PdfRead) => r.pictures.map((p) => p.page).join(',')

// 1. Text only: no pictures at all.
const text = await read([{ text: words(1) }, { text: words(2) }])
check('text-only PDF: its text, page by page', text.text.includes('[page 1]\nPage 1 of the report') && text.text.includes('[page 2]\nPage 2'))
check('text-only PDF: no pictures made', text.pictures.length === 0 && text.unpictured.length === 0 && !text.text.includes(': picture'))

// 2. A scan: every page an image and no text. Pictured, not refused.
const scan = await read([{ image: [0, 0, 612, 792] }, { image: [0, 0, 612, 792] }, { image: [0, 0, 612, 792] }])
check(`scanned PDF: every page pictured (${pictured(scan)})`, pictured(scan) === '1,2,3')
check('scanned PDF: the text marks where each picture belongs', [1, 2, 3].every((n) => scan.text.includes(`[page ${n}]\n[page ${n}: picture]`)))
const jpeg = Buffer.from(scan.pictures[0].data, 'base64')
check(`scanned PDF: pictures are JPEGs about ${PDF_LIMITS.longSide} px on the long side, under the cap (${scan.pictures[0].width}×${scan.pictures[0].height}, ${jpeg.length} bytes)`, jpeg[0] === 0xff && jpeg[1] === 0xd8 && Math.max(scan.pictures[0].width, scan.pictures[0].height) === PDF_LIMITS.longSide && jpeg.length <= PDF_LIMITS.maxPicture)

// 3. Mixed: a text page with a tiny logo, a page with a photo, a text page, a page that is a drawing.
const mixed = await read([{ text: words(1), image: [520, 740, 40, 30] }, { text: words(2), image: [100, 200, 400, 300] }, { text: words(3) }, { text: words(4), paths: 600 }, { text: ['3'] }])
check(`mixed PDF: only the photo and drawing pages pictured, not the logo or blank page (${pictured(mixed)})`, pictured(mixed) === '2,4')
check('mixed PDF: its text is all there, with the picture marks', mixed.text.includes('[page 1]\nPage 1') && mixed.text.includes('[page 2: picture]') && mixed.text.includes('[page 4: picture]') && !mixed.text.includes('[page 1: picture]'))

// 4. The caps: 30 pictured pages, the rest said in the text; and the byte budget.
const many = await read(Array.from({ length: 33 }, () => ({ image: [0, 0, 612, 792] as [number, number, number, number] })))
check(`caps: ${PDF_LIMITS.maxPictures} pages pictured of 33 (${many.pictures.length})`, many.pictures.length === PDF_LIMITS.maxPictures && many.unpictured.join(',') === '31,32,33')
check('caps: the text says which pages were not pictured, and why', many.text.includes('[page 31: it has a picture or drawing that was not kept (over the limit of 30 pictured pages)]') && many.text.includes('[page 30: picture]'))
check(`caps: the pictures stay within the budget (${many.pictures.reduce((n, p) => n + p.data.length, 0)} characters)`, many.pictures.reduce((n, p) => n + p.data.length, 0) <= PDF_LIMITS.pictureBudget)
const tight = await read(Array.from({ length: 6 }, () => ({ image: [0, 0, 612, 792] as [number, number, number, number] })), { ...PDF_LIMITS, pictureBudget: 400_000 })
check(`budget: pages over a small budget are left out (${pictured(tight)} pictured, ${tight.unpictured.join(',')} not)`, tight.pictures.length >= 1 && tight.unpictured.length >= 1 && tight.pictures.reduce((n, p) => n + p.data.length, 0) <= 400_000 && tight.text.includes('over the size limit'))

// 5. Neither text nor pictures: refused, plainly.
const blank = await read([{}, {}]).then(() => 'read', (e: Error) => e.message)
check(`blank PDF: refused (${blank})`, blank === 'it has no text or pictures in it')
const notPdf = await readPdfWith(pdfjs, new TextEncoder().encode('not a pdf'), nodeCanvas).then(() => 'read', (e: Error) => e.message)
check('not a PDF: refused', notPdf === 'it could not be read as a PDF')

// --- The server -----------------------------------------------------------------------------------

type Message = { role: string; content: string; images?: string[]; tool_calls?: unknown[]; tool_name?: string }
type ChatBody = { model: string; messages: Message[]; stream?: boolean }
const VISION = 'pdf-vision'
const BLIND = 'pdf-blind'
const mains: ChatBody[] = []
const reads: ChatBody[] = []
let failReads = false
const json = (res: ServerResponse, body: unknown, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
const stream = (res: ServerResponse, model: string, message: Record<string, unknown>) => {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
  res.write(`${JSON.stringify({ model, message: { role: 'assistant', content: '', ...message }, done: false })}\n`)
  res.end(`${JSON.stringify({ model, message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 100, eval_count: 10 })}\n`)
}
function chat(body: ChatBody, res: ServerResponse) {
  if (body.stream === false) return json(res, { model: body.model, message: { role: 'assistant', content: '{"title":"PDF check"}' }, done: true })
  if (body.messages[0]?.content.startsWith('You read one page of a PDF')) {
    reads.push(body)
    if (failReads) return json(res, { error: 'the vision model is down' }, 500)
    const page = /Page (\d+) of the PDF/.exec(body.messages[1].content)?.[1]
    return stream(res, body.model, { content: `TRANSCRIPT of page ${page} (${body.messages[1].images?.length ?? 0} picture)\nFigures: a photo.` })
  }
  mains.push(body)
  const all = body.messages.map((m) => m.content).join('\n')
  const asked = [...body.messages].reverse().find((m) => m.role === 'user' && !m.content.startsWith('(A note'))?.content ?? ''
  if (asked.includes('SCENARIO view') && body.messages.at(-1)?.role === 'user' && !body.messages.some((m) => m.role === 'tool')) {
    const id = /picture (attachment:\d+:\d+:p6), not attached/.exec(all)?.[1] ?? 'attachment:1:0:p6'
    return stream(res, body.model, { tool_calls: [{ function: { name: 'view_attachment', arguments: { id } } }] })
  }
  return stream(res, body.model, { content: 'ANSWER' })
}
const ollama = createServer((req: IncomingMessage, res: ServerResponse) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    if (path === '/api/tags') return json(res, { models: [{ name: VISION }, { name: BLIND }] })
    if (path === '/api/show') {
      const name = (JSON.parse(raw) as { model: string }).model
      return json(res, { capabilities: ['completion', 'tools', ...(name === VISION ? ['vision'] : [])], model_info: { 'test.context_length': 1_000_000 } })
    }
    if (path === '/api/chat') return chat(JSON.parse(raw) as ChatBody, res)
    res.writeHead(404).end()
  })
})
await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r))
const server = new Server({ OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as { port: number }).port}`, OLLAMA_API_KEY: 'fake-key', GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1' })
process.env.DATA_DIR = server.data
const { database, encrypt, sha256 } = await import('../server/db.ts')
const sid = randomBytes(24).toString('hex')
const now = Date.now()
database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (1, 1, ?, ?, ?, ?)').run('pdf-check', encrypt('none'), now, now)
database().prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 1, ?, ?)').run(sha256(sid), now, now + 86400_000)
await server.start()

const call = async (method: string, path: string, body?: unknown) => fetch(`${server.origin}${path}`, { method, headers: { Cookie: `mvlos_sid=${sid}`, ...(await asPage(sid)), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
const api = async (method: string, path: string, body?: unknown) => {
  const res = await call(method, path, body)
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return res
}
type Saved = { id: number; role: string; content: string; attachments?: { name: string; kind: string; pdf?: { pages: number; pictured: number[]; transcribed?: number; failed?: number }; text?: string; data?: string }[] }
const newThread = async (model: string) => ((await (await api('POST', '/api/agents/threads', { model, mode: 'quick', tools: [] })).json()) as { id: string }).id
const say = async (id: string, text: string, attachments?: unknown[]) => (await api('POST', `/api/agents/threads/${id}/messages`, { text, ...(attachments ? { attachments } : {}) })).text()
const thread = async (id: string) => ((await (await api('GET', `/api/agents/threads/${id}`)).json()) as { messages: Saved[] }).messages
const settings = (value: Record<string, unknown>) => api('PUT', '/api/state/agents', { value })

// The attachment as the browser sends it: a scan of 6 pages, read by the same code as above.
const six = await read(Array.from({ length: 6 }, () => ({ image: [0, 0, 612, 792] as [number, number, number, number] })))
const file = { name: 'scan.pdf', source: 'This computer', kind: 'text', mime: 'application/pdf', size: 1234, text: six.text, pdf: { pages: six.pages, pictures: six.pictures } }
const userOf = (b: ChatBody) => b.messages.find((m) => m.role === 'user' && m.content.includes('<attachment name="scan.pdf"'))

try {
  // A vision model: the first 4 page pictures go with the message, the others by id.
  const v = await newThread(VISION)
  await say(v, 'what is in this scan?', [file])
  let u = userOf(mains.at(-1)!)
  check(`vision: the first ${PDF_LIMITS.inline} page pictures go with the message (${u?.images?.length})`, u?.images?.length === PDF_LIMITS.inline && u.images[0] === six.pictures[0].data && u.images[3] === six.pictures[3].data)
  check('vision: the text says which pictures are attached and how to get the rest', /\[page 1: picture attachment:\d+:0:p1, attached to this message as picture 1\]/.test(u?.content ?? '') && /\[page 5: picture attachment:\d+:0:p5, not attached to save room: call view_attachment/.test(u?.content ?? ''))
  check('vision: the attachment tag says the pages and pictures', u?.content.includes('pages="6" pictured="6"') === true)
  check('vision: view_attachment is offered', JSON.stringify((mains.at(-1) as { tools?: unknown[] }).tools ?? []).includes('"view_attachment"'))
  const first = u?.content
  await say(v, 'and again?')
  u = userOf(mains.at(-1)!)
  check('vision: on the next turn the same message is sent the same (cache-stable), still 4 pictures', u?.content === first && u?.images?.length === PDF_LIMITS.inline)
  let msgs = await thread(v)
  const sent = msgs.find((m) => m.role === 'user' && m.attachments?.length)!
  const chip = sent.attachments![0]
  check(`the app gets the page count and pictured pages, not the bytes (${JSON.stringify(chip.pdf)})`, chip.pdf?.pages === 6 && chip.pdf.pictured.join(',') === '1,2,3,4,5,6' && !('pictures' in (chip.pdf as object)) && chip.text === undefined && !JSON.stringify(msgs).includes(six.pictures[0].data.slice(0, 200)))
  const page = await call('GET', `/api/agents/threads/${v}/messages/${sent.id}/attachments/0/pages/2`)
  const bytes = Buffer.from(await page.arrayBuffer())
  check('a page picture loads from its own address', page.status === 200 && page.headers.get('content-type') === 'image/jpeg' && bytes.equals(Buffer.from(six.pictures[1].data, 'base64')))
  const none = await call('GET', `/api/agents/threads/${v}/messages/${sent.id}/attachments/0/pages/9`)
  check('a page that was not pictured: 404', none.status === 404)
  // view_attachment brings page 6 into the conversation.
  await say(v, 'SCENARIO view the last page')
  const after = mains.at(-1)!
  const tool = after.messages.find((m) => m.role === 'tool' && m.tool_name === 'view_attachment')
  const note = after.messages.find((m) => m.role === 'user' && m.content.includes('Pages of a PDF the user attached'))
  check('view_attachment: the result names the page', tool?.content.includes('"page":6') === true && tool.content.includes('scan.pdf'))
  check('view_attachment: the page picture comes after the result', note?.images?.length === 1 && note.images[0] === six.pictures[5].data)
  msgs = await thread(v)
  check('view_attachment: the picture is kept on the tool message (shown under the call)', msgs.some((m) => m.role === 'tool' && m.attachments?.[0]?.kind === 'image' && m.attachments[0].name === 'scan page 6.jpg'))
  const bad = await call('POST', `/api/agents/threads/${v}/messages`, { text: 'x', attachments: [{ ...file, pdf: { pages: 6, pictures: [{ ...six.pictures[0], data: 'bm90IGEgcGljdHVyZQ==' }] } }] })
  check('the server refuses a page picture that is not a JPEG or PNG', bad.status === 400 && /not a JPEG or PNG/.test(await bad.text()))
  const tiny = Buffer.from(await photo(16, 16, 3)).toString('base64')
  const tooMany = await call('POST', `/api/agents/threads/${v}/messages`, { text: 'x', attachments: [{ ...file, pdf: { pages: 40, pictures: Array.from({ length: 31 }, (_, i) => ({ page: i + 1, mime: 'image/jpeg', data: tiny, width: 16, height: 16 })) } }] })
  check('the server refuses more than 30 page pictures', tooMany.status === 400 && /page pictures are not as expected/.test(await tooMany.text()))

  // A model that cannot see, with a vision model set up: each page read once, then reused.
  await settings({ checkModel: VISION })
  const b = await newThread(BLIND)
  const before = reads.length
  await say(b, 'what is in this scan?', [file])
  u = userOf(mains.at(-1)!)
  check(`blind: each pictured page was read once by the vision model (${reads.length - before} reads)`, reads.length - before === 6 && reads.slice(before).every((r) => r.model === VISION && r.messages[1].images?.length === 1))
  check('blind: no pictures go to it', !mains.at(-1)!.messages.some((m) => m.images?.length))
  check('blind: what was read stands in each picture\'s place', [1, 2, 3, 4, 5, 6].every((n) => u?.content.includes(`[page ${n}: picture attachment:`) && u.content.includes(`read off it]\n<page_picture>\nTRANSCRIPT of page ${n} (1 picture)`)) === true)
  const blindFirst = u?.content
  await say(b, 'and again?')
  u = userOf(mains.at(-1)!)
  check('blind: the next turn reuses what was read (no new reads, same text)', reads.length - before === 6 && u?.content === blindFirst)
  msgs = await thread(b)
  check('blind: the chip says the pages were read', msgs.find((m) => m.attachments?.length)?.attachments?.[0].pdf?.transcribed === 6)

  // Reading fails: said in the picture's place and on the chip, not swallowed.
  failReads = true
  const f = await newThread(BLIND)
  await say(f, 'what is in this one?', [file])
  u = userOf(mains.at(-1)!)
  check('failed reading: the model is told it could not be read', /could not be read for you \(pdf-vision: .*\), so what it shows is unknown/.test(u?.content ?? ''))
  msgs = await thread(f)
  check(`failed reading: the chip says so (${JSON.stringify(msgs.find((m) => m.attachments?.length)?.attachments?.[0].pdf)})`, (msgs.find((m) => m.attachments?.length)?.attachments?.[0].pdf?.failed ?? 0) > 0)
  const tried = reads.length
  await say(f, 'and now?')
  check('failed reading: not tried again on every turn', reads.length === tried)
  failReads = false

  // No vision model set up: told plainly.
  await settings({})
  const n = await newThread(BLIND)
  const none2 = reads.length
  await say(n, 'and this?', [file])
  u = userOf(mains.at(-1)!)
  check('no vision model: nothing is read, and the model is told none is set up', reads.length === none2 && /no model that can is set up to read it for you/.test(u?.content ?? ''))
  // An ordinary text PDF (no pdf field) and old stored messages are as before.
  const plain = await newThread(VISION)
  await say(plain, 'and a text one', [{ name: 'notes.pdf', source: 'This computer', kind: 'text', mime: 'application/pdf', size: 10, text: text.text }])
  const p = mains.at(-1)!.messages.find((m) => m.content.includes('notes.pdf'))
  check('text-only PDF: sent as its text, as before', p?.content.includes(`<attachment name="notes.pdf" from="This computer">\n${text.text}\n</attachment>`) === true && !p.images)
} finally {
  await server.stop()
  ollama.close()
}
finish()
