// Voice calls (server/agentCall.ts, README "Voice calls"): the real server with a stand-in model and a
// stand-in speech service, and a caller that does what the page does. No models, no microphone, no
// browser (the page's side is in agents-call-ui.ts, the real speech service in speech-check.ts).
//
//   pnpm check:agents-call        (CALL_ONLY=<words> runs the parts whose name has them)
//
// Checks: an ordinary turn in the thread, marked as spoken; what is read aloud and what is not;
// interrupting, and what the next turn, a later one and a compaction are told of it; carrying on after
// a pause; a noise; tools (never cut off by the voice, never lost, a word while they take long); a card
// that a spoken yes does not answer; typing during a call; Stop; a second call, an account that is no
// admin, another site and a signed-out one refused; a line that drops; silence; and the timings, also
// over a line of 250 ms there and back that stalls. And dictation by the same service: which languages go
// to it, that Whisper takes over when it can't, and that it goes on during a call. Exits 1 on any failure.

import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { asPage } from './as-page.ts'
import { Caller, saying, sleep, slowLine, speechStub, type Said } from './agents-call-fixture.ts'
import { Server } from './empires-harness.ts'
import { callNote, finished, heardNote, heardPart, Speakable, spoken, tongue } from '../server/callSpeech.ts'
import { answerLine, callLines, percentile, type CallRecord } from '../src/data/callStats.ts'
import { transcript, type Msg } from '../server/agentCompact.ts'

