import type { SecretFinding } from '../src/data/artifactGit.ts'

// Likely secrets in what is about to be committed (server/artifactGit.ts): private keys, tokens in
// the formats of well-known services, .env files, and values that look random given to names like
// api_key. A help, not a guarantee: it knows formats, not meaning. What it found never leaves this
// module's caller whole: findings say where and what kind, with at most the format's own prefix.

/** A finding with the text to take out of anything shown. */
export type Found = SecretFinding & { values: string[] }

/** Formats of tokens: what to call it, the prefix that may be shown, and how it looks. All of bounded or linear work, however long a line is. */
const TOKENS: [kind: string, prefix: string, re: RegExp][] = [
  ['a GitHub token', 'gh…_', /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g],
  ['a GitHub token', 'github_pat_', /\bgithub_pat_[A-Za-z0-9_]{60,255}/g],
  ['a GitLab token', 'gl…-', /\bgl(?:pat|dt|rt|cbt|ptt|ft|soat|agent|imt|oas)-[A-Za-z0-9_-]{20,300}/g],
  ['an AWS access key', 'AKIA', /\b(?:AKIA|ASIA)[A-Z2-7]{16}\b/g],
  ['a Google API key', 'AIza', /\bAIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g],
  ['a Google OAuth secret', 'GOCSPX-', /\bGOCSPX-[A-Za-z0-9_-]{28}/g],
  ['a Google access token', 'ya29.', /\bya29\.[A-Za-z0-9_-]{50,2000}/g],
  ['a Slack token', 'xox…-', /\bxox[abeoprs]-(?=[A-Za-z0-9-]*\d)[A-Za-z0-9-]{20,400}/g],
  ['a Slack token', 'xapp-', /\bxapp-\d-[A-Za-z0-9-]{20,400}/g],
  ['a Slack webhook', 'hooks.slack.com/', /\bhooks\.slack\.com\/services\/T[A-Z0-9]{6,14}\/B[A-Z0-9]{6,14}\/[A-Za-z0-9]{20,30}/g],
  ['a Stripe key', 'sk_/rk_', /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,250}/g],
  ['a Stripe webhook secret', 'whsec_', /\bwhsec_[A-Za-z0-9+/=]{24,100}/g],
  ['an Anthropic key', 'sk-ant-', /\bsk-ant-[A-Za-z0-9_-]{20,300}/g],
  ['an OpenAI key', 'sk-', /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,300}/g],
  ['an OpenAI key', 'sk-', /\bsk-[A-Za-z0-9]{48}\b/g],
  ['an OpenRouter key', 'sk-or-', /\bsk-or-v1-[a-f0-9]{64}\b/g],
  ['a Groq key', 'gsk_', /\bgsk_[A-Za-z0-9]{52}\b/g],
  ['a Hugging Face token', 'hf_', /\bhf_[A-Za-z0-9]{34}\b/g],
  ['an npm token', 'npm_', /\bnpm_[A-Za-z0-9]{36}\b/g],
  ['a PyPI token', 'pypi-', /\bpypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,500}/g],
  ['a SendGrid key', 'SG.', /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}/g],
  ['a DigitalOcean token', 'do…_v1_', /\bdo[opr]_v1_[a-f0-9]{64}\b/g],
]

/** Whether a line can have any of them at all: most have none, and are looked at once. */
const TOKEN_HINT = /gh[pousr]_|github_pat_|gl[a-z]{2,5}-|A[KS]IA|AIza|GOCSPX-|ya29\.|xox|xapp-|hooks\.slack|[sr]k_|whsec_|sk-|gsk_|hf_|npm_|pypi-|SG\.|_v1_/

