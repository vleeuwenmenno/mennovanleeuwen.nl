// The Agents message queue, and Send now above all: whatever the agent is doing when a queued message
// is sent, it ends up in the thread and in every window exactly once, in order, with its files, and
// nothing keeps waiting. In the repository's muted headless Chromium (a phone, touch) against its own
// Vite dev server, with a scratch DATA_DIR, a test account, a stand-in model and a stand-in OpenAI:
//
//   pnpm check:agents-queue        (QUEUE_PORT=5271 by default; QUEUE_ONLY=<part of a name> for some)

import { randomBytes, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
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
// never come back, and a summary takes `summaryMs`.
let summaryMs = 0
const CALLS: Record<string, { name: string; arguments: Record<string, unknown> }> = {
  Search: { name: 'web_search', arguments: { query: 'lanterns' } },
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
    if (path === '/api/tags') return json({ models: [{ name: 'fixture' }, { name: 'little' }] })
    if (path === '/api/show') return json({ capabilities: ['completion', 'tools'], model_info: { 'x.context_length': raw.includes('little') ? 40_000 : 1_000_000 } })
    if (path === '/api/web_search' || path === '/v1/images/generations') return // still working on it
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
    const at = body.messages.map((m) => m.role === 'user' && !m.content.startsWith('[')).lastIndexOf(true)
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
window.__late = 0; window.__streams = []
const fetch0 = window.fetch
window.fetch = async (...a) => {
  const url = String(a[0]?.url ?? a[0])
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
    const item = await page.eval<string>(`(() => { const b = [...document.querySelectorAll('button, [role^="menuitem"]')].find((x) => /This device|this computer/.test(x.textContent)); return !b ? 'missing' : b.disabled || b.getAttribute('aria-disabled') === 'true' ? 'disabled' : 'on' })()`)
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

  for (const [name, run] of cases) {
    if (only && !name.includes(only)) continue
    summaryMs = 0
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
