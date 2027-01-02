// The Agents message queue, and Send now above all: whatever the agent is doing when a queued message
// is sent, it ends up in the thread and in every window exactly once, in order, with its files, and
// nothing keeps waiting. In the repository's muted headless Chromium (a phone, touch) against its own
// Vite dev server, with a scratch DATA_DIR, a test account, a stand-in model and a stand-in OpenAI:
//
// Then steering (a message read at the agent's next step) and the send button while it works: what it
// says and does, its menu with a mouse, a finger and the keyboard, on wide and narrow screens. What the
// models are sent is checked in agents-steer.ts. Then Compact and send, and Compact now: when the button
// says so, that sending then does it, and that nothing else does.
//
//   pnpm check:agents-queue        (QUEUE_PORT=5271 by default; QUEUE_ONLY=<part of a name> for some;
//                                   QUEUE_SHOTS=<folder> keeps pictures of the send button)

import { randomBytes, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { asPage } from './as-page.ts'

const PORT = Number(process.env.QUEUE_PORT ?? 5271)
if (PORT < 5170 || PORT > 5299) throw new Error('Use a port in 5170–5299')
const data = mkdtempSync(join(tmpdir(), 'mvlos-agents-queue-'))
process.env.DATA_DIR = data
const { database, encrypt, sha256 } = await import('../server/db.ts')
const { launch, newPage, sleep } = await import('./perf/cdp.ts')

let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra))
  if (!ok) failed++
}

const now = Date.now()
const sid = randomBytes(24).toString('hex')
const db = database()
db.exec('PRAGMA busy_timeout = 5000')
db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (1, 1, ?, ?, ?, ?)').run('queue-check', encrypt('none'), now, now)
db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 1, ?, ?)').run(sha256(sid), now, now + 86400_000)
db.prepare('INSERT INTO integrations (user_id, name, secret, created_at) VALUES (1, ?, ?, ?)').run('ollama', encrypt('fixture-key'), now)

// --- the stand-ins ----------------------------------------------------------------------------------
// The model goes by the first word of your last message: "Stream" writes for a long time ("Short": a
// few seconds), "Search", "Draw", "Allow" and "Form" call a tool, anything else is answered at once. A search and a picture
// never come back (a search does for "Step": once `letGo` says so), and a summary takes `summaryMs`.
let summaryMs = 0
const DOT = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
let holding: (() => void)[] = []
/** The searches and pictures under way come back. */
const letGo = () => holding.splice(0).forEach((f) => f())
const CALLS: Record<string, { name: string; arguments: Record<string, unknown> }> = {
  Search: { name: 'web_search', arguments: { query: 'lanterns' } },
  Step: { name: 'web_search', arguments: { query: 'step by step' } },
  Draw: { name: 'gpt_image', arguments: { prompt: 'A red lantern', size: 'square' } },
  Allow: { name: 'create_thread', arguments: { title: 'Another', message: 'Go on there' } },
  Form: { name: 'ask_user', arguments: { title: 'Which one?', questions: [{ id: 'a', type: 'text', label: 'Which?' }] } },
}
const standIn = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', async () => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    const json = (body: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    if (path === '/api/me') return json({ ok: true })
    if (path === '/v1/models') return json({ data: [] })
    if (path === '/api/tags') return json({ models: [{ name: 'fixture' }, { name: 'little' }, { name: 'deepseek-v4.1-flash' }] })
    if (path === '/api/show') return json({ capabilities: ['completion', 'tools'], model_info: { 'x.context_length': /little|deepseek/.test(raw) ? 40_000 : 1_000_000 } })
    // Still working on it, until it is let go.
    if (path === '/api/web_search') return void holding.push(() => json({ results: [{ title: 'Found', url: 'https://found.example/', content: 'Something' }] }))
    if (path === '/v1/images/generations') return void holding.push(() => json({ data: [{ b64_json: DOT }] }))
    if (path !== '/api/chat') return res.writeHead(404).end()
    const body = JSON.parse(raw) as { stream?: boolean; messages: { role: string; content: string }[] }
    if (!body.stream) return json({ message: { role: 'assistant', content: 'A title' }, done: true })
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
    const say = (message: object) => void res.write(`${JSON.stringify({ message: { role: 'assistant', content: '', ...message }, done: false })}\n`)
    const end = () => void res.end(`${JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 10, eval_count: 10 })}\n`)
    if (body.messages[0]?.content.startsWith('You compact a conversation')) {
      await sleep(summaryMs)
      return say({ content: 'What was said so far.' }), end()
    }
    const at = body.messages.map((m) => m.role === 'user' && !/^(\[|\(A note from the app)/.test(m.content)).lastIndexOf(true)
    const asked = body.messages[at]?.content ?? ''
    const call = body.messages.slice(at + 1).some((m) => m.role === 'tool' && !m.content.includes('was not loaded')) ? undefined : CALLS[asked.split(' ')[0]]
    if (call) say({ tool_calls: [{ function: call }] })
    else if (/^(Stream|Short)/.test(asked)) for (let i = 1; i <= (asked.startsWith('Short') ? 25 : 300) && !res.destroyed; i++) say({ content: `Written ${i}.\n\n` }), await sleep(150)
    else say({ content: `Answer to: ${asked.slice(0, 40)}` })
    end()
  })
})
await new Promise<void>((r) => standIn.listen(0, '127.0.0.1', r))
const fake = `http://127.0.0.1:${(standIn.address() as { port: number }).port}`

// --- the server -------------------------------------------------------------------------------------
const vite = spawn('./node_modules/.bin/vite', ['--port', String(PORT), '--strictPort'], {
  env: { ...process.env, DATA_DIR: data, GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_USERS: 'nobody', MC_WATCH: 'off', OLLAMA_URL: fake, OPENAI_URL: fake },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
})
const stopVite = () => {
  try {
    process.kill(-vite.pid!, 'SIGTERM')
  } catch {
    vite.kill()
  }
}
let log = ''
vite.stdout.on('data', (d) => (log += d))
vite.stderr.on('data', (d) => (log += d))
const origin = `http://127.0.0.1:${PORT}`
for (let i = 0; i < 150 && !/ready/.test(log) && vite.exitCode === null; i++) await sleep(200)
if (!/ready/.test(log) || vite.exitCode !== null) {
  stopVite()
  throw new Error(`vite did not start:\n${log}`)
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => (stopVite(), process.exit(1)))