/** Written where a secret goes, instead of one. */
const PLACEHOLDER = /example|sample|placeholder|change[-_ ]?me|your[-_]|dummy|x{4,}|\*{3,}|\.{3}|\$\{|\{\{|process\.env|<[^>]*>|1234567|abcdefg/i

/** How many bits of surprise a character of it holds, on average. */
function entropy(s: string): number {
  const seen = new Map<string, number>()
  for (const c of s) seen.set(c, (seen.get(c) ?? 0) + 1)
  let bits = 0
  for (const n of seen.values()) bits -= (n / s.length) * Math.log2(n / s.length)
  return bits
}
/** Random-looking: long, letters and digits mixed, no words with separators, no address or path. */
const looksRandom = (v: string) =>
  v.length >= 16 && (v.match(/\d/g)?.length ?? 0) >= 2 && /[a-z]/i.test(v) && !/^[a-z]+(?:[-_./:][a-z]*\d{0,3})*$/i.test(v) && !/^(?:https?:|data:|[./]|#|sha\d+-|rgba?\()/i.test(v) && !PLACEHOLDER.test(v) && entropy(v) >= (/^[a-f0-9]+$/i.test(v) ? 3 : 3.5)

const NAME = "(?:api[_-]?key|apikey|secret|passw(?:or)?d|passphrase|(?:access|auth|bearer|refresh|api)[_-]?token|private[_-]?key|credentials?)([A-Za-z0-9_-]{0,30})"
const QUOTED = new RegExp(`${NAME}["'\`]?\\s{0,4}(?:=>|:=|[:=])\\s{0,4}(["'\`])([^"'\`\\s]{16,300})\\2`, 'gi')
const PLAIN = new RegExp(`${NAME}\\s{0,4}[:=]\\s{0,4}([^\\s"'\`#;,]{16,300})\\s*(?:[#;].*)?$`, 'gi')
/** Files where a value stands without quotes. */
const PLAIN_FILE = /(?:^|\/)(?:\.env[^/]*|\.npmrc|\.netrc|[^/]*\.(?:ini|cfg|conf|properties|toml|ya?ml|env))$/i
/** api_key_id, secretName: about a secret, not one. */
const ABOUT = /(?:id|name|type|url|uri|path|label|hint|field|length|size|count|index|header|prefix|public)$/i
const LOGIN_URL = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@"'`]{1,100}:([^\s:/@"'`]{8,200})@/gi

const ENV_FILE = /(?:^|\/)\.env(?:\.[\w-]+)*$/i
const ENV_EXAMPLE = /\.(?:example|sample|template|dist|defaults?)$/i

const KEY_BLOCK = /-----BEGIN (?:[A-Z0-9]{1,12} ){0,3}PRIVATE KEY(?: BLOCK)?-----/g
/** The key itself after its first line, also as one string with \n in it. */
const KEY_BODY = /^(?:\\[nr]|[\s"'`+,]|[A-Za-z-]{1,20}: [^\n\\]{1,100}(?:\\n|\n))*[A-Za-z0-9+/=]{40,}/

/** At most this many are told of one commit. */
export const FINDINGS_MAX = 50

/**
 * What looks like a secret in the lines of `text` for which `on(line)` (from 1) holds. `before`: the
 * file as it was; a value that is in there already is not news. `path` null for a commit message.
 */
export function scanText(path: string | null, text: string, on: (line: number) => boolean = () => true, before = ''): Found[] {
  const out: Found[] = []
  const lines = text.split('\n')
  const add = (line: number, kind: string, shown: string, values: string[]) => {
    if (out.length >= 1000 || out.some((f) => f.line === line && f.values.some((v) => values.some((w) => v.includes(w))))) return
    out.push({ path, line, kind, shown, values })
  }
  KEY_BLOCK.lastIndex = 0
  for (let m; (m = KEY_BLOCK.exec(text)); ) {
    const rest = text.slice(KEY_BLOCK.lastIndex, KEY_BLOCK.lastIndex + 20_000)
    if (!KEY_BODY.test(rest.slice(0, 2000))) continue
    const stop = rest.search(/-----END/)
    const body = rest.slice(0, stop < 0 ? 5000 : stop)
    const first = text.slice(0, m.index).split('\n').length
    const own = body.split('\n')
    const values = own.flatMap((l) => l.split(/\\n|["'`+,\s]/)).filter((s) => s.length >= 8 && !before.includes(s))
    if (values.length && own.some((_, i) => on(first + i))) add(first, 'a private key', '', values)
  }
  lines.forEach((l, i) => {
    if (!on(i + 1) || l.length < 16) return
    if (TOKEN_HINT.test(l)) for (const [kind, prefix, re] of TOKENS) for (const m of l.matchAll(re)) if (!PLACEHOLDER.test(m[0]) && !/EXAMPLE/.test(m[0]) && !before.includes(m[0])) add(i + 1, kind, prefix, [m[0]])
    for (const m of l.matchAll(LOGIN_URL)) if (!PLACEHOLDER.test(m[1]) && /\d/.test(m[1]) && entropy(m[1]) >= 2.75 && !before.includes(m[1])) add(i + 1, 'an address with a password in it', '', [m[1]])
    for (const m of l.matchAll(QUOTED)) if (!ABOUT.test(m[1]) && looksRandom(m[3]) && !before.includes(m[3])) add(i + 1, 'a random-looking value for a key, token or password', '', [m[3]])
    if (path !== null && PLAIN_FILE.test(path)) for (const m of l.matchAll(PLAIN)) if (!ABOUT.test(m[1]) && looksRandom(m[2]) && !before.includes(m[2])) add(i + 1, 'a random-looking value for a key, token or password', '', [m[2]])
  })
  return out
}

/** A file like .env, whatever is in it (not .env.example). */
export const scanName = (path: string): Found[] => (ENV_FILE.test(path) && !ENV_EXAMPLE.test(path) ? [{ path, line: null, kind: 'an .env file, which usually holds secrets', shown: '', values: [] }] : [])

/** `text` with every value of the findings taken out. */
export function maskIn(text: string, found: Found[]): string {
  for (const f of found) for (const v of f.values) text = text.replaceAll(v, `${f.shown}••••••`)
  return text
}