let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? '  PASS' : '  FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra).slice(0, 900))
  if (!ok) failed++
}
const waitFor = async (what: string, test: () => boolean | Promise<boolean>, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (await test()) return
  throw new Error(`waited too long: ${what}`)
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// --- the words by themselves -------------------------------------------------------------------------

console.log('\nWhat is read aloud')
{
  const md = [
    'Sure! Dr. Smith opens at 10.30, see [his site](https://a.example/b.html). Use `npm` with **care**.',
    '',
    '- First thing',
    '',
    '| Day | Rain |',
    '|---|---|',
    '| Monday | 3 mm |',
    '',
    '```js',
    'const secret = 1. ',
    '```',
    '```visual',
    '{"type":"chart"}',
    '```',
    '![a cat](cat.png)',
    'After it. {漢字|かんじ}です。次！',
    '---',
    'Only to read. https://c.example/',
  ].join('\n')
  const want = ['Sure!', 'Dr. Smith opens at 10.30, see his site.', 'Use npm with care.', 'First thing', 'After it.', '漢字です。', '次！']
  for (const size of [1, 3, 17, 10_000]) {
    const s = new Speakable()
    const out: string[] = []
    for (let i = 0; i < md.length; i += size) out.push(...s.feed(md.slice(i, i + size)))
    out.push(...s.end())
    check(`code, tables, visual blocks, pictures and links are not said, in pieces of ${size}`, same(out, want), out)
  }
  const s = new Speakable()
  check('a sentence is said as soon as it is whole, not before', same(s.feed('Yes. And th'), ['Yes.']) && same(s.feed('en some'), []) && same(s.end(), ['And then some']))
  check('nothing left of formatting', spoken('## *Hi* ~there~ 😀 `rm -rf /`') === 'Hi there', spoken('## *Hi* ~there~ 😀 `rm -rf /`'))
  check('each sentence in its own language', ['Wat wil je dat ik doe?', 'What do you want me to do?', 'こんにちは。'].map((t) => tongue(t, 'en')).join() === 'nl,en,ja' && tongue('OK', 'nl') === 'nl')
  check('a sentence that sounds unfinished waits longer', ['What is it?', 'Ja', 'Stop.'].every(finished) && !['Could you tell me about the', 'I want to go, um', 'Ik wil graag een', 'call me tomorrow maybe', '行きたいけど'].some(finished))
  check('what was heard of a sentence', heardPart('one two three four', 0.5) === 'one two' && heardPart('one two', 1) === 'one two' && heardPart('one two', 0) === '')
  check('the note says how to talk, and that speech allows nothing', /one to three short spoken sentences/.test(callNote({})) && /never counts as allowing/.test(callNote({})) && /Answer in Dutch/.test(callNote({ language: 'nl' })) && /spoke Japanese just now: answer in Japanese/.test(callNote({ spoke: 'ja' })))
  check('nothing to say about replies that were heard whole', heardNote([{}, { voice: { spoken: true } }]) === '')
  const told = transcript(null, [{ id: 1, role: 'user', content: 'Tell me' }, { id: 2, role: 'assistant', content: 'One. Two. Three.', voice: { heard: 'One.' } }] as Msg[], new Map(), 10_000)
  check('a compaction reads what was heard', /Agent: One\. Two\. Three\./.test(told) && /interrupted: the user heard it up to “One\.”/.test(told), told)
}

// --- the model -----------------------------------------------------------------------------------------

type Message = { role: string; content: string; tool_calls?: unknown[]; tool_name?: string }
type Asked = { messages: Message[]; at: number }
const asked: Asked[] = []
let gate: (() => void)[] = []
const release = () => gate.splice(0).forEach((f) => f())
const STORY = Array.from({ length: 40 }, (_, i) => `This is sentence number ${i + 1} of the long story.`)
const FORMATTED = 'Tomorrow is mostly dry.\n---\n| Day | Rain |\n|---|---|\n| Monday | SECRETCELL |\n\n```js\nSECRETCODE\n```\n'
let modelMs = 40
const send = (res: ServerResponse, status: number, body: unknown) => void res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
const words = (m: Message) => m.content.replace(/^\(A note from the app[^\n]*\n\n/, '')
const ollama = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', async () => {
    if (req.url === '/api/me') return send(res, 200, {})
    if (req.url === '/api/tags') return send(res, 200, { models: [{ name: 'local' }] })
    if (req.url === '/api/show') return send(res, 200, { capabilities: ['tools'], model_info: { 'x.context_length': 1_000_000 } })
    if (req.url === '/api/web_search') {
      await new Promise<void>((r) => gate.push(r))
      return send(res, 200, { results: [{ title: 'Lanterns', url: 'https://lanterns.example/', content: 'FOUND paper lanterns.' }] })
    }
    if (req.url === '/api/web_fetch') return send(res, 200, { title: 'A page', content: 'The page itself.', links: [] })
    if (req.url !== '/api/chat') return send(res, 404, {})
    const body = JSON.parse(raw) as { messages: Message[]; tools?: unknown[]; stream?: boolean; format?: unknown }
    if (body.format || body.stream === false || !body.messages[0]?.content.includes('current thread ID')) return send(res, 200, { message: { content: '{"title":"A call"}' }, done: true })
    asked.push({ messages: body.messages, at: performance.now() })
    const from = body.messages.map((m) => m.role === 'user' && !m.content.includes('The user is on a voice call')).lastIndexOf(true)
    const text = words(body.messages[from] ?? { role: 'user', content: '' }).toLowerCase()
    const done = body.messages.slice(from + 1).filter((m) => m.role === 'tool').length
    const tooled = body.messages.some((m) => m.role === 'tool')
    await sleep(modelMs)
    const say = (content: string) => !res.destroyed && res.write(`${JSON.stringify({ message: { content } })}\n`)
    const call = (name: string, args: unknown) => res.write(`${JSON.stringify({ message: { content: '', tool_calls: [{ function: { name, arguments: args } }] } })}\n`)
    // Asked to go on with a story that was cut off: from the sentence after the last it has.
    const told = STORY.findLastIndex((s) => body.messages.slice(from + 1).some((m) => m.role === 'assistant' && m.content.includes(s)))
    if (/story/.test(text)) for (const s of STORY.slice(told + 1)) (say(`${s} `), await sleep(120))
    else if (/look it up/.test(text) && !done) call('web_search', { query: 'lanterns' })
    else if (/look it up/.test(text)) say('I found paper lanterns.')
    else if (/learn the word/.test(text) && done < 2) call('add_vocabulary_term', { term: 'NetBird', variants: ['netburt'] })
    else if (/learn the word/.test(text)) say('I have learned it.')
    else if (/weather/.test(text)) for (const c of FORMATTED.match(/[\s\S]{1,7}/g)!) (say(c), await sleep(2))
    else if (/slow/.test(text)) (await sleep(900), say('That took a while.'))
    else if (/fail/.test(text)) return send(res, 500, { error: 'broken' })
    else if (/yes|and also/.test(text) && tooled) say('Noted what you added.')
    else say('Hello there. This is the second sentence. And here is a third one.')
    res.end(`${JSON.stringify({ message: { content: '' }, done: true, prompt_eval_count: 10, eval_count: 10 })}\n`)
  })
})

// --- the server ------------------------------------------------------------------------------------------