const api = async <T = any>(method: string, path: string, body?: unknown): Promise<T> => {
  const res = await fetch(origin + path, { method, headers: { Cookie: `mvlos_sid=${sid}`, ...(await asPage(sid)), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return (await res.json()) as T
}

const addMessage = db.prepare('INSERT INTO agent_messages (thread_id, role, content, created_at) VALUES (?, ?, ?, ?)')
let made = 0
/** A thread with `turns` short turns in it already. */
const newThread = (title: string, { turns = 1, model = 'fixture', filler = '' } = {}) => {
  const id = randomUUID()
  db.prepare("INSERT INTO agent_threads (id, user_id, title, mode, model, permission, archived, quick, created_at, updated_at, tools, title_source) VALUES (?, 1, ?, 'quick', ?, 'default', 0, 0, ?, ?, ?, 'user')").run(id, title, model, now, now + ++made, JSON.stringify(['web', 'threads', 'gpt_images']))
  for (let i = 0; i < turns; i++) addMessage.run(id, 'user', `Earlier question ${i}`, now - 1000), addMessage.run(id, 'assistant', `Earlier answer ${i}. ${filler}`, now - 1000)
  return id
}
const row = (id: string) => db.prepare('SELECT queue, turn_at, interrupted FROM agent_threads WHERE id = ?').get(id) as { queue: string | null; turn_at: number | null; interrupted: string | null }
/** Your messages in the thread as the server has it, since the made-up ones. */
const yours = (id: string) => (db.prepare("SELECT content FROM agent_messages WHERE thread_id = ? AND role = 'user' AND content NOT LIKE 'Earlier question%' ORDER BY id").all(id) as { content: string }[]).map((m) => m.content)
const queued = (id: string) => (JSON.parse(row(id).queue ?? '[]') as { text: string }[]).map((q) => q.text)
const until = async (what: () => boolean | Promise<boolean>, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) if (await what()) return true
  return false
}

// In the page: __late holds the answer to a Send now back, __dead leaves the open streams hanging (a
// phone that slept: nothing comes any more, and nothing says so) and __cut breaks them off.
const INJECT = `
document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '.notices{display:none!important}'; document.head.append(s) })
window.__late = 0; window.__streams = []; window.__rooms = 0
const fetch0 = window.fetch
window.fetch = async (...a) => {
  const url = String(a[0]?.url ?? a[0])
  if (url.includes('/room?')) window.__rooms++
  const res = await fetch0(...a)
  if (/\\/queue\\/[^/]+\\/send$/.test(url) && window.__late) await new Promise((r) => setTimeout(r, window.__late))
  if (!/\\/threads\\/[^/]+\\/(follow|messages|retry)(\\?|$)/.test(url) || !res.body) return res
  const from = res.body.getReader()
  let mode = ''
  const body = new ReadableStream({
    start(c) {
      window.__streams.push({ dead() { mode = 'dead' }, cut() { if (!mode) { mode = 'cut'; c.error(new TypeError('network error')) } } })
      a[1]?.signal?.addEventListener('abort', () => { try { c.error(new DOMException('Aborted', 'AbortError')) } catch {} })
      void (async () => { try { for (;;) { const { done, value } = await from.read(); if (done && !mode) return c.close(); if (done || mode === 'cut') return; if (!mode) c.enqueue(value) } } catch (e) { if (!mode) try { c.error(e) } catch {} } })()
    },
    cancel(e) { void from.cancel(e) },
  })
  return new Response(body, { status: res.status, headers: res.headers })
}
`

const only = process.env.QUEUE_ONLY
let browser: Awaited<ReturnType<typeof launch>> | null = null
try {
  browser = await launch(1280, 900)
  await api('PUT', '/api/agents/openai/key', { key: 'sk-test-fixture' })
  const pages = new Set<Awaited<ReturnType<typeof newPage>>>()
  const open = async (id: string, phone = true) => {
    const page = await newPage(browser!, phone ? 390 : 1280, phone ? 844 : 900, INJECT)
    for (const [name, value] of [['mvlos_sid', sid], ['mvlos_login', 'queue-check'], ['mvlos_uid', '1'], ['mvlos_cache_purge', '2']]) await page.send('Network.setCookie', { name, value, url: origin })
    await page.send('Network.setBypassServiceWorker', { bypass: true })
    if (phone) {
      await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    }
    pages.add(page)
    await page.send('Page.navigate', { url: `${origin}/agents/${id}` })
    await page.waitFor(`!!document.querySelector('.agt-scroll [data-msg]')`, 40_000)
    await sleep(500)
    return page
  }
  type Page = Awaited<ReturnType<typeof open>>
  /** What is on screen of yours: the saved messages in order, the queue, and one on its way. */
  const shown = (page: Page) =>
    page.eval<{ sent: string[]; queue: string[]; sending: string[] }>(`(() => {
      const all = (q) => [...document.querySelectorAll('.agt-scroll ' + q)].map((e) => e.querySelector('.agt-user-text')?.textContent.trim() ?? '')
      return { sent: all('.agt-user-wrap[data-msg]').filter((t) => !t.startsWith('Earlier question')), queue: all('[data-queued]'), sending: all('[data-sending]') }
    })()`)
  const submit = async (page: Page, text: string) => {
    await page.eval(`(() => { const t = document.querySelector('.agt-composer textarea'); t.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${JSON.stringify(text)}); t.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await sleep(80)
    await page.eval(`document.querySelector('.agt-composer .agt-send:not(.is-stop)').click()`)
    await sleep(150)
  }
  const press = (page: Page, text: string, label: string) =>
    page.eval(`(() => { const q = [...document.querySelectorAll('[data-queued]')].find((e) => e.textContent.includes(${JSON.stringify(text)})); const b = [...q.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)}); b.click() })()`)
  const sendNow = (page: Page, text: string) => press(page, text, 'Send now')
  const saw = (page: Page, text: string) => page.waitFor(`document.querySelector('.agt-scroll').textContent.includes(${JSON.stringify(text)})`, 10_000)
  /** Every one of `want` is in the thread and in each window once, in order, with only `left` still queued; and after a reload. */
  const settled = async (name: string, id: string, pages: Page[], want: string[], left: string[] = []) => {
    const good = async (p: Page) => {
      const s = await shown(p)
      return JSON.stringify([s.sent, s.queue, s.sending]) === JSON.stringify([want, left, []])
    }
    await until(async () => JSON.stringify(yours(id)) === JSON.stringify(want) && (await Promise.all(pages.map(good))).every(Boolean))
    await sleep(400)
    check(`${name}: in the thread on the server, once and in order`, JSON.stringify([yours(id), queued(id)]) === JSON.stringify([want, left]), { thread: yours(id), queue: queued(id), ended: row(id).interrupted })
    for (const [i, p] of pages.entries()) check(`${name}: ${i ? 'and in the other window' : 'in the window'}, not queued or on its way any more`, await good(p), await shown(p))
    await pages[0].send('Page.reload')
    await sleep(500)
    await pages[0].waitFor(`!!document.querySelector('.agt-scroll [data-msg]')`, 40_000)
    await sleep(300)
    // (What is before a long turn comes when you scroll up.)
    const s = await shown(pages[0])
    check(`${name}: and after a reload`, s.sent.length > 0 && JSON.stringify([s.sent, s.queue, s.sending]) === JSON.stringify([want.slice(-s.sent.length), left, []]), s)
  }
  const cases: [string, (name: string) => Promise<void>][] = []
  const scenario = (name: string, run: (name: string) => Promise<void>) => void cases.push([name, run])
  /** A thread open on the phone, asked `first` there, with `queue` waiting. */
  const at = async (first: string, queue: string[], seen: string | null, o: Parameters<typeof newThread>[1] = {}) => {
    const id = newThread(`Thread ${made}`, o)
    const page = await open(id)
    await submit(page, first)
    if (seen) await saw(page, seen)
    await until(() => yours(id).length === 1)
    for (const q of queue) await submit(page, q)
    if (queue.length) await until(async () => (await shown(page)).queue.length === queue.length)
    return { id, page }
  }

  scenario('while it writes', async (name) => {
    const { id, page } = await at('Stream one', ['two', 'three', 'four'], 'Written 3.')
    // The second of three goes ahead of the others; the rest follow by themselves.
    await sendNow(page, 'three')
    await settled(name, id, [page], ['Stream one', 'three', 'two', 'four'])
  })
  scenario('while it writes, opened later', async (name) => {
    const { id, page } = await at('Stream one', ['two'], 'Written 3.')
    await page.close()
    const again = await open(id)
    await saw(again, 'Written')
    await sendNow(again, 'two')
    await settled(name, id, [again], ['Stream one', 'two'])
  })
  scenario('while a tool runs', async (name) => {
    const { id, page } = await at('Search one', ['two'], 'lanterns')
    await sendNow(page, 'two')
    await settled(name, id, [page], ['Search one', 'two'])
  })
  scenario('while a picture is drawn', async (name) => {
    const { id, page } = await at('Draw one', [], null)
    await page.waitFor(`!!document.querySelector('.agt-scroll [role=progressbar], .agt-scroll [class*=drawing], .agt-scroll [class*=image]')`, 10_000).catch(() => {})
    await sleep(800)
    await submit(page, 'two')
    await until(async () => queued(id).length === 1)
    check(`${name}: what you write then is queued, like at any other work`, JSON.stringify(queued(id)) === '["two"]', { queue: queued(id), thread: yours(id) })
    if (!queued(id).length) await api('POST', `/api/agents/threads/${id}/queue`, { text: 'two' })
    await page.waitFor(`!!document.querySelector('[data-queued]')`, 5000)
    await sendNow(page, 'two')
    await settled(name, id, [page], ['Draw one', 'two'])
  })
  for (const [word, seen] of [['Allow', 'Another'], ['Form', 'Which one?']])
    scenario(`while it waits for ${word === 'Allow' ? 'your OK' : 'an answer to a form'}`, async (name) => {
      const { id, page } = await at(`${word} one`, [], seen)
      await api('POST', `/api/agents/threads/${id}/queue`, { text: 'make it two' })
      await sleep(500)
      await page.waitFor(`!!document.querySelector('[data-queued]')`, 5000)
      await sendNow(page, 'make it two')
      await until(() => row(id).turn_at === null)
      const told = (db.prepare("SELECT content FROM agent_messages WHERE thread_id = ? AND role = 'tool'").all(id) as { content: string }[]).filter((m) => m.content.includes('make it two')).length
      const s = await shown(page)
      check(`${name}: it is the answer, once, and the turn goes on with it`, told === 1 && !s.queue.length && !s.sending.length && !queued(id).length && JSON.stringify(yours(id)) === JSON.stringify([`${word} one`]), { told, s })
      check(`${name}: the window says what you said`, await page.eval(`document.querySelector('.agt-scroll').innerText.includes('make it two')`), await page.eval(`document.querySelector('.agt-scroll').innerText.slice(-500)`))
      // Files can't be an answer: the message goes next instead.
      await submit(page, `${word} again`)
      await until(() => yours(id).length === 2)
      await sleep(500)
      await api('POST', `/api/agents/threads/${id}/queue`, { text: 'with a file', attachments: [{ name: 'list.txt', source: 'This device', kind: 'text', mime: 'text/plain', size: 5, text: 'one\ntwo' }] })
      await page.waitFor(`!!document.querySelector('[data-queued]')`, 5000)
      await sendNow(page, 'with a file')
      await settled(`${name}, with a file`, id, [page], [`${word} one`, `${word} again`, 'with a file'])
      const file = db.prepare("SELECT attachments FROM agent_messages WHERE thread_id = ? AND content = 'with a file'").get(id) as { attachments: string } | undefined
      check(`${name}, with a file: the file is with it`, !!file?.attachments?.includes('list.txt') && (await page.eval<boolean>(`[...document.querySelectorAll('.agt-user-wrap[data-msg]')].at(-1).textContent.includes('list.txt')`)))
    })
  scenario('attaching while it works', async (name) => {
    const { id, page } = await at('Stream one', [], 'Written 3.')
    // The phone's + sheet, or the clip beside the box.
    const plus = await page.eval<boolean>(`(() => { const b = document.querySelector('.agt-plus') ?? document.querySelector('[aria-label="Attach files"]'); if (!b || b.disabled) return false; b.click(); return true })()`)
    await sleep(400)
    // (On a phone: Attach…, then Browse files.)
    await page.eval(`[...document.querySelectorAll('.ash-item')].find((x) => x.textContent.startsWith('Attach…'))?.click()`)
    await sleep(100)
    const item = await page.eval<string>(`(() => { const b = [...document.querySelectorAll('button, [role^="menuitem"]')].find((x) => /Browse files|this computer/.test(x.textContent)); return !b ? 'missing' : b.disabled || b.getAttribute('aria-disabled') === 'true' ? 'disabled' : 'on' })()`)
    check(`${name}: a file can be picked`, plus && item === 'on' && row(id).turn_at !== null, { plus, item })
  })
  scenario('at rest, with a queue held by Stop', async (name) => {
    const { id, page } = await at('Stream one', ['two', 'three'], 'Written 3.')
    await page.eval(`document.querySelector('.agt-send.is-stop').click()`)
    await until(() => row(id).turn_at === null)
    await sleep(500)
    await sendNow(page, 'three')
    await settled(name, id, [page], ['Stream one', 'three', 'two'])
  })
  scenario('one being edited', async (name) => {
    const { id, page } = await at('Stream one', ['two', 'three'], 'Written 3.')
    await press(page, 'two', 'Edit')
    await page.waitFor(`document.querySelector('.agt-composer textarea').value === 'two'`, 5000)
    await page.eval(`(() => { const t = document.querySelector('.agt-composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'two, changed'); t.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await sleep(100)
    await sendNow(page, 'two')
    await settled(name, id, [page], ['Stream one', 'two, changed', 'three'])
  })
  scenario('two windows', async (name) => {
    const { id, page } = await at('Stream one', ['two', 'three'], 'Written 3.')
    const other = await open(id, false)
    await saw(other, 'Written')
    await sendNow(other, 'three')
    await settled(name, id, [page, other], ['Stream one', 'three', 'two'])
  })
  for (const [when, ms] of [['a little', 250], ['long', 1500]] as const)
    scenario(`the answer to Send now comes ${when} after the stream`, async (name) => {
      // The message sent now takes its time too, so the late answer lands in the middle of its turn.
      const { id, page } = await at('Stream one', ['Stream two', 'three'], 'Written 3.')
      await page.eval(`window.__late = ${ms}`)
      await sendNow(page, 'Stream two')
      await settled(name, id, [page], ['Stream one', 'Stream two'], ['three'])
    })
  scenario('the stream broke off first', async (name) => {
    const { id, page } = await at('Stream one', ['two'], 'Written 3.')
    await page.eval(`window.__streams.forEach((s) => s.cut())`)
    await sendNow(page, 'two')
    await settled(name, id, [page], ['Stream one', 'two'])
  })
  for (const later of [false, true])
    scenario(`the stream went quiet (the phone slept)${later ? ', opened later' : ''}`, async (name) => {
      const first = await at('Stream one', ['two'], 'Written 3.')
      const page = later ? await open(first.id) : first.page
      await saw(page, 'Written')
      await page.eval(`window.__streams.forEach((s) => s.dead())`)
      await sleep(300)
      await sendNow(page, 'two')
      await settled(name, first.id, [page], ['Stream one', 'two'])
    })
  scenario('a long thread', async (name) => {
    const { id, page } = await at('Stream one', ['two'], 'Written 3.', { turns: 120, filler: 'lantern '.repeat(60) })
    await sendNow(page, 'two')
    await settled(name, id, [page], ['Stream one', 'two'])
    check(`${name}: what was before it is still there`, await page.eval(`document.querySelector('.agt-scroll').textContent.includes('Earlier answer 119')`))
  })
  scenario('the assistant', async (name) => {
    const id = newThread('Assistant', { turns: 60 })
    db.prepare('UPDATE agent_threads SET assistant = 1 WHERE id = ?').run(id)
    const page = await open(id)
    await submit(page, 'Stream one')
    await saw(page, 'Written 3.')
    await submit(page, 'two')
    await submit(page, 'three')
    await until(async () => (await shown(page)).queue.length === 2)
    await sendNow(page, 'three')
    await settled(name, id, [page], ['Stream one', 'three', 'two'])
    db.prepare('UPDATE agent_threads SET assistant = 0 WHERE id = ?').run(id)
  })
  // Before a message that would not fit, the conversation is compacted: the message is off the queue
  // and not in the thread yet, for as long as the summary takes.
  const grow = (id: string) => db.prepare("UPDATE agent_messages SET content = ? WHERE thread_id = ? AND content LIKE 'Earlier answer%'").run('lantern '.repeat(17_000), id)
  scenario('a compaction before it', async (name) => {
    summaryMs = 1500
    const { id, page } = await at('Stream one', ['two'], 'Written 3.', { model: 'little' })
    grow(id)
    await sendNow(page, 'two')
    await settled(name, id, [page], ['Stream one', 'two'])
  })
  scenario('another sent now during that compaction', async (name) => {
    summaryMs = 4000
    const { id, page } = await at('Stream one', ['two', 'three'], 'Written 3.', { model: 'little' })
    grow(id)
    await sendNow(page, 'two')
    await page.waitFor(`!!document.querySelector('.agt-compacting')`, 8000)
    summaryMs = 300
    await sendNow(page, 'three')
    await settled(name, id, [page], ['Stream one', 'three', 'two'])
  })
  scenario('Stop during that compaction', async (name) => {
    summaryMs = 4000
    const { id, page } = await at('Stream one', ['two', 'three'], 'Written 3.', { model: 'little' })
    grow(id)
    await sendNow(page, 'two')
    await page.waitFor(`!!document.querySelector('.agt-compacting')`, 8000)
    await page.eval(`document.querySelector('.agt-send.is-stop').click()`)
    await until(() => row(id).turn_at === null)
    await settled(`${name}: it waits in the queue again`, id, [page], ['Stream one'], ['two', 'three'])
  })
  scenario('by itself, after an answer', async (name) => {
    const { id, page } = await at('Short one', ['two', 'three'], 'Written 3.')
    await settled(name, id, [page], ['Short one', 'two', 'three'])
  })

  // --- steering, and the send button while it works ---------------------------------------------------
  const settings = (value: Record<string, unknown>) => api('PUT', '/api/state/agents', { value })
  const saved = async () => (await api<Record<string, { value: { whileWorking?: string } }>>('GET', '/api/state')).agents?.value.whileWorking
  const steers = (id: string) => (JSON.parse(row(id).queue ?? '[]') as { text: string; steer?: boolean }[]).filter((q) => q.steer).map((q) => q.text)
  const labels = (page: Page) => page.eval<string[]>(`[...document.querySelectorAll('[data-queued] .agt-queued-label')].map((e) => e.textContent.trim())`)
  const type = async (page: Page, text: string) => {
    await page.eval(`(() => { const t = document.querySelector('.agt-composer textarea'); t.focus(); t.select() })()`)
    await page.send('Input.insertText', { text })
    await sleep(120)
  }
  const boxed = (page: Page) => page.eval<{ text: string; focus: boolean; caret: number; label: string; bubbles: number }>(`(() => { const t = document.querySelector('.agt-composer textarea'); return { text: t.value, focus: document.activeElement === t, caret: t.selectionStart, label: document.querySelector('.agt-working-send .has-label')?.textContent.trim() ?? '', bubbles: document.querySelectorAll('[data-queued], [data-sending]').length } })()`)
  type Menu = { items: { text: string; on: string | null }[]; inside: boolean; x: number; y: number; w: number; h: number } | null
  const menuOf = (page: Page) => page.eval<Menu>(`(() => { const m = document.querySelector('.ctx-menu'); if (!m) return null; const r = m.getBoundingClientRect(); const v = visualViewport; return { items: [...m.querySelectorAll('.ctx-item')].map((b) => ({ text: b.querySelector('.ctx-label').innerText.replace(/\\s*\\n\\s*/g, ': '), on: b.getAttribute('aria-checked') })), inside: r.left >= 0 && r.top >= 0 && r.right <= v.width && r.bottom <= v.height && m.scrollHeight <= m.clientHeight + 1, x: r.x, y: r.y, w: r.width, h: r.height } })()`)
  const centre = async (page: Page, what: string) => {
    const at = await page.eval<{ x: number; y: number } | null>(`(() => { const e = ${what}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    if (!at) throw new Error(`not on screen: ${what}`)
    return at
  }
  const SEND = `document.querySelector('.agt-working-send .has-label')`
  const ITEM = (label: string) => `[...document.querySelectorAll('.ctx-item')].find((b) => b.textContent.startsWith(${JSON.stringify(label)}))`
  const touch = (page: Page, type: string, at?: { x: number; y: number }) => page.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] })
  const tap = async (page: Page, what: string | { x: number; y: number }) => {
    const at = typeof what === 'string' ? await centre(page, what) : what
    await touch(page, 'touchStart', at)
    await sleep(40)
    await touch(page, 'touchEnd')
    await sleep(250)
  }
  const longPress = async (page: Page, wander = 0) => {
    const at = await centre(page, SEND)
    await touch(page, 'touchStart', at)
    if (wander) await sleep(200), await touch(page, 'touchMove', { x: at.x - wander, y: at.y - wander })
    await sleep(700)
    const during = await menuOf(page)
    await touch(page, 'touchEnd')
    await sleep(700)
    return during
  }
  const click = async (page: Page, what: string | { x: number; y: number }) => {
    const at = typeof what === 'string' ? await centre(page, what) : what
    for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 })
    await sleep(200)
  }
  const key = async (page: Page, k: string, modifiers = 0) => {
    const code = { Enter: 13, Escape: 27, ArrowDown: 40, Tab: 9 }[k]!
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: code, modifiers, ...(k === 'Enter' ? { text: '\r' } : {}) })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code, modifiers })
    await sleep(250)
  }
  const shots = process.env.QUEUE_SHOTS
  const shot = async (page: Page, name: string) => {
    if (!shots) return
    mkdirSync(shots, { recursive: true })
    writeFileSync(join(shots, `${name}.png`), Buffer.from((await page.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  }
  const CHOICES = 'Queue: Sent when it is done|Steer: Read at its next step, it keeps working|Stop and send now: Interrupts what it is doing'

  scenario('steer with a finger: the menu, then a tap', async (name) => {
    await settings({ whileWorking: 'queue' })
    const { id, page } = await at('Step one', [], 'step by step')
    await type(page, 'go left')
    await page.eval(`document.querySelector('.agt-composer textarea').setSelectionRange(3, 3)`)
    check(`${name}: it queues at first`, (await boxed(page)).label === 'Queue', await boxed(page))
    const during = await longPress(page)
    const open = await menuOf(page)
    check(`${name}: a long press opens the choice, and letting go picks and sends nothing`, during !== null && open?.items.map((i) => i.text).join('|') === CHOICES && open.items.map((i) => i.on).join() === 'true,false,' && open.inside, { during, open })
    const still = await boxed(page)
    check(`${name}: the keyboard, the caret and the text stay`, still.focus && still.caret === 3 && still.text === 'go left' && still.bubbles === 0, still)
    check(`${name}: nothing was selected by it`, (await page.eval<string>(`getSelection().toString()`)) === '')
    await tap(page, `[...document.querySelectorAll('.agt-scroll p')].find((p) => p.textContent.startsWith('Earlier answer'))`)
    check(`${name}: a tap outside closes it, unchanged`, (await menuOf(page)) === null && (await boxed(page)).label === 'Queue' && (await boxed(page)).bubbles === 0 && (await boxed(page)).focus, await boxed(page))
    await longPress(page)
    await key(page, 'Escape')
    check(`${name}: so does Escape`, (await menuOf(page)) === null && (await boxed(page)).label === 'Queue' && row(id).turn_at !== null, await boxed(page))
    const moved = await longPress(page, 40)
    check(`${name}: a finger that moves off opens nothing`, moved === null && (await menuOf(page)) === null && (await boxed(page)).bubbles === 0)
    await longPress(page)
    await tap(page, ITEM('Steer'))
    const picked = await boxed(page)
    check(`${name}: choosing only changes the button`, picked.label === 'Steer' && picked.text === 'go left' && picked.focus && picked.caret === 3 && picked.bubbles === 0 && !queued(id).length, picked)
    await tap(page, SEND)
    await until(() => steers(id).length === 1)
    await until(async () => (await labels(page)).length === 1)
    check(`${name}: a tap steers, and its bubble says so`, (await labels(page)).join() === 'Steering · read at its next step' && (await boxed(page)).text === '', await labels(page))
    await page.send('Page.reload')
    await sleep(500)
    await page.waitFor(`!!document.querySelector('[data-queued]')`, 40_000)
    check(`${name}: after a reload too`, (await labels(page)).join() === 'Steering · read at its next step', await labels(page))
    check(`${name}: the choice went to the account`, (await saved()) === 'steer', await saved())
    letGo()
    await settled(name, id, [page], ['Step one', 'go left'])
    const kinds = (db.prepare("SELECT role, meta FROM agent_messages WHERE thread_id = ? AND content NOT LIKE 'Earlier%' ORDER BY id").all(id) as { role: string; meta: string | null }[]).map((m) => (m.meta?.includes('steer') ? 'steer' : m.role)).join(' ')
    check(`${name}: in the same turn, after the step it was at`, kinds === 'user assistant tool steer assistant' && !row(id).interrupted, kinds)
  })
  scenario('the choice on a computer', async (name) => {
    await settings({ whileWorking: 'queue' })
    const id = newThread('On a computer')
    const page = await open(id, false)
    await type(page, 'Step one')
    await key(page, 'Enter')
    await until(() => yours(id).length === 1)
    await saw(page, 'step by step')
    await type(page, 'later')
    await click(page, `document.querySelector('.agt-working-choose')`)
    const m = await menuOf(page)
    check(`${name}: the arrow in the button opens it`, m?.items.map((i) => i.text).join('|') === CHOICES && m.inside && (await boxed(page)).focus, m)
    await shot(page, 'desktop-menu')
    await key(page, 'Escape')
    check(`${name}: Escape closes it, and the turn goes on`, (await menuOf(page)) === null && row(id).turn_at !== null && (await boxed(page)).label === 'Queue')
    await key(page, 'Enter')
    await until(() => queued(id).length === 1)
    check(`${name}: Enter does what the button says`, JSON.stringify([queued(id), steers(id)]) === '[["later"],[]]', [queued(id), steers(id)])
    await type(page, 'go left')
    await key(page, 'Enter', 2)
    await until(() => queued(id).length === 2)
    check(`${name}: Ctrl+Enter the other one, this once`, steers(id).join() === 'go left' && (await saved()) === 'queue', [steers(id), await saved()])
    await sleep(200)
    check(`${name}: the bubbles say which is which`, (await labels(page)).join('|') === 'Steering · read at its next step|Queued', await labels(page))
    await shot(page, 'desktop-bubbles')
    // Switched on the bubbles, both ways.
    await press(page, 'go left', 'Queue')
    await until(() => steers(id).length === 0)
    await press(page, 'later', 'Steer')
    await until(() => steers(id).length === 1)
    await sleep(200)
    check(`${name}: a waiting one can be switched, and back`, steers(id).join() === 'later' && queued(id).join() === 'later,go left' && (await labels(page)).join('|') === 'Steering · read at its next step|Queued', [queued(id), await labels(page)])
    // With the keyboard alone.
    await type(page, 'third')
    await key(page, 'Tab')
    for (let i = 0; i < 6 && !(await page.eval(`!!document.activeElement?.matches('.agt-working-choose')`)); i++) await key(page, 'Tab')
    await key(page, 'Enter')
    check(`${name}: the arrow is reached with Tab, and its menu takes the focus`, await page.eval(`document.activeElement?.closest('.ctx-menu') !== null && document.activeElement?.getAttribute('role') === 'menuitemradio'`))
    await key(page, 'ArrowDown')
    await key(page, 'Enter')
    check(`${name}: and chooses`, (await boxed(page)).label === 'Steer' && (await boxed(page)).text === 'third' && queued(id).length === 2, await boxed(page))
    await until(async () => (await saved()) === 'steer')
    const other = await open(newThread('Another one'), false)
    await type(other, 'Step here')
    await key(other, 'Enter')
    await saw(other, 'step by step')
    await type(other, 'x')
    check(`${name}: another window has the same choice`, (await boxed(other)).label === 'Steer', await boxed(other))
    await other.close()
    pages.delete(other)
    letGo()
    await until(() => yours(id).length === 3)
    await click(page, `document.querySelector('.agt-working-send') ?? document.querySelector('.agt-send')`)
    await settled(name, id, [page], ['Step one', 'later', 'go left', 'third'])
  })
  scenario('the choice in Settings', async (name) => {
    await settings({ whileWorking: 'steer' })
    const page = await open(newThread('Settings'), false)
    await page.send('Page.navigate', { url: `${origin}/agents/settings/threads` })
    const choice = `document.querySelector('[aria-label="What sending does while the agent works"]')`
    await page.waitFor(`!!${choice}`, 40_000)
    await page.eval(`${choice}.scrollIntoView({ block: 'center' })`)
    await sleep(400)
    check(`${name}: it is there, as it was set`, (await page.eval<string>(`${choice}.textContent`)).includes('Steer'))
    await shot(page, 'desktop-settings')
    await click(page, choice)
    await click(page, ITEM('Queue'))
    await until(async () => (await saved()) === 'queue')
    check(`${name}: and can be changed`, (await saved()) === 'queue', await saved())
  })
  scenario('in the terminal', async (name) => {
    await settings({ whileWorking: 'queue' })
    const page = await open(newThread('Beside the terminal'), false)
    await page.send('Page.navigate', { url: `${origin}/?open=terminal` })
    await page.waitFor(`document.body.innerText.includes('Welcome to MvL OS')`, 40_000)
    await sleep(800)
    // (Its first command is still printing until the input is there.)
    await page.waitFor(`(() => { const i = document.querySelector('[aria-label="Terminal input"]'); i?.focus(); return !!i && document.activeElement === i })()`, 20_000)
    await sleep(300)
    const write = async (text: string) => {
      await page.send('Input.insertText', { text })
      await sleep(150)
      await key(page, 'Enter')
      await sleep(500)
    }
    const sees = (text: string) => page.waitFor(`document.body.innerText.includes(${JSON.stringify(text)})`, 10_000)
    await write('agents')
    await sees('Ask anything')
    await write('Step one')
    await sees('step by step')
    const { id } = db.prepare("SELECT thread_id AS id FROM agent_messages WHERE content = 'Step one' ORDER BY agent_messages.id DESC LIMIT 1").get() as { id: string }
    await write('later')
    await write('/steer go left')
    await until(() => queued(id).length === 2)
    await sees('read at its next step')
    check(`${name}: Enter queues, /steer steers, and both show as such`, steers(id).join() === 'go left' && queued(id).join() === 'go left,later' && (await page.eval<boolean>(`/\\(queued 1\\)/.test(document.body.innerText)`)), queued(id))
    await write('/steer')
    await until(async () => (await saved()) === 'steer')
    check(`${name}: /steer alone sets what Enter does`, (await saved()) === 'steer' && (await page.eval<boolean>(`document.body.innerText.includes('Type to steer it')`)))
    await shot(page, 'terminal')
    letGo()
    await until(() => yours(id).length === 3 && row(id).turn_at === null)
    check(`${name}: each is read once, in order`, yours(id).join() === 'Step one,go left,later' && (await page.eval<boolean>(`document.body.innerText.includes('Answer to: go left')`)), yours(id))
  })
  scenario('stop and send now, from the menu', async (name) => {
    await settings({ whileWorking: 'steer' })
    const { id, page } = await at('Stream one', [], 'Written 3.')
    await submit(page, 'two')
    await until(() => steers(id).length === 1)
    await type(page, 'now this')
    await longPress(page)
    await tap(page, ITEM('Stop and send now'))
    check(`${name}: the box is empty again and the choice as it was`, (await boxed(page)).text === '' && (await saved()) === 'steer', await boxed(page))
    await settled(name, id, [page], ['Stream one', 'now this', 'two'])
  })
  scenario('steer while it writes its answer, two windows', async (name) => {
    await settings({ whileWorking: 'steer' })
    const { id, page } = await at('Short one', [], 'Written 3.')
    const other = await open(id, false)
    await saw(other, 'Written')
    await api('POST', `/api/agents/threads/${id}/queue`, { text: 'queued' })
    await submit(page, 'steered')
    await until(async () => (await labels(other)).length === 2)
    check(`${name}: both show both`, (await labels(other)).join('|') === 'Steering · read at its next step|Queued' && (await labels(page)).join('|') === (await labels(other)).join('|'), [await labels(page), await labels(other)])
    await settled(name, id, [page, other], ['Short one', 'steered', 'queued'])
  })
  scenario('steer, then Stop', async (name) => {
    await settings({ whileWorking: 'steer' })
    const { id, page } = await at('Search one', [], 'lanterns')
    await submit(page, 'two')
    await until(() => steers(id).length === 1)
    await page.eval(`document.querySelector('.agt-send.is-stop').click()`)
    await until(() => row(id).turn_at === null)
    await settled(name, id, [page], ['Search one'], ['two'])
    check(`${name}: it says it waits`, (await labels(page)).join() === 'Queued' && (await page.eval<boolean>(`document.querySelector('.agt-queued').textContent.includes('Waiting to be sent')`)), await labels(page))
  })
  scenario('steer, then send it now', async (name) => {
    await settings({ whileWorking: 'steer' })
    const { id, page } = await at('Search one', [], 'lanterns')
    await submit(page, 'two')
    await until(async () => (await labels(page)).length === 1)
    await sendNow(page, 'two')
    await settled(name, id, [page], ['Search one', 'two'])
  })
  scenario('steer while a picture is drawn', async (name) => {
    await settings({ whileWorking: 'steer' })
    const { id, page } = await at('Draw one', [], null)
    await until(() => holding.length > 0)
    await submit(page, 'then this')
    await until(() => steers(id).length === 1)
    letGo()
    await settled(name, id, [page], ['Draw one', 'then this'])
    check(`${name}: the picture was finished`, !!db.prepare("SELECT 1 FROM agent_messages WHERE thread_id = ? AND role = 'tool' AND attachments IS NOT NULL").get(id))
  })
  scenario('while it waits for you, with steering on', async (name) => {
    await settings({ whileWorking: 'steer' })
    const { id, page } = await at('Allow one', [], 'Another')
    await page.waitFor(`document.querySelector('.agt-composer textarea').placeholder.startsWith('Tell it')`, 5000)
    await type(page, 'not that')
    check(`${name}: the button is Send instead, as before`, await page.eval(`!document.querySelector('.agt-working-send') && document.querySelector('.agt-send.has-label').textContent.trim() === 'Send instead'`))
    await key(page, 'Enter', 2)
    await until(() => row(id).turn_at === null)
    check(`${name}: and answers it`, yours(id).join() === 'Allow one' && !queued(id).length, [yours(id), queued(id)])
  })
  // A file on this computer, for the pickers and a drop.
  const file = join(data, 'plan.txt')
  writeFileSync(file, 'the plan')
  const filesWith = (id: string, text: string) => (db.prepare("SELECT attachments FROM agent_messages WHERE thread_id = ? AND role = 'user' AND content = ?").get(id, text) as { attachments: string | null } | undefined)?.attachments ?? ''
  for (const how of ['queue', 'steer'] as const)
    for (const phone of [true, false])
      scenario(`attaching to ${how} on a ${phone ? 'phone' : 'computer'}`, async (name) => {
        await settings({ whileWorking: how })
        const id = newThread('Files')
        const page = await open(id, phone)
        await submit(page, 'Step one')
        await saw(page, 'step by step')
        await page.send('Page.setInterceptFileChooserDialog', { enabled: true })
        const go = phone ? tap : click
        await go(page, `document.querySelector('.agt-plus') ?? document.querySelector('[aria-label="Attach files"]')`)
        await sleep(400)
        if (phone) await go(page, `[...document.querySelectorAll('.ash-item')].find((x) => x.textContent.startsWith('Attach…'))`), await sleep(100)
        await go(page, `[...document.querySelectorAll('button')].find((x) => /Browse files|this computer/.test(x.textContent))`)
        const { result } = await page.send('Runtime.evaluate', { expression: `document.querySelector('.agt-composer input[type=file]')` })
        await page.send('DOM.setFileInputFiles', { objectId: result.objectId, files: [file] })
        const chips = () => page.eval<number>(`document.querySelectorAll('.agt-composer .agt-files li').length`)
        await until(async () => (await chips()) === 1)
        if (!phone) {
          await page.eval(`(() => { const t = document.querySelector('.agt-composer textarea'); t.focus(); const d = new DataTransfer(); d.items.add(new File(['pasted'], 'pasted.txt', { type: 'text/plain' })); t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })) })()`)
          await until(async () => (await chips()) === 2)
          const drop = { ...(await centre(page, `document.querySelector('.agt-composer textarea')`)), data: { items: [], files: [file], dragOperationsMask: 1 } }
          for (const type of ['dragEnter', 'dragOver', 'drop']) await page.send('Input.dispatchDragEvent', { type, ...drop }), await sleep(100)
          await until(async () => (await chips()) === 3)
        }
        check(`${name}: the files are in the box`, (await chips()) === (phone ? 1 : 3), await chips())
        await submit(page, 'see these')
        await until(() => queued(id).length === 1)
        check(`${name}: they wait with the message`, steers(id).length === (how === 'steer' ? 1 : 0) && (await page.eval<boolean>(`document.querySelector('[data-queued]').textContent.includes('plan.txt')`)), queued(id))
        letGo()
        await settled(name, id, [page], ['Step one', 'see these'])
        const with_ = filesWith(id, 'see these')
        check(`${name}: and are sent with it`, with_.includes('plan.txt') && with_.includes('the plan') && (phone || (with_.includes('pasted.txt') && with_.split('"name":"plan.txt"').length === 3)), with_.slice(0, 300))
      })
  for (const width of [320, 390])
    scenario(`the button at ${width} px, with the keyboard open`, async (name) => {
      await settings({ whileWorking: 'queue' })
      const { page } = await at('Step one', [], 'step by step')
      await page.send('Emulation.setDeviceMetricsOverride', { width, height: width === 320 ? 300 : 460, deviceScaleFactor: 2, mobile: true })
      await sleep(400)
      for (const how of ['Queue', 'Steer']) {
        await type(page, 'and the green ones')
        const bar = await page.eval<{ fits: boolean; parts: string[]; name: number; hit: number }>(`(() => { const b = document.querySelector('.agt-box-bar'); const r = b.getBoundingClientRect(); const kids = [...b.children].filter((k) => k.offsetWidth); const s = document.querySelector('.agt-working-send .has-label').getBoundingClientRect(); const m = document.querySelector('.agt-model-pill').getBoundingClientRect(); return { fits: b.scrollWidth <= b.clientWidth + 1 && kids.every((k, i) => k.getBoundingClientRect().right <= r.right + 1 && (!i || k.getBoundingClientRect().left >= kids[i - 1].getBoundingClientRect().right - 1)) && document.documentElement.scrollWidth <= innerWidth, parts: kids.map((k) => k.className + ' ' + Math.round(k.getBoundingClientRect().width)), name: m.width, hit: s.height } })()`)
        check(`${name}: ${how} fits beside the +, the model, the microphone and Stop`, bar.fits && bar.parts.length === 5 && bar.name >= 56 && (await boxed(page)).label === how, bar)
        await shot(page, `phone-${width}-${how.toLowerCase()}`)
        await longPress(page)
        const m = await menuOf(page)
        check(`${name}: the menu is whole and on screen`, !!m?.inside && (await boxed(page)).focus, m)
        await shot(page, `phone-${width}-${how.toLowerCase()}-menu`)
        if (shots && how === 'Steer') {
          await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
          await sleep(400)
          await shot(page, `phone-${width}-menu-light`)
          await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })
        }
        await (how === 'Queue' ? tap(page, ITEM('Steer')) : key(page, 'Escape'))
      }
      await tap(page, SEND)
      await until(async () => (await labels(page)).length === 1)
      await page.eval(`document.querySelector('.agt-scroll').scrollTo(0, 1e6)`)
      await sleep(300)
      const row_ = await page.eval<{ fits: boolean; acts: string }>(`(() => { const q = document.querySelector('[data-queued]'); const r = q.getBoundingClientRect(); return { fits: r.left >= 0 && r.right <= innerWidth && q.scrollWidth <= q.clientWidth + 1, acts: [...q.querySelectorAll('button')].map((b) => b.textContent.trim()).join() } })()`)
      check(`${name}: so does its bubble, with what can be done with it`, row_.fits && row_.acts === 'Edit,Queue,Send now,Remove', row_)
      await shot(page, `phone-${width}-bubble`)
      letGo()
    })

  // --- Compact and send, Compact now -----------------------------------------------------------------
  const NARROW = 'deepseek-v4.1-flash'
  /** The button as it is: 'arrow', 'Compact and send', 'Compact now', 'Queue'…; its hint, the line under the box, how it fits. */
  type Button = { says: string; off: boolean; width: number; high: number; hit: number; note: string; title: string; top: number; fits: boolean; model: number; seen: string }
  const button = (page: Page) =>
    page.eval<Button>(`(() => { const s = document.querySelector('.agt-composer .agt-send:not(.is-stop)'); const b = document.querySelector('.agt-box-bar'); const r = b.getBoundingClientRect(); const box = document.querySelector('.agt-box').getBoundingClientRect(); const kids = [...b.children].filter((k) => k.offsetWidth); const w = s.getBoundingClientRect()
      return { says: s.getAttribute('aria-label') === 'Send' ? 'arrow' : s.getAttribute('aria-label') ?? s.textContent.trim(), off: s.disabled, width: w.width, high: w.height, hit: Math.max(w.height, parseFloat(getComputedStyle(s, '::after').height) || 0), note: document.querySelector('.agt-room-note')?.textContent ?? '', title: s.title, top: box.top, seen: [...s.querySelectorAll('[data-on]')].map((e) => e.textContent).join(),
        fits: b.scrollWidth <= b.clientWidth + 1 && kids.every((k, i) => k.getBoundingClientRect().right <= box.right && (!i || k.getBoundingClientRect().left >= kids[i - 1].getBoundingClientRect().right - 1)) && document.documentElement.scrollWidth <= innerWidth, model: document.querySelector('.agt-model-pill').getBoundingClientRect().width } })()`)
  const becomes = (page: Page, says: string, ms = 5000) => until(async () => (await button(page)).says === says, ms)
  const pick = async (page: Page, model: string, phone: boolean) => {
    const go = phone ? tap : click
    await go(page, `document.querySelector('.agt-model-pill')`)
    const ROW = `[...document.querySelectorAll('.amp-row, .amp-srow')].find((r) => r.textContent.toLowerCase().includes(${JSON.stringify(model === NARROW ? 'v4.1 flash' : model)}))`
    if (phone && !(await page.eval<boolean>(`!!${ROW}`))) await tap(page, `[...document.querySelectorAll('.amp-srail-item')].find((r) => /ollama/i.test(r.getAttribute('aria-label') ?? r.title ?? r.textContent))`)
    await page.waitFor(`!!${ROW}`, 5000)
    await go(page, ROW)
    await until(() => (db.prepare('SELECT model FROM agent_threads WHERE id = ?').get(idOf(page)) as { model: string }).model === model)
  }
  const ids = new Map<Page, string>()
  const idOf = (page: Page) => ids.get(page)!
  const roles = (id: string) => (db.prepare('SELECT role FROM agent_messages WHERE thread_id = ? ORDER BY id').all(id) as { role: string }[]).map((m) => m.role)
  const LONG = { turns: 4, filler: 'lantern '.repeat(7_500) }
  const opened = async (o: Parameters<typeof newThread>[1], phone: boolean) => {
    const id = newThread('A long chat', o)
    const page = await open(id, phone)
    ids.set(page, id)
    return { id, page }
  }
  const asks = (page: Page) => page.eval<number>(`window.__rooms`)

  for (const width of [390, 320, 1280]) {
    const phone = width < 1000
    scenario(`compact and send at ${width} px`, async (name) => {
      await settings({ autoCompact: true, compactAt: 85 })
      const { id, page } = await opened(LONG, phone)
      if (width === 320) await page.send('Emulation.setDeviceMetricsOverride', { width, height: 640, deviceScaleFactor: 2, mobile: true })
      await sleep(700)
      check(`${name}: an empty box on a model it fits is the arrow, off`, (await button(page)).says === 'arrow' && (await button(page)).off, await button(page))
      await type(page, 'and what about the green ones')
      await sleep(900)
      check(`${name}: with text too`, (await button(page)).says === 'arrow' && !(await button(page)).off && !(await button(page)).note)
      const before = await asks(page)
      await type(page, 'and what about the blue ones')
      await sleep(900)
      check(`${name}: typing far under the threshold asks the server nothing`, before > 0 && (await asks(page)) === before, [before, await asks(page)])
      await pick(page, NARROW, phone)
      const label = await becomes(page, 'Compact and send')
      await sleep(300)
      const b = await button(page)
      check(`${name}: picking the small model makes it Compact and send`, label && !b.off && b.seen === (phone ? 'Compact & send' : 'Compact and send'), b)
      check(`${name}: it says what happens (${phone ? 'under the box' : 'in its tooltip'})`, (phone ? /long for V4.1 Flash: summarises older parts, deletes nothing/.test(b.note) : /DeepSeek V4.1 Flash: older parts are summarised first. Nothing is deleted/.test(b.title)) && (phone || !b.note), [b.note, b.title])
      check(`${name}: it fits beside the model's name`, b.fits && b.model >= 56 && (!phone || b.hit >= 44), b)
      await shot(page, `${width}-compact-and-send`)
      await pick(page, 'fixture', phone)
      check(`${name}: picking the big one makes it the arrow again`, (await becomes(page, 'arrow')) && !(await button(page)).note)
      await pick(page, NARROW, phone)
      await becomes(page, 'Compact and send')
      // The box emptied: Compact now, in the same place, and Enter does nothing.
      await page.eval(`document.querySelector('.agt-composer textarea').focus()`)
      await page.eval(`document.querySelector('.agt-composer textarea').select()`)
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
      const now_ = (await becomes(page, 'Compact now')) && (await button(page))
      check(`${name}: with an empty box it is Compact now, as wide`, !!now_ && !now_.off && Math.abs(now_.width - b.width) < 1 && now_.fits && now_.seen === 'Compact now', [b.width, now_])
      check(`${name}: and nothing moves`, !!now_ && now_.top === b.top && now_.note === b.note, [b, now_])
      await shot(page, `${width}-compact-now`)
      const was = roles(id).join()
      await key(page, 'Enter')
      await key(page, 'Enter', 2)
      await sleep(500)
      check(`${name}: Enter in the empty box does nothing`, roles(id).join() === was && row(id).turn_at === null && (await button(page)).says === 'Compact now')
      await type(page, 'x')
      check(`${name}: a letter makes it Compact and send at once`, (await button(page)).says === 'Compact and send')
      await type(page, '/compact keep the red ones')
      check(`${name}: typing /compact is the plain arrow`, (await button(page)).says === 'arrow' && !(await button(page)).off)
      await type(page, 'go on then')
      await becomes(page, 'Compact and send')
      if (width === 1280) await key(page, 'Enter')
      else await tap(page, `document.querySelector('.agt-compact-send')`)
      await until(() => roles(id).at(-1) === 'assistant' && row(id).turn_at === null && yours(id).length === 1)
      check(`${name}: sending makes room first, then sends`, roles(id).slice(-3).join() === 'compact,user,assistant' && yours(id).join() === 'go on then', roles(id).slice(-4))
      check(`${name}: and after it the arrow is back`, (await becomes(page, 'arrow')) && !(await button(page)).note)
      await shot(page, `${width}-after`)
    })
    scenario(`compact now at ${width} px`, async (name) => {
      summaryMs = 1200
      await settings({ autoCompact: true, compactAt: 85 })
      const { id, page } = await opened(LONG, phone)
      if (width === 320) await page.send('Emulation.setDeviceMetricsOverride', { width, height: 640, deviceScaleFactor: 2, mobile: true })
      await page.eval(`document.activeElement?.blur()`)
      await pick(page, NARROW, phone)
      await becomes(page, 'Compact now')
      await sleep(300)
      await page.eval(`document.activeElement?.blur()`)
      const had = roles(id)
      await (phone ? tap : click)(page, `document.querySelector('.agt-compact-send')`)
      check(`${name}: it says it compacts`, await until(() => page.eval<boolean>(`!!document.querySelector('.agt-compacting')`)))
      await type(page, 'meanwhile')
      check(`${name}: while it works, the button is Queue`, (await button(page)).says === 'Queue', await button(page))
      await page.eval(`document.querySelector('.agt-composer textarea').select()`)
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
      await page.eval(`document.activeElement?.blur()`)
      await until(() => roles(id).length > had.length && row(id).turn_at === null)
      check(`${name}: the thread is compacted and no message is added`, roles(id).join() === [...had, 'compact'].join() && !yours(id).length, roles(id))
      check(`${name}: then the arrow, off, and no keyboard`, (await becomes(page, 'arrow')) && (await button(page)).off && !(await button(page)).note && !(await page.eval<boolean>(`document.activeElement?.tagName === 'TEXTAREA'`)), await button(page))
    })
  }
  scenario('compact and send, by typing and by the settings', async (name) => {
    await settings({ autoCompact: true, compactAt: 85 })
    const { id, page } = await opened({ turns: 3, filler: 'lantern '.repeat(500), model: NARROW }, false)
    const at = await api<{ estimate: number; limit: number }>('GET', `/api/agents/threads/${id}/room`)
    // Up to 1,000 tokens under the threshold.
    db.prepare("UPDATE agent_messages SET content = content || ? WHERE thread_id = ? AND content LIKE 'Earlier answer 1%'").run('x'.repeat((at.limit - at.estimate - 1000) * 4), id)
    await page.send('Page.reload')
    await sleep(500)
    await page.waitFor(`!!document.querySelector('.agt-scroll [data-msg]')`, 40_000)
    await sleep(1000)
    await type(page, 'a short one')
    await sleep(800)
    check(`${name}: a short message fits`, (await button(page)).says === 'arrow', await button(page))
    await type(page, 'much longer '.repeat(500))
    check(`${name}: a long one does not`, await becomes(page, 'Compact and send'), await button(page))
    await type(page, 'short again')
    check(`${name}: made short again it does, at once`, (await button(page)).says === 'arrow')
    await page.eval(`import('/src/data/agents.ts').then((m) => m.setAgentSettings({ compactAt: 60 }))`)
    check(`${name}: a lower threshold in Settings changes it`, await becomes(page, 'Compact and send', 9000), await button(page))
    await page.eval(`import('/src/data/agents.ts').then((m) => m.setAgentSettings({ autoCompact: false }))`)
    check(`${name}: and so does switching it off`, await becomes(page, 'arrow'), await button(page))
    db.prepare("UPDATE agent_messages SET content = content || ? WHERE thread_id = ? AND content LIKE 'Earlier answer 1%'").run('x'.repeat(60_000), id)
    await page.send('Page.reload')
    await sleep(500)
    await page.waitFor(`!!document.querySelector('.agt-room-note')`, 40_000).catch(() => {})
    const off = await button(page)
    check(`${name}: off and past the whole window, it promises nothing and says so`, off.says === 'arrow' && /probably too long.*switched off: \/compact/.test(off.note), off)
    await shot(page, '1280-switched-off')
    await settings({ autoCompact: true, compactAt: 85 })
  })
  scenario('compact and send, without an answer, and in a new thread', async (name) => {
    await settings({ autoCompact: true, compactAt: 85 })
    const { id, page } = await opened({ ...LONG, model: NARROW }, false)
    check(`${name}: on opening it says it`, await becomes(page, 'Compact now'))
    await page.send('Network.enable')
    await page.send('Network.setBlockedURLs', { urls: ['*/room?*'] })
    await page.send('Page.reload')
    await sleep(500)
    await page.waitFor(`!!document.querySelector('.agt-scroll [data-msg]')`, 40_000)
    await type(page, 'hello')
    await sleep(900)
    check(`${name}: without the server's answer it is the arrow`, (await button(page)).says === 'arrow' && !(await button(page)).off)
    await page.send('Network.setBlockedURLs', { urls: [] })
    await page.send('Page.navigate', { url: `${origin}/agents` })
    await page.waitFor(`!!document.querySelector('.agt-composer textarea') && !document.querySelector('.agt-scroll [data-msg]')`, 40_000)
    await type(page, 'hello')
    await sleep(900)
    check(`${name}: a new thread has the arrow, and asks nothing`, (await button(page)).says === 'arrow' && (await asks(page)) === 0, [await button(page), await asks(page)])
    check(`${name}: nothing was done to the thread`, !roles(id).includes('compact'))
  })

  for (const [name, run] of cases) {
    if (only && !name.includes(only)) continue
    summaryMs = 0
    holding = []
    await run(name).catch((e) => check(`${name}: it ran through`, false, String((e as Error).stack ?? e).slice(0, 600)))
    for (const p of pages) await p.close().catch(() => {})
    pages.clear()
    for (const { id } of db.prepare('SELECT id FROM agent_threads WHERE turn_at IS NOT NULL').all() as { id: string }[]) await api('POST', `/api/agents/threads/${id}/stop`).catch(() => {})
  }
} catch (e) {
  check('it ran through', false, String((e as Error).stack ?? e))
} finally {
  await browser?.close()
  stopVite()
  standIn.closeAllConnections()
  standIn.close()
  await sleep(300)
  rmSync(data, { recursive: true, force: true })
}
console.log(failed ? `${failed} failed` : 'All good')
process.exit(failed ? 1 : 0)
