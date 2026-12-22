// Stand-ins for the checks of what happens when a model can't be reached (agents-backup.ts) and of
// the morning check-in (agents-checkin.ts): a local model server behind a custom OpenAI-compatible
// endpoint that can be switched off, broken and back on; a paid backup (the OpenAI Responses API);
// and Ollama's web search.

import { createServer, type Server as HttpServer, type ServerResponse } from 'node:http'

export type Call = { name: string; arguments: Record<string, unknown> }
/** What a stand-in model says to one request. */
export type Say = { content?: string; calls?: Call[] }
export type Ask = { /** Every message's text, system first */ text: string[]; system: string; lastUser: string; /** Tool results in the request */ results: number; tools: string[]; model: string }

export type Mode = 'up' | 'down' | 'hang' | { status: number; body: unknown; headers?: Record<string, string> } | 'cut'

const listen = (s: HttpServer, port = 0) => new Promise<number>((done) => s.listen(port, '127.0.0.1', () => done((s.address() as { port: number }).port)))
const body = (req: NodeJS.ReadableStream) =>
  new Promise<string>((done) => {
    let raw = ''
    req.on('data', (d) => (raw += d))
    req.on('end', () => done(raw))
  })
const send = (res: ServerResponse, status: number, v: unknown, headers: Record<string, string> = {}) => res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(v))

type ChatMessage = { role: string; content: unknown }
const textOf = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (p as { text?: string }).text ?? '').join(' ') : '')

/** The custom OpenAI-compatible server on the user's own machine. */
export class Local {
  mode: Mode = 'up'
  /** Requests for an answer it took, newest last */
  asked: Ask[] = []
  models = ['muse']
  say: (ask: Ask) => Say
  /** Run after a reply was sent (to switch it off half way through a run) */
  after: ((ask: Ask) => void) | null = null
  port = 0
  private server: HttpServer | null = null
  constructor(say: (ask: Ask) => Say) {
    this.say = say
  }
  get url() {
    return `http://127.0.0.1:${this.port}/v1`
  }
  async start() {
    this.mode = 'up'
    if (this.server) return
    this.server = createServer((req, res) => void this.handle(req, res))
    this.port = await listen(this.server, this.port)
  }
  /** Switched off: the connection is refused. */
  async stop() {
    this.mode = 'down'
    const s = this.server
    this.server = null
    if (!s) return
    const closed = new Promise<void>((done) => s.close(() => done()))
    s.closeAllConnections()
    await closed
  }
  private async handle(req: import('node:http').IncomingMessage, res: ServerResponse) {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    const raw = await body(req)
    if (path === '/v1/models') return void send(res, 200, { data: this.models.map((id) => ({ id, context_length: 32768 })) })
    if (path !== '/v1/chat/completions') return void send(res, 404, { error: { message: 'no such path' } })
    if (this.mode === 'hang') return
    if (typeof this.mode === 'object') return void send(res, this.mode.status, this.mode.body, this.mode.headers)
    const q = JSON.parse(raw) as { model: string; messages: ChatMessage[]; tools?: { function: { name: string } }[] }
    const text = q.messages.map((m) => textOf(m.content))
    const users = q.messages.filter((m) => m.role === 'user')
    const ask: Ask = { text, system: textOf(q.messages.find((m) => m.role === 'system')?.content), lastUser: textOf(users.at(-1)?.content), results: q.messages.filter((m) => m.role === 'tool').length, tools: (q.tools ?? []).map((t) => t.function.name), model: q.model }
    this.asked.push(ask)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const chunk = (v: unknown) => res.write(`data: ${JSON.stringify(v)}\n\n`)
    if (this.mode === 'cut') {
      chunk({ choices: [{ delta: { content: 'Half a ' } }] })
      return void setTimeout(() => res.destroy(), 30)
    }
    const said = this.say(ask)
    if (said.content) chunk({ choices: [{ delta: { content: said.content } }] })
    for (const [i, c] of (said.calls ?? []).entries()) chunk({ choices: [{ delta: { tool_calls: [{ index: i, id: `c${i}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } }] } }] })
    chunk({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })
    res.end('data: [DONE]\n\n')
    this.after?.(ask)
  }
}

/** A paid provider as the backup: OpenAI's model list and Responses API. */
export async function startPaid(say: (ask: Ask) => Say, model = 'gpt-5.5') {
  const asked: Ask[] = []
  let failing = false
  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    const raw = await body(req)
    if (path === '/v1/models') return void send(res, 200, { data: [{ id: model, owned_by: 'openai' }] })
    if (path !== '/v1/responses') return void send(res, 404, {})
    if (failing) return void send(res, 500, { error: { message: 'broken' } })
    const q = JSON.parse(raw) as { model: string; input: { type?: string; role?: string; content?: unknown }[]; tools?: { name: string }[] }
    const messages = q.input.filter((i) => i.role)
    const text = messages.map((m) => textOf(m.content))
    const users = messages.filter((m) => m.role === 'user')
    const ask: Ask = { text, system: textOf(messages.find((m) => m.role === 'developer' || m.role === 'system')?.content), lastUser: textOf(users.at(-1)?.content), results: q.input.filter((i) => i.type === 'function_call_output').length, tools: (q.tools ?? []).map((t) => t.name), model: q.model }
    asked.push(ask)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const event = (v: unknown) => res.write(`data: ${JSON.stringify(v)}\n\n`)
    const said = say(ask)
    if (said.content) event({ type: 'response.output_text.delta', delta: said.content })
    for (const [i, c] of (said.calls ?? []).entries()) event({ type: 'response.output_item.done', item: { type: 'function_call', call_id: `p${i}`, name: c.name, arguments: JSON.stringify(c.arguments) } })
    event({ type: 'response.completed', response: { usage: { input_tokens: 1000, output_tokens: 100, total_tokens: 1100 } } })
    res.end()
  })
  const port = await listen(server)
  return { url: `http://127.0.0.1:${port}`, asked, fail: (v: boolean) => void (failing = v), close: () => server.close() }
}

/** Ollama's web search, counted, so a tool run twice shows. */
export async function startSearch() {
  const searched: string[] = []
  const server = createServer(async (req, res) => {
    const raw = await body(req)
    if (req.url === '/api/web_search') return void (searched.push((JSON.parse(raw) as { query: string }).query), send(res, 200, { results: [{ title: 'A result', url: 'https://example.org/a', content: 'Text' }] }))
    if (req.url === '/api/tags') return void send(res, 200, { models: [] })
    send(res, 404, {})
  })
  const port = await listen(server)
  return { url: `http://127.0.0.1:${port}`, searched, close: () => server.close() }
}