const whispered: string[] = []
const whisper = createServer((req, res) => {
  let raw = ''
  req.setEncoding('latin1')
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    if (!req.url!.endsWith('/transcriptions')) return send(res, 200, {})
    whispered.push(/name="language"\r\n\r\n(\w+)/.exec(raw)?.[1] ?? '')
    send(res, 200, { text: 'By Whisper: net burt.', language: 'english' })
  })
})
const dir = mkdtempSync(join(tmpdir(), 'call-'))
const speech = await speechStub(join(dir, 'speech.sock'))
await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r))
await new Promise<void>((r) => whisper.listen(0, '127.0.0.1', r))
const server = new Server({ OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as { port: number }).port}`, OLLAMA_API_KEY: 'k', GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1', SPEECH_SOCKET: join(dir, 'speech.sock'), CALL_SILENCE_S: '10', STT_URL: `http://127.0.0.1:${(whisper.address() as { port: number }).port}` })
process.env.DATA_DIR = server.data
const { database, encrypt, sha256 } = await import('../server/db.ts')
const db = database()
db.exec('PRAGMA busy_timeout = 5000')
const now = Date.now()
const sids = [1, 2].map((id) => {
  const sid = randomBytes(24).toString('hex')
  db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, `call-check-${id}`, encrypt('none'), now, now)
  db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(sid), id, now, now + 86400_000)
  return sid
})
const [sid, otherSid] = sids
await server.start()

type Saved = { id: number; role: string; content: string; toolCalls?: unknown[]; meta?: { kind: string }; voice?: { spoken?: boolean; heard?: string } }
type Got = { thread: { id: string; running: boolean; queue: { text: string; steer?: boolean }[]; interrupted: { reason: string } | null }; messages: Saved[]; pending: { callId: string; kind: string }[] }
const request = async (method: string, path: string, body?: unknown, who = sid) =>
  fetch(`${server.origin}/api${path}`, { method, headers: { Cookie: `mvlos_sid=${who}`, ...(await asPage(who)), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
const api = async <T = Got>(method: string, path: string, body?: unknown, who = sid): Promise<T> => {
  const res = await request(method, path, body, who)
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return (await res.json()) as T
}
await api('PUT', '/state/agents', { value: { replySuggestions: false, titleRefresh: false } })
const newThread = async (permission = 'auto', who = sid) => (await api<{ id: string }>('POST', '/agents/threads', { mode: 'quick', tools: ['web', 'memory'], model: 'local', permission }, who)).id
const get = (id: string) => api('GET', `/agents/threads/${id}`)
const rest = (id: string) => waitFor('the thread is at rest', async () => !(await get(id)).thread.running, 10_000)
const roles = (g: Got) => g.messages.map((m) => (m.meta?.kind === 'steer' ? 'steer' : m.role)).join(' ')
const address = (id: string, port = server.port, more = '') => `ws://localhost:${port}/api/agents/call?thread=${id}&zone=Europe/Amsterdam${more}`
const dial = (id: string, o: { port?: number; who?: string; origin?: string; more?: string } = {}) => new Caller(address(id, o.port, o.more), { Cookie: `mvlos_sid=${o.who ?? sid}`, Origin: o.origin ?? `http://localhost:${o.port ?? server.port}` })
const ready = async (c: Caller) => (await c.wait('ready', () => c.of('state').some((m) => m.state === 'ready')), c)
const lastAsked = () => asked.at(-1)!
const saidTo = (a: Asked) => a.messages.filter((m) => m.role !== 'system').map((m) => `${m.role}: ${m.content}`).join('\n')
const spokenText = () => speech.spoken.map((s) => s.text)
const own = (c: Caller) => c.of('line').filter((l) => l.own).map((l) => String(l.text))

const only = process.env.CALL_ONLY
async function part(name: string, run: (id: string, c: Caller) => Promise<void>, o: { permission?: string; dial?: boolean } = {}) {
  if (only && !name.includes(only)) return
  console.log(`\n${name}`)
  asked.length = 0
  speech.spoken.length = 0
  let c: Caller | null = null
  try {
    const id = await newThread(o.permission)
    c = o.dial === false ? null : await ready(dial(id))
    await run(id, c!)
  } catch (e) {
    check(`${name}: it ran through`, false, String((e as Error).stack ?? e).slice(0, 700))
  }
  release()
  c?.close()
  await waitFor('the line is free', () => speech.calls === 0).catch(() => check('the place is free again', false))
}

try {
  await part('An ordinary turn', async (id, c) => {
    check('it says that the models load first', c.of('state')[0]?.state === 'loading')
    await c.say('Hello, how are you?')
    await c.wait('the answer', () => c.of('played').length === 0 && c.lines.length === 3 && c.lines.every((l) => l.told))
    const g = await get(id)
    check('what was said is a message of the user\'s, marked as spoken, and the answer a reply', roles(g) === 'user assistant' && g.messages[0].content === 'Hello, how are you?' && g.messages[0].voice?.spoken === true, g.messages)
    check('read aloud sentence by sentence, in the chosen voice', same(spokenText(), ['Hello there.', 'This is the second sentence.', 'And here is a third one.']) && speech.spoken.every((s) => s.voice === 'jane' && s.language === 'en'), speech.spoken)
    check('heard whole: nothing is said of it', g.messages[1].voice === undefined, g.messages[1])
    const a = lastAsked().messages
    check('how to talk goes last, not in the cached start', !a[0].content.includes('voice call') && a.at(-1)!.content.includes('The user is on a voice call'), a.at(-1))
    await api('PUT', '/state/agents-calls', { value: { voice: 'daan', pause: 0.35, chatLanguage: true } })
    await c.say('Hallo, hoe gaat het met je?')
    await c.wait('another answer', () => speech.spoken.length > 3)
    check('a voice changed in Settings counts from the next answer', speech.spoken.at(-1)!.voice === 'daan')
    check('answers in the language of the chat, when Settings says so', /Answer in (English|Dutch), the language of this chat/.test(lastAsked().messages.at(-1)!.content))
    check('the start of the request is the same as before (the cache holds)', same(lastAsked().messages.slice(0, 2), a.slice(0, 2)))
    await api('PUT', '/state/agents-calls', { value: {} })
  })

  await part('Formatting', async (id, c) => {
    await c.say('What is the weather?')
    await c.wait('the gist', () => c.of('idle').length > 0 && speech.spoken.length > 0)
    await rest(id)
    check('only the gist is read aloud', same(spokenText(), ['Tomorrow is mostly dry.']), spokenText())
    check('the rest is in the chat', /SECRETCELL[\s\S]*SECRETCODE/.test((await get(id)).messages[1].content))
  })

  await part('Interrupting', async (id, c) => {
    await c.say('Tell me a long story.')
    await c.wait('the third sentence', () => c.lines.length >= 3 && c.lines[2].at !== null && performance.now() > c.lines[2].at! + 300)
    const before = speech.spoken.length
    const at = c.begin('Hello again, stop that.')!
    await waitFor('the turn stops', async () => !(await get(id)).thread.running, 2000)
    const g = await get(id)
    check('the turn ends at once, without saying it was stopped', g.thread.interrupted === null, g.thread)
    check('what was written so far stays', roles(g) === 'user assistant' && g.messages[1].content.startsWith(STORY[0]) && !g.messages[1].content.includes(STORY[39]), g.messages[1])
    await c.quiet()
    await c.wait('the next answer', () => c.of('line').some((l) => l.text === 'Hello there.'))
    check('no more of the story', !spokenText().slice(before).some((t) => t.includes('story')), spokenText().slice(before))
    const heard = (await get(id)).messages[1].voice?.heard ?? ''
    check('what was heard is kept with it', heard.startsWith(`${STORY[0]} ${STORY[1]} This is`) && !heard.includes('number 4') && at.part < 1, { heard, at })
    const told = lastAsked().messages.filter((m) => m.role === 'user').find((m) => m.content.includes('Hello again'))!
    check('the next turn is told where it stopped, before what was said', /interrupted you[\s\S]*“[\s\S]*number 2[\s\S]*nothing after that\.\n\nHello again/.test(told.content), told.content)
    await rest(id)
    await c.say('Hello once more?')
    await waitFor('one more', () => asked.length === 3)
    check('and so is a later one, word for word', saidTo(lastAsked()).includes(told.content), saidTo(lastAsked()))
    // An answer that was written whole before it was heard whole.
    await c.wait('its first sentence', () => c.lines.length >= 1 && c.lines[0].at !== null && performance.now() > c.lines[0].at! + 1400)
    await rest(id)
    await c.say('Hello, and one thing.')
    await waitFor('and on', () => asked.length === 4)
    check('also an answer that was written already', /^Hello there\. This/.test((await get(id)).messages.findLast((m) => m.voice?.heard !== undefined)?.voice?.heard ?? ''), (await get(id)).messages.map((m) => m.voice))
  })

  await part('Carrying on after a pause', async (id, c) => {
    modelMs = 700
    c.begin('Could you tell me something about the')
    await sleep(40)
    await c.quiet()
    await sleep(500)
    check('an unfinished sentence is waited for', asked.length === 0 && !c.of('you').length)
    c.begin(' weather, I mean the news?')
    await sleep(40)
    await c.quiet()
    await c.wait('one message', () => c.of('you').length === 1)
    check('what comes within the pause is the same message', c.of('you')[0].text === 'Could you tell me something about the weather, I mean the news?', c.of('you'))
    await waitFor('the model is asked', () => asked.length === 1)
    await sleep(100)
    c.begin(' And also the sports.')
    await sleep(40)
    await c.quiet()
    await c.wait('said again whole', () => c.of('you').length === 2)
    await waitFor('asked again', () => asked.length === 2)
    await rest(id)
    const g = await get(id)
    check('so is what comes before the answer has begun: one message, answered once', roles(g) === 'user assistant' && g.messages[0].content === 'Could you tell me something about the weather, I mean the news? And also the sports.', g.messages)
    check('the model never saw it cut in two', saidTo(lastAsked()).match(/user: Could/g)?.length === 1, saidTo(lastAsked()))
    modelMs = 40
    await c.wait('heard', () => c.lines.length > 0 && c.lines.every((l) => l.told))
    await sleep(100)
    await c.say('Hello, one.')
    await c.wait('it only just starts', () => c.lines.length > 0 && c.lines[0].at !== null && performance.now() > c.lines[0].at! + 200)
    await c.say(' Two as well.')
    await waitFor('asked with both', () => asked.length === 4)
    await rest(id)
    const h = await get(id)
    check('and right after it began to talk', roles(h) === 'user assistant user assistant' && h.messages[2].content === 'Hello, one. Two as well.' && h.messages[3].voice === undefined, h.messages.slice(2))
  })

  await part('A sound without words', async (id, c) => {
    speech.msPerChar = 60
    await c.say('Hello, good morning.')
    await c.wait('the second sentence', () => c.lines.length >= 2 && c.lines[1].at !== null && performance.now() > c.lines[1].at! + 700)
    await rest(id)
    c.begin('', 0)
    c.ws.send(Buffer.alloc(1024))
    await c.quiet()
    await c.wait('it goes on', () => c.of('nothing').length === 1 && c.lines.length === 2)
    speech.msPerChar = 25
    await c.wait('to the end', () => c.lines.every((l) => l.told))
    await sleep(100)
    check('the answer goes on from the sentence it was in', same(spokenText(), ['Hello there.', 'This is the second sentence.', 'And here is a third one.', 'This is the second sentence.', 'And here is a third one.']), spokenText())
    const g = await get(id)
    check('no message, no turn, and it counts as heard', roles(g) === 'user assistant' && g.messages[1].voice === undefined && asked.length === 1, g.messages)
    modelMs = 600
    await c.say('Hello, and good night.')
    await waitFor('the model thinks', () => asked.length === 2)
    c.begin('', 0)
    await c.quiet()
    await waitFor('asked once more', () => asked.length === 3)
    await rest(id)
    modelMs = 40
    const h = await get(id)
    check('one while it thinks: the same message is answered after all', roles(h) === 'user assistant user assistant' && h.messages[2].content === 'Hello, and good night.', h.messages.slice(2))
  })

  await part('A sound without words while the answer is written', async (id, c) => {
    speech.msPerChar = 5
    await c.say('Tell me a long story.')
    await c.wait('the ninth sentence', () => c.lines.length >= 9 && c.lines[8].at !== null && performance.now() > c.lines[8].at! + 100)
    check('it is still being written', (await get(id)).thread.running)
    const at = c.begin('', 0)!
    await c.quiet()
    await c.wait('nothing was said', () => c.of('nothing').length === 1)
    await waitFor('the story is written to its end', async () => (await get(id)).messages.some((m) => m.content.includes(STORY[39])), 12_000)
    await c.wait('and heard to its end', () => c.lines.some((l) => l.text === STORY[39] && l.told), 12_000)
    const lines = c.of('line').map((l) => String(l.text))
    const again = lines.slice(lines.lastIndexOf(STORY.find((s) => c.of('line').some((l) => l.id === at.line && l.text === s))!))
    check('every sentence after it, once, and none by halves', same(again, STORY.slice(STORY.indexOf(again[0]))), again)
    const g = await get(id)
    check('no message of the user, and the whole story once', g.messages.filter((m) => m.role === 'user').length === 1 && STORY.every((s) => g.messages.map((m) => m.content).join(' ').split(s).length === 2), g.messages)
    check('the model is told to go on where it was', asked.length === 2 && /cut off by a noise/.test(saidTo(lastAsked())), saidTo(lastAsked()).slice(-900))
    speech.msPerChar = 25
  })

  await part('Tools', async (id, c) => {
    await c.say('Please look it up.')
    await waitFor('the search runs', () => gate.length === 1)
    await c.wait('a word while it takes long', () => own(c).length === 1, 4000)
    check('“one moment”, once', own(c)[0] === 'One moment, let me look into that.', own(c))
    c.begin('And also blue ones, please.')
    await sleep(40)
    await c.quiet()
    await waitFor('it waits for the tool', async () => (await get(id)).thread.queue.length === 1)
    const g = await get(id)
    check('what is said while a tool runs does not cut it off: it waits for the next step', g.thread.running && g.thread.queue[0].steer === true && gate.length === 1 && asked.length === 1, g.thread)
    release()
    await c.wait('the answer', () => c.of('line').some((l) => l.text === 'Noted what you added.'))
    await rest(id)
    const h = await get(id)
    check('the tool ran once, its result is in the thread, and the words came after it, as spoken', roles(h) === 'user assistant tool steer assistant' && /FOUND/.test(h.messages[2].content) && h.messages[3].voice?.spoken === true, h.messages)
    check('the model is told they came in halfway', lastAsked().messages.at(-1)!.content.includes('while you were working'), lastAsked().messages.at(-1))
  })

  await part('Stop while a tool runs', async (id, c) => {
    await c.say('Please look it up.')
    await waitFor('the search runs', () => gate.length === 1)
    await api('POST', `/agents/threads/${id}/stop`)
    await rest(id)
    const g = await get(id)
    check('the call it made is not left open: the thread says it was stopped', roles(g) === 'user assistant tool' && /stopped before this was done/.test(g.messages[2].content) && g.thread.interrupted?.reason === 'stopped', g.messages)
    release()
    await c.say('Hello, are you there?')
    await c.wait('the call goes on', () => c.of('line').some((l) => l.text === 'Hello there.'))
  })

  await part('A card', async (id, c) => {
    await c.say('Please learn the word.')
    await waitFor('the card', async () => (await get(id)).pending.length === 1)
    await c.wait('it says that something waits', () => own(c).length === 1)
    check('the voice only says so', /on your screen/.test(own(c)[0]) && c.of('waiting').some((m) => m.on === true), own(c))
    const card = (await get(id)).pending[0]
    await c.say('Yes, do it.')
    await c.wait('says so again', () => own(c).length === 2)
    await sleep(300)
    const g = await get(id)
    check('a spoken yes answers nothing: the card still waits, and the words with it', g.pending.length === 1 && g.pending[0].callId === card.callId && g.thread.running && g.thread.queue[0]?.text === 'Yes, do it.', g)
    check('nor does it decline', asked.length === 2)
    await api('POST', `/agents/threads/${id}/approve`, { callId: card.callId, allow: true })
    await c.wait('the answer after a tap', () => c.of('line').some((l) => l.text === 'Noted what you added.'))
    await rest(id)
    const h = await get(id)
    check('the tap did, and the words came after it', roles(h) === 'user assistant tool assistant tool steer assistant' && /NetBird/.test(h.messages[4].content), [roles(h), h.messages[4]])
  }, { permission: 'default' })

  await part('Typing, and Stop', async (id, c) => {
    const typed = request('POST', `/agents/threads/${id}/messages`, { text: 'Tell me a long story.' }).then((r) => r.text())
    await c.wait('a typed message is answered aloud', () => c.lines.length >= 2 && c.lines[1].at !== null)
    check('it is not marked as spoken', (await get(id)).messages[0].voice === undefined)
    await api('POST', `/agents/threads/${id}/stop`)
    await typed
    const n = speech.spoken.length
    await sleep(300)
    check('Stop stops the voice\'s supply too', speech.spoken.length <= n + 3 && !(await get(id)).thread.running)
    await c.say('Hello, this fails.')
    await c.wait('a failure is said, and shown', () => c.of('error').length > 0 && own(c).some((t) => /went wrong/.test(t)), 15_000)
  })

  await part('Who may call', async (id, c) => {
    check('offered to an admin', (await api<{ available: boolean }>('GET', '/agents/call')).available)
    check('not to another account', !(await api<{ available: boolean }>('GET', '/agents/call', undefined, otherSid)).available)
    const refusals: [string, Caller][] = [
      ['an account that is no admin', dial(await newThread('auto', otherSid), { who: otherSid })],
      ['nobody signed in', dial(id, { who: 'nobody' })],
      ['another site', dial(id, { origin: 'https://evil.example' })],
      ['a chat that is not there', dial('00000000-0000-4000-8000-000000000000')],
    ]
    for (const [who, x] of refusals) {
      await waitFor(who, () => !!x.closed)
      check(`${who} is refused before anything opens`, x.closed!.code === 1006 && !x.got.length, [x.closed, x.got])
    }
    const second = dial(await newThread())
    await waitFor('the second call', () => !!second.closed)
    check('a second call is refused, clearly', second.of('over')[0]?.why === 'busy' && /already/.test(String(second.of('over')[0]?.text)) && !c.closed, second.got)
    check('a voice\'s sample is a sound file, for admins', (await request('POST', '/agents/call/sample', { voice: 'eve', language: 'nl' })).headers.get('content-type') === 'audio/wav' && (await request('POST', '/agents/call/sample', { voice: 'eve' }, otherSid)).status === 403)
    db.prepare('DELETE FROM sessions WHERE id = ?').run(sha256('x'))
    await api('DELETE', `/agents/threads/${id}`)
    await waitFor('the chat is deleted', () => !!c.closed)
    check('a deleted chat ends its call, and says so', c.of('over')[0]?.why === 'deleted', c.got.at(-1))
  })

  await part('The service is taken, or gone', async (id) => {
    speech.calls++
    const busy = dial(id)
    await waitFor('refused', () => !!busy.closed)
    speech.calls--
    check('all places taken: busy', busy.of('over')[0]?.why === 'busy' && /Another call/.test(String(busy.of('over')[0].text)), busy.got)
    speech.down = true
    const gone = dial(id)
    await waitFor('refused', () => !!gone.closed)
    speech.down = false
    check('no answer: it says so', gone.of('over')[0]?.why === 'failed' && !!gone.of('over')[0].text, gone.got)
  }, { dial: false })

  await part('Dictation', async (id) => {
    const dictate = (language = '') => api<{ text: string; backend: string }>('POST', '/agents/transcribe', { audio: saying('x').toString('base64'), mime: 'audio/webm', ...(language ? { language } : {}) })
    const offered = async (language = '') => (await api<{ backend: string }>('GET', `/agents/transcribe?language=${language}`)).backend
    await api('POST', '/agents/dictation/terms', { term: 'NetBird', variants: ['net burt'] })
    speech.hears = ['Please open net burt.']
    check('detected, Dutch, English, Japanese and others it knows go to the speech service', (await Promise.all(['', 'nl', 'en', 'ja', 'de', 'ko', 'uk'].map(offered))).every((b) => b === 'speech'))
    check('Turkish, Arabic and Hindi to Whisper, as before', (await Promise.all(['tr', 'ar', 'hi'].map(offered))).every((b) => b === 'self-hosted'))
    const a = await dictate('nl')
    check('the vocabulary corrects what it writes', a.text === 'Please open NetBird.' && a.backend === 'speech' && speech.files.at(-1)?.language === 'nl', a)
    const b = await dictate('tr')
    check('Whisper gets the language picked', b.backend === 'self-hosted' && whispered.at(-1) === 'tr' && b.text === 'By Whisper: NetBird.', b)
    const c = await ready(dial(id))
    await c.say('Tell me a long story.')
    await c.wait('it speaks', () => c.lines.length > 1 && c.lines[1].at !== null)
    const d = await dictate()
    check('during a call it works too, and the call goes on', d.backend === 'speech' && !c.closed && c.lines.length > 1)
    c.close()
    speech.down = true
    const e = await dictate()
    check('the service does not answer: Whisper writes this one down', e.backend === 'self-hosted' && e.text === 'By Whisper: NetBird.', e)
    check('and is what is offered meanwhile', (await offered()) === 'self-hosted')
    speech.down = false
    speech.hears = []
  }, { dial: false })

  await part('A dropped connection', async (id) => {
    const line = await slowLine(server.port, 5)
    const c = await ready(dial(id, { port: line.port }))
    const mine = String(c.of('state')[0].id)
    await c.say('Tell me a long story.')
    await c.wait('two sentences', () => c.lines.length >= 3 && c.lines[1].told)
    line.cut()
    await rest(id)
    const g = await get(id)
    check('the answer goes on and is in the chat whole', g.messages[1].content.includes(STORY[39]) && g.thread.interrupted === null, g.messages[1])
    await waitFor('its place is free', () => speech.calls === 0)
    // A line that says nothing more, without closing.
    const d = await ready(dial(id, { more: `&was=${mine}` }))
    check('calling again right away works', !d.closed)
    modelMs = 500
    await d.say('Hello, first half.')
    await waitFor('the model thinks', () => asked.length === 2)
    d.begin(' And')
    await waitFor('stopped for it', async () => !(await get(id)).thread.running)
    d.close()
    await waitFor('answered all the same', () => asked.length === 3)
    await rest(id)
    modelMs = 40
    check('a message whose answer was held back for more words is answered after all', roles(await get(id)) === 'user assistant user assistant' && (await get(id)).messages[2].content === 'Hello, first half.', (await get(id)).messages.slice(2))
    line.close()
  }, { dial: false })

  await part('Silence', async (_id, c) => {
    await c.wait('a warning', () => c.of('warn').length === 1, 9000)
    await sleep(100)
    check('it asks whether anybody is there', own(c).some((t) => /still there/.test(t)))
    c.send({ type: 'stay' })
    await c.wait('taken back', () => c.of('warn').at(-1)?.seconds === 0)
    await waitFor('and then it ends', () => !!c.closed, 18_000)
    check('it ends by itself, and says why', c.of('over')[0]?.why === 'silence', c.got.at(-1))
  })

  await part('Signing out', async (_id, c) => {
    const res = await fetch(`${server.origin}/api/auth/logout`, { method: 'POST', headers: { Cookie: `mvlos_sid=${sid}`, ...(await asPage(sid)), Origin: server.origin } })
    await waitFor('the call ends', () => !!c.closed)
    check('signing out ends the call at once', res.ok && c.of('over')[0]?.why === 'signed-out', [res.status, c.got.at(-1)])
    db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 1, ?, ?)').run(sha256(sid), now, now + 86400_000)
  })

  // --- how fast ---------------------------------------------------------------------------------------------
  const speeds: Record<string, CallRecord> = {}
  for (const [name, way, jitter] of [['next door', 0, 0], ['250 ms there and back', 125, 25]] as const)
    await part(`Timings, ${name}`, async (id) => {
      const line = await slowLine(server.port, way, jitter)
      const c = await ready(dial(id, { port: line.port }))
      await sleep(900)
      for (let i = 0; i < 5; i++) {
        await c.say(`Hello number ${i}, how are you?`)
        await c.wait('the first sound', () => c.totals.length === i + 1)
        if (i === 3) line.stall(700)
        await c.wait('heard', () => c.lines.length === 3 && c.lines.every((l) => l.told), 12_000)
      }
      c.send({ type: 'stat', cut: 12, stop: 90 })
      c.send({ type: 'stat', stall: 120 })
      await sleep(way * 2 + 200)
      c.send({ type: 'bye', at: null })
      await waitFor('hung up', () => !!c.closed)
      const s = await api<{ voice?: { calls: CallRecord[]; all: CallRecord[] } }>('GET', `/agents/threads/${id}/stats`)
      const r = s.voice!.calls[0]
      speeds[name] = r
      check('every answer is measured, with the message it is in', r.answers.length === 5 && r.answers.every((a) => a.message !== null), r.answers)
      check('the parts add up to what the caller went through', r.answers.every((a, i) => Math.abs(a.pause + a.hearing + a.prepare + a.tools + a.token + a.sentence + a.voice + a.network + a.buffer - a.total) <= 12 && Math.abs(a.total - c.totals[i]) <= 1), r.answers)
      check('interruptions, stalls and the round trip are kept too', r.cuts[0] === 12 && r.stops[0] === 90 && r.stalls[0] === 120 && r.rtt.length > 3, r)
      check('only numbers are kept', !/[a-z ]{12,}/i.test(JSON.stringify(r).replace(/"[a-zA-Z]+":/g, '').replace(r.id, '')))
      for (const [k, v] of callLines([r])) console.log(`       ${k}: ${v}`)
      console.log(`       e.g. ${answerLine(r.answers[1])}`)
      line.close()
    }, { dial: false })
  if (speeds['next door'] && speeds['250 ms there and back']) {
    const total = (n: string) => percentile(speeds[n].answers.map((a) => a.total), 0.5)!
    const more = total('250 ms there and back') - total('next door')
    const rtt = percentile(speeds['250 ms there and back'].rtt, 0.5)!
    check(`a long line costs no more than one round trip (${Math.round(more)} ms for ${Math.round(rtt)} ms)`, more < rtt + 60, { more, rtt })
    check('and the round trip is measured', rtt > 230 && rtt < 330, rtt)
  }

  // --- without the service --------------------------------------------------------------------------------------
  if (!only || 'without the service'.includes(only)) {
    console.log('\nA server without the speech service')
    const plain = new Server({ OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as { port: number }).port}`, OLLAMA_API_KEY: 'k', GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1', SPEECH_SOCKET: '', STT_URL: '' })
    process.env.DATA_DIR = server.data
    await server.stop()
    rmSync(plain.data, { recursive: true, force: true })
    ;(plain as { data: string }).data = server.data
    await plain.start()
    const ask = async (path: string) => (await fetch(`${plain.origin}/api${path}`, { headers: { Cookie: `mvlos_sid=${sid}`, ...(await asPage(sid)) } })).json() as Promise<Record<string, unknown>>
    check('it starts, and offers no calls', (await ask('/agents/call')).available === false)
    check('dictation is as it was', same(await ask('/agents/transcribe'), { available: false, backend: null }), await ask('/agents/transcribe'))
    const x = new Caller(address('00000000-0000-4000-8000-000000000000', plain.port), { Cookie: `mvlos_sid=${sid}`, Origin: plain.origin })
    await waitFor('refused', () => !!x.closed)
    check('a call is refused', !x.got.length)
    await plain.stop()
  }
} catch (e) {
  check('the check ran through', false, String((e as Error).stack ?? e))
}

speech.close()
ollama.closeAllConnections()
ollama.close()
whisper.closeAllConnections()
whisper.close()
await server.dispose().catch(() => {})
rmSync(dir, { recursive: true, force: true })
console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
export type { Said }
