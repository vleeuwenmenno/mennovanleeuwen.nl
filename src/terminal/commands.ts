import { reserve, singleInput, textWork } from './bounds'
import { downloadJson, checkDownload } from './download'
import { safeJq, boundedJson } from './jq-safe'
import { agentGrepRefusal, parseGrepArgs } from './grepArgs'
import { contributions, headlines, profile, projects } from '../data/profile'
import { countFor, levels, loadContributions } from '../data/contributions'
import { fetchMinecraft, MC_ADDRESS } from '../data/minecraft'
import { loadChangelog, type Release } from '../data/changelog'
import { fetchStars, loadRecents, timeAgo } from '../data/recents'
import { plain } from './ansi'
import { appHere, cvMode } from '../os/cvMode'
import { HANDLE, MENNO_PERSONA, SIGNED_IN_HANDLE } from '../os/identity'
import type { AppId } from '../os/wm'
import { lookupAddress, RECORD_TYPES, resolve, resolverFor } from './dns'
import { pepper } from './pepper'
import { extraCommands } from './extra'
import { appDataCommands } from './appDataCommands'
import { findCommands } from './find'
import { revealEmail } from '../data/email'
import { shortcuts } from '../data/shortcuts'
import { GAME_CATALOG } from '../apps/games/catalog'
import { loadRates, smartCalc } from '../os/smartcalc'
import { THEMES as OMARCHY_THEMES } from '../os/omarchyThemes'
import { ACCENTS, setMode, setTheme, themeLabel, themeSettings } from '../os/theme'
import { reboot, shutdown } from '../os/powerState'
import { openLink } from '../data/links'
import { clearVisits, forgetVisit, visits, type Visit } from '../data/siteHistory'
import { spotlightPrefs } from '../data/spotlightPrefs'
import { asWebAddress } from '../os/linkPreview'
import { appForAccount, getAccount, signedIn } from '../os/account'
import { followGoLink, golinksSite, golinksTemplate, golinksUrl, maskGolinks, parseGolinks, setGolinks } from '../data/golinks'
import { age, dynamic, fileKind, HOME, lookup as siteLookup, prettyPath, resolvePath, type DirNode, type Node } from './vfs'
import { actorOf, checkActor, type Actor, lookup, makeDir, removePath, touchFile, transfer, walk, writeFile } from './fs'
import { loadLibraries, getLibraries, openSeafile, sfPath } from '../data/seafile'
import { importFileOf } from '../data/fileOps'
import { openImport, pimAppFor } from '../data/pimFiles'
import { manPages, mountCommands } from './mount'
import { byteCommands } from './bytecmds'
import { byteLength } from './bytes'
import { allows, canRun, ownerOf, permString } from './modes'
import { chmodCommands } from './chmod'
import { readFile } from './read'
import { nanoCommands } from './nano'
import { skillsCommands } from './skills'
import { widgetCommands } from './widget'
import { agentsCommands } from './agents'
import { vtCommands } from './vt/demo'
import { tarCommands } from './tar'
import { unzipCommands } from './unzip'
import { MEDIA_APP } from '../data/media'
import { aliasesOf, runLine, setShellHooks, SHELL_BUILTINS } from './msh/interp'
import { capabilities, HELP_GROUPS } from './capabilities'
import { meansPath, shellQuote } from './words'
import { MSH_MAN } from '../data/mshReference'

export { runLine, type RunResult } from './msh/interp'

// Output markup understood by the terminal renderer (src/terminal/markup.ts has all of it):
//   {c:green}text{/}      colored span (green, red, yellow, blue, cyan, magenta, muted, accent, bold…)
//   {fg:#rrggbb}text{/}   any colour; {bg:…} for the background
//   {link:https://…}text{/}  clickable link
//   {anim:sl}{/}          an animation component (only `sl` today)
// Tags nest. Pipes and redirects receive the text with this markup stripped.

export const strip = (s: string) => s.replace(/\{anim:[^}]*\}\{\/\}/g, '').replace(/\{(?:c|link|fg|bg):[^}]*\}|\{\/\}/g, '')
const c = (color: string, s: string) => `{c:${color}}${s}{/}`
const link = (url: string, text = url) => `{link:${url}}${text}{/}`

export { CmdError, type Ctx } from './types'
import { CmdError, type Ctx } from './types'
import { BUILT, VERSION } from '../version'

type Out = string | void
type Command = {
  desc: string
  usage?: string
  hidden?: boolean
  /** A full manual page for `man`, instead of the description and usage */
  man?: string
  run: (ctx: Ctx) => Out | Promise<Out>
  /** Tab completion for its arguments: what `word` could become, given the arguments before it */
  complete?: (args: string[], word: string) => Completion[]
}

/** Whether `open <word>` means a file or folder rather than the app of that name. */
const pathMeant = (word: string, cwd: string) => meansPath(word, !!lookup(resolvePath(cwd, word)))

/** An app's own command (`photos`): opens it, unless it does not exist here (the CV site). */
function openHere(ctx: Ctx, name: string) {
  if (!appNamed(name)) throw new CmdError(`${name}: there is no ${name} app here`)
  ctx.openApp(APPS[name])
}

/** Whether a word is an app's name and nothing else (what `open` would start): prepare() leaves it alone. */
export const isAppName = (word: string, cwd: string) => !!appNamed(word) && !pathMeant(word, cwd)

const APPS: Record<string, AppId> = {
  terminal: 'terminal',
  files: 'files',
  nautilus: 'files',
  omafile: 'files',
  notes: 'notes',
  note: 'notes',
  sticky: 'notes',
  keys: 'keys',
  shortcuts: 'keys',
  projects: 'projects',
  recents: 'recents',
  activity: 'recents',
  cv: 'cv',
  resume: 'cv',
  about: 'about',
  system: 'about',
  contact: 'contact',
  mail: 'mail',
  email: 'mail',
  contacts: 'contacts',
  addressbook: 'contacts',
  tasks: 'tasks',
  todo: 'tasks',
  calendar: 'calendar',
  games: 'games',
  arcade: 'games',
  zed: 'zed',
  editor: 'zed',
  preview: 'preview',
  photos: 'photos',
  player: 'player',
  video: 'player',
  amp: 'amp',
  omamp: 'amp',
  winamp: 'amp',
  music: 'amp',
  widgetworkshop: 'widgetworkshop',
  weather: 'weather',
  changelog: 'changelog',
  releases: 'changelog',
  git: 'git',
  trash: 'trash',
  notebook: 'notebook',
  agents: 'agents',
  imagestudio: 'imagestudio',
  artifacts: 'artifacts',
  'image-studio': 'imagestudio',
  videostudio: 'videostudio',
  'video-studio': 'videostudio',
  settings: 'settings',
  mcserver: 'mcserver',
  bank: 'bank',
}

// The CV apps are only launched at /cv (src/os/cvMode.ts).
for (const [name, app] of Object.entries(APPS)) if (!appHere(app)) delete APPS[name]
/** The app a name opens, for the account that is here (Bank is only an app once a bank is linked). */
const appNamed = (name: string): AppId | undefined => (APPS[name] && appForAccount(APPS[name]) ? APPS[name] : undefined)
const appNames = () => Object.keys(APPS).filter((n) => appNamed(n))

const APP_NAMES: Record<AppId, string> = {
  terminal: 'terminal',
  files: 'files',
  viewer: 'viewer',
  preview: 'preview',
  player: 'player',
  amp: 'omamp',
  pdf: 'pdf',
  office: 'office',
  archive: 'archive',
  newdoc: 'new-document',
  newsheet: 'new-spreadsheet',
  newslides: 'new-presentation',
  notes: 'sticky-notes',
  keys: 'shortcuts-note',
  projects: 'files',
  recents: 'activity',
  cv: 'cv-viewer',
  contact: 'contact',
  games: 'arcade',
  zed: 'zed',
  trash: 'trash',
  notebook: 'notebook',
  widget: 'widget',
  settings: 'settings',
  mcserver: 'mc-status',
  linkforge: 'link-forge',
  calendar: 'calendar',
  agents: 'agents',
  mail: 'mail',
  photos: 'photos',
  contacts: 'contacts',
  tasks: 'tasks',
  widgetworkshop: 'widgetworkshop',
  weather: 'weather',
  changelog: 'changelog',
  git: 'git',
  about: 'about',
  imagestudio: 'image-studio',
  artifacts: 'artifacts',
  videostudio: 'video-studio',
  bank: 'bank',
}

/** What `man <name>` shows, and `<name> --help` / `<name> -h` for commands without their own. */
function manPage(name: string) {
  if (!commands[name] && manPages[name]) return `${c('bold', `${name.toUpperCase()}(${manPages[name].section})`)}\n\n${manPages[name].text}`
  const cmd = commands[name]
  if (cmd.man) return `${c('bold', `${name.toUpperCase()}(1)`)}\n\n${cmd.man}`
  return `${c('bold', name.toUpperCase())}\n  ${name} - ${cmd.desc}\n\n${c('bold', 'USAGE')}\n  ${cmd.usage ?? name}`
}

/** Commands that print their own help for --help and -h. */
const OWN_HELP = new Set(['curl', 'git', 'pepper', 'find', 'fd', 'unzip', 'tar', 'du'])
/** Commands where -h means something else (human-readable sizes); --help still works. */
const H_IS_A_FLAG = new Set(['df', 'free'])

const asksHelp = (name: string, args: string[]) => !OWN_HELP.has(name) && (args[0] === '--help' || (args[0] === '-h' && !H_IS_A_FLAG.has(name)))

// Scratch space: the only writable part of the filesystem, so `echo hi > /tmp/x` works.
const tmp = () => siteLookup('/tmp') as DirNode

function flags(args: string[]) {
  const set = new Set<string>()
  const rest: string[] = []
  for (const a of args) {
    if (/^-[a-zA-Z]+$/.test(a)) for (const ch of a.slice(1)) set.add(ch)
    else rest.push(a)
  }
  return { has: (f: string) => set.has(f), rest }
}

/** Input text for filters: stdin from a pipe, or the named files. */
function input(ctx: Ctx, files: string[], cmd: string): string {
  singleInput(ctx, files.length)
  if (!files.length && ctx.stdin !== null) textWork(ctx, ctx.stdin.length)
  if (files.length) return files.map((f) => readFile(ctx, f, cmd)).join('\n')
  if (ctx.stdin !== null) return ctx.stdin
  throw new CmdError(`${cmd}: missing file operand`)
}

const lines = (s: string) => (s === '' ? [] : s.replace(/\n$/, '').split('\n'))

/** A name the way ls shows it on a terminal: quoted when it has spaces or shell characters. */
function quoteName(name: string) {
  if (/^[\w.+,:@%=^~/-]+$/.test(name)) return name
  return name.includes("'") ? `"${name.replace(/(["\\$`])/g, '\\$1')}"` : `'${name}'`
}

/** What ls prints for a name (without colour): quoted if need be, folders with a slash. */
const plainName = (node: Node) => quoteName(node.name) + (node.type === 'dir' ? '/' : '')

function colorName(node: Node) {
  const name = quoteName(node.name)
  if (node.type === 'dir') return c('blue', name + '/')
  if (node.type === 'file' && node.dev) return c('yellow', name)
  if (node.type === 'file' && (node.exec || node.name.endsWith('.game'))) return c('green', name)
  if (node.name.endsWith('.url')) return c('cyan', name)
  if (node.name.startsWith('.')) return c('muted', name)
  return name
}

/**
 * ls's columns: as many as fit the terminal, filled top to bottom, never breaking a name. Names
 * line up when some are quoted (the others get a space in front), as GNU ls does.
 */
function lsColumns(nodes: Node[], width: number): string {
  if (!nodes.length) return ''
  const quoted = nodes.some((n) => quoteName(n.name) !== n.name)
  const items = nodes.map((n) => {
    const lead = quoted && quoteName(n.name) === n.name ? ' ' : ''
    return { text: lead + colorName(n), width: lead.length + plainName(n).length }
  })
  for (let cols = Math.min(items.length, Math.max(1, Math.floor(width / 3))); cols >= 1; cols--) {
    const rows = Math.ceil(items.length / cols)
    const widths = Array.from({ length: cols }, (_, col) => Math.max(0, ...items.slice(col * rows, col * rows + rows).map((i) => i.width)))
    if (cols > 1 && widths.reduce((a, w) => a + w + 2, -2) > width) continue
    const lines: string[] = []
    for (let r = 0; r < rows; r++) {
      const cells: string[] = []
      for (let col = 0; col < cols; col++) {
        const item = items[col * rows + r]
        if (!item) continue
        const last = col === cols - 1 || !items[(col + 1) * rows + r]
        cells.push(last ? item.text : item.text + ' '.repeat(widths[col] - item.width + 2))
      }
      lines.push(cells.join(''))
    }
    return lines.join('\n')
  }
  return items.map((i) => i.text).join('\n')
}

function treeLines(node: DirNode, prefix = ''): string[] {
  const kids = [...node.children.values()].filter((n) => !n.name.startsWith('.'))
  return kids.flatMap((k, i) => {
    const last = i === kids.length - 1
    const line = `${prefix}${last ? '└── ' : '├── '}${colorName(k)}`
    return k.type === 'dir' ? [line, ...treeLines(k, prefix + (last ? '    ' : '│   '))] : [line]
  })
}

/** Menno's age on his CV page (the system has been up since he was born), else how long this page has been open. */
function fmtUptime() {
  if (!MENNO_PERSONA) {
    const m = Math.floor(performance.now() / 60_000)
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`
  }
  const { years, days } = age()
  return `${years} years, ${days} day${days === 1 ? '' : 's'}`
}

const LOGO = ['', '  __  __ ', ' |  \\/  |', ' | |\\/| |', ' | |  | |', ' |_|  |_|', '', '  MvL OS']

export function fastfetch(ctx: Pick<Ctx, 'windows'>) {
  const ua = navigator.userAgent
  const browser = /Firefox\/(\d+)/.exec(ua)?.[0].replace('/', ' ') ?? /Edg\/(\d+)/.exec(ua)?.[0].replace('Edg/', 'Edge ') ?? /Chrome\/(\d+)/.exec(ua)?.[0].replace('/', ' ') ?? /Version\/(\d+).*Safari/.exec(ua)?.[1].replace(/^/, 'Safari ') ?? 'a browser'
  const info = [
    `${c('accent', HANDLE)}@${c('accent', 'mvlos')}`,
    c('muted', '─'.repeat(16)),
    `${c('accent', 'OS')}        MvL OS ${VERSION} (${browser})`,
    `${c('accent', 'Host')}      ${location.host || 'localhost'}`,
    `${c('accent', 'Uptime')}    ${fmtUptime()}`,
    `${c('accent', 'Shell')}     msh 2.0`,
    `${c('accent', 'Display')}   ${window.innerWidth}x${window.innerHeight}`,
    `${c('accent', 'WM')}        react-wm (${ctx.windows.length} windows)`,
    // Menno's own lines on his CV page; whoever is signed in otherwise.
    ...(MENNO_PERSONA
      ? [`${c('accent', 'Role')}      ${profile.role} @ ${profile.company}`, `${c('accent', 'Langs')}     ${profile.favourites.languages.join(', ')}`, `${c('accent', 'Distro')}    ${profile.favourites.platform}`]
      : [`${c('accent', 'User')}      ${SIGNED_IN_HANDLE ? `${getAccount().user?.name ?? HANDLE} (GitHub)` : 'guest'}`]),
    '',
    ['red', 'yellow', 'green', 'cyan', 'blue', 'magenta'].map((k) => c(k, '███')).join(''),
  ]
  // Phones are ~40 columns wide: drop the logo column and the longest lines so nothing wraps.
  if (window.innerWidth < 720) return info.filter((_, i) => ![3, 4, 6].includes(i)).join('\n')
  return info.map((l, i) => c('accent', (LOGO[i] ?? ' '.repeat(16)).padEnd(17)) + l).join('\n')
}

const FORTUNES = [
  'It works on my machine. Ship the machine.',
  'There is no cloud, just someone else\'s computer.',
  'YAML is a configuration language in the same way a minefield is a park.',
  'The best time to write tests was before the outage. The second best time is now.',
  'A deterministic deploy is a boring deploy, and boring is the goal.',
  'rm -rf is a lifestyle choice, not a cleanup strategy.',
  'Every sufficiently old cron job becomes load-bearing.',
  'DNS. It was DNS.',
]

function cowsay(text: string) {
  const t = text || 'moo'
  const width = 40
  const wrapped = t.match(new RegExp(`.{1,${width}}(?:\\s|$)|.{1,${width}}`, 'g'))?.map((s) => s.trim()) ?? [t]
  const w = Math.max(...wrapped.map((l) => l.length))
  const body = wrapped.length === 1 ? [`< ${wrapped[0]} >`] : wrapped.map((l, i) => `${i === 0 ? '/' : i === wrapped.length - 1 ? '\\' : '|'} ${l.padEnd(w)} ${i === 0 ? '\\' : i === wrapped.length - 1 ? '/' : '|'}`)
  return [` ${'_'.repeat(w + 2)}`, ...body, ` ${'-'.repeat(w + 2)}`, '        \\   ^__^', '         \\  (oo)\\_______', '            (__)\\       )\\/\\', '                ||----w |', '                ||     ||'].join('\n')
}

const KIND_ICON: Record<string, string> = { push: '↑', pr: '⇄', merge: '⑂', issue: '◎', release: '★', create: '+', star: '☆', comment: '…', fork: '⑂' }

/** Light Markdown → terminal markup for release notes (headings, bullets, links, code, bold). */
function inlineMd(text: string): string {
  const re = /\[([^\]]+)\]\((https?:[^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*/g
  let out = ''
  let last = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    out += plain(text.slice(last, m.index))
    if (m[1] != null) out += link(m[2], plain(m[1]))
    else if (m[3] != null) out += c('yellow', plain(m[3]))
    else if (m[4] != null) out += c('bold', plain(m[4]))
    else out += c('italic', plain(m[5]))
    last = m.index + m[0].length
  }
  return out + plain(text.slice(last))
}

function bodyMd(body: string): string {
  let inCode = false
  return body
    .split('\n')
    .map((line) => {
      if (/^```/.test(line)) {
        inCode = !inCode
        return c('muted', plain(line))
      }
      if (inCode) return c('yellow', plain(line))
      const h = /^(#{1,3})\s+(.*)$/.exec(line)
      if (h) return c(h[1].length === 1 ? 'accent' : 'cyan', plain(h[2]))
      const li = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(line)
      if (li) return `${li[1]}${c('green', '•')} ${inlineMd(li[3])}`
      if (/^---+$/.test(line.trim())) return c('muted', '─'.repeat(40))
      if (!line.trim()) return ''
      return inlineMd(line)
    })
    .join('\n')
}

function formatRelease(r: Release): string {
  const ver = r.name.replace(/^MvL OS\s+/i, '') || r.tag.replace(/^v/, '')
  const when = new Date(r.publishedAt)
  const date = Number.isNaN(when.getTime()) ? r.publishedAt : when.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
  const pre = r.prerelease ? ` ${c('yellow', '(pre-release)')}` : ''
  const head = `${c('accent', '★')} ${c('bold', ver)}${pre}  ${c('muted', date)}  ${c('muted', r.tag)}`
  const url = link(r.url, r.url.replace(/^https:\/\//, ''))
  const notes = r.body ? bodyMd(r.body).trimEnd() : c('muted', '(no release notes)')
  return `${head}\n${c('muted', url)}\n\n${notes}`
}

/** Quotes one argument for a command line run through the shell again (sudo, find -exec). */
export { shellQuote }

/** mv and cp: one source onto a name, or several into a folder. */
async function moveOrCopy(ctx: Ctx, op: 'move' | 'copy') {
  const cmd = op === 'move' ? 'mv' : 'cp'
  const f = flags(ctx.args)
  if (!f.rest.length) throw new CmdError(`${cmd}: missing file operand\nTry '${cmd} --help' for more information.`)
  if (f.rest.length === 1) throw new CmdError(`${cmd}: missing destination file operand after '${f.rest[0]}'\nTry '${cmd} --help' for more information.`)
  const dest = f.rest[f.rest.length - 1]
  const sources = f.rest.slice(0, -1)
  if (sources.length > 1 && lookup(resolvePath(ctx.cwd, dest))?.type !== 'dir') throw new CmdError(`${cmd}: target '${dest}': Not a directory`)
  for (const s of sources) await transfer(op, ctx.cwd, s, dest, f.has('r') || f.has('R') || f.has('a'), actorOf(ctx))
}

/** A shell builtin as a command, for callers that run commands without the shell. */
function viaShell(name: string): Command['run'] {
  return async (ctx) => {
    const printed: string[] = []
    const results = await runLine([name, ...ctx.args].map(shellQuote).join(' '), { ...ctx, print: (t) => void printed.push(t) })
    if (results.some((r) => !r.ok)) throw new CmdError(printed.join('\n'), true)
    return printed.join('\n')
  }
}

export const commands: Record<string, Command> = {
  help: {
    desc: 'list commands',
    usage: 'help [--json [command]]',
    run: (ctx) => {
      // The machine view (what this session can do, as JSON) comes from the same registry as the list below.
      if (ctx.args[0] === '--json' || ctx.args[0] === '-j') {
        if (ctx.args.length > 2) throw new CmdError('usage: help [--json [command]]')
        const only = ctx.args[1]
        if (only && !commands[only] && !SHELL_BUILTINS.includes(only)) throw new CmdError(`help: no command called ${only}`)
        // On a screen it is indented to read; piped (or in an agent's call, whose output is capped) it is one compact line.
        const json = JSON.stringify(capabilities(commands, ctx, only), null, ctx.tty ? 2 : undefined)
        if (ctx.raw) return void ctx.raw(`${json}\n`)
        return json
      }
      if (ctx.args.length) throw new CmdError(`help: ${ctx.args[0]}: no such option. Try: help --json, man <command>`)
      const listed = new Set(HELP_GROUPS.flatMap(([, names]) => names))
      const more = Object.keys(commands).filter((n) => !commands[n].hidden && !listed.has(n))
      const groups: [string, string[]][] = more.length ? [...HELP_GROUPS, ['More', more]] : HELP_GROUPS
      return [
        ...groups.map(([g, cmds]) => `${c('accent', g.padEnd(9))} ${cmds.map((n) => c('green', n)).join('  ')}`),
        '',
        `Pipes work: ${c('cyan', 'cat cv.md | grep -i go')}   Writes go to /tmp: ${c('cyan', 'echo hi > /tmp/x')}`,
        `Scripts too: ${c('cyan', 'for f in *; do echo $f; done')}   The shell's syntax: ${c('cyan', 'man msh')}`,
        `Shortcuts: ${c('cyan', "alias ll='ls -l'")}. Put alias lines in ${c('cyan', '~/.mvshrc')} (${c('cyan', 'nano ~/.mvshrc')}) and every terminal runs them at start.`,
        `For programs: ${c('cyan', 'help --json')} says what this session can do (commands and their options, mounts, limits) as JSON.`,
        `${c('muted', 'Tab completes, ↑/↓ walks history, Ctrl+L clears, `man <cmd>` explains one.')}`,
      ].join('\n')
    },
  },
  man: {
    desc: 'explain a command',
    usage: 'man <command>',
    run: ({ args }) => {
      if (!args[0]) throw new CmdError('What manual page do you want?')
      const page = /^\d$/.test(args[0]) ? args[1] : args[0]
      if (!page || (!commands[page] && !manPages[page])) throw new CmdError(`No manual entry for ${page ?? args[0]}`)
      return manPage(page)
    },
  },
  ls: {
    desc: 'list directory contents',
    usage: 'ls [-a] [-l] [path...]',
    run: (ctx) => {
      const f = flags(ctx.args)
      // One entry per line in a pipe (ls | wc -l), columns on the screen, or the long listing.
      const render = (rows: { node: Node; abs: string }[]) => {
        if (!f.has('l')) return ctx.tty ? lsColumns(rows.map((r) => r.node), ctx.size.cols) : rows.map((r) => r.node.name).join('\n')
        // Devices show `major, minor` where a file shows its size.
        const sizes = rows.map(({ node: k }) => (k.type === 'file' && k.dev ? `${k.dev.major}, ${k.dev.minor}` : String(k.type === 'file' ? (k.size ?? (ctx.policy ? '?' : k.content().length)) : 4096)))
        const sizeWidth = rows.some(({ node: k }) => k.type === 'file' && k.dev) ? Math.max(6, ...sizes.map((x) => x.length)) : 6
        return rows
          .map(({ node: k, abs: kAbs }, i) => {
            const perm = permString(kAbs, k)
            const owner = ownerOf(kAbs, k)
            return `${perm}  ${owner.padEnd(Math.max(HANDLE.length, 4))}  ${sizes[i].padStart(sizeWidth)}  ${colorName(k)}`
          })
          .join('\n')
      }
      const inside = (node: DirNode, abs: string) => {
        const children = node.children
        reserve(ctx, children.size * 128)
        let held = 0
        for (const n of children.values()) { const cost = (n.name.length + abs.length + 1) * 16; reserve(ctx, cost, held); held += cost }
        return render(
          [...children.values()]
            .filter((n) => f.has('a') || !n.name.startsWith('.'))
            .sort((a, b) => a.name.localeCompare(b.name, 'en'))
            .map((n) => ({ node: n, abs: `${abs === '/' ? '' : abs}/${n.name}` })),
        )
      }
      const missing: string[] = []
      const targets = (f.rest.length ? f.rest : ['.']).flatMap((t) => {
        const abs = resolvePath(ctx.cwd, t)
        const node = lookup(abs)
        if (node) return [{ t, abs, node }]
        missing.push(`ls: cannot access '${t}': No such file or directory`)
        return []
      })
      // Like GNU ls: files named on the line first, then each folder under its own `name:` heading.
      const files = targets.filter((x) => x.node.type === 'file')
      const dirs = targets.filter((x): x is typeof x & { node: DirNode } => x.node.type === 'dir')
      if (files.length === 1 && !dirs.length && !missing.length && !f.has('l')) return ctx.tty ? colorName(files[0].node) : files[0].node.name
      const blocks: string[] = []
      if (files.length) blocks.push(render(files.map((x) => ({ node: x.node, abs: x.abs }))))
      for (const d of dirs) {
        const body = inside(d.node, d.abs)
        blocks.push(targets.length + missing.length > 1 ? (body ? `${d.t}:\n${body}` : `${d.t}:`) : body)
      }
      const listing = blocks.join('\n\n')
      // What could be listed still is; the others are said, and the command fails, like GNU ls.
      if (missing.length) throw new CmdError([...missing.map((m) => c('red', m)), ...(listing ? [listing] : [])].join('\n'), true)
      return listing
    },
  },
  ll: { desc: 'alias for ls -la', hidden: true, run: (ctx) => commands.ls.run({ ...ctx, args: ['-la', ...ctx.args] }) },
  cd: {
    desc: 'change directory',
    usage: 'cd [path]',
    run: (ctx) => {
      const target = ctx.args[0] === '-' ? ctx.env.OLDPWD || HOME : ctx.args[0] ?? '~'
      const abs = resolvePath(ctx.cwd, target)
      const node = lookup(abs)
      if (!node) throw new CmdError(`cd: ${target}: No such file or directory`)
      if (node.type !== 'dir') throw new CmdError(`cd: ${target}: Not a directory`)
      ctx.env.OLDPWD = ctx.cwd
      ctx.setCwd(abs)
    },
  },
  pwd: { desc: 'print working directory', run: (ctx) => ctx.cwd },
  cat: {
    desc: 'print files',
    usage: 'cat [file | -]...',
    run: (ctx) => {
      // The files one after the other, byte for byte: no newline between them or after the last.
      singleInput(ctx, ctx.args.length)
      if (ctx.stdin !== null && ctx.args.includes('-')) textWork(ctx, ctx.stdin.length)
      const parts = ctx.args.length ? ctx.args.map((f) => (f === '-' && ctx.stdin !== null ? ctx.stdin : readFile(ctx, f, 'cat'))) : [input(ctx, [], 'cat')]
      const text = parts.join('')
      if (ctx.raw) return void ctx.raw(text)
      return text
    },
  },
  less: { desc: 'alias for cat (no pager here)', hidden: true, run: (ctx) => commands.cat.run(ctx) },
  more: { desc: 'alias for cat', hidden: true, run: (ctx) => commands.cat.run(ctx) },
  bat: { desc: 'alias for cat', hidden: true, run: (ctx) => commands.cat.run(ctx) },
  wc: {
    desc: 'count lines, words, bytes',
    usage: 'wc [-l|-w|-c] [file]',
    run: (ctx) => {
      const f = flags(ctx.args)
      const text = input(ctx, f.rest, 'wc')
      const counts = { l: lines(text).length, w: text.split(/\s+/).filter(Boolean).length, c: byteLength(text) }
      const picked = (['l', 'w', 'c'] as const).filter((k) => f.has(k))
      return (picked.length ? picked : (['l', 'w', 'c'] as const)).map((k) => String(counts[k]).padStart(6)).join(' ')
    },
  },
  grep: {
    desc: 'search text',
    usage: 'grep [-i] [-n] [-v] [-c] [-r] [-q] [-w] [-F] <pattern> [file|dir]',
    run: (ctx) => {
      const f = parseGrepArgs(ctx.args)
      const { pattern, files } = f
      const refused = ctx.policy && agentGrepRefusal(f)
      if (refused) throw new CmdError(refused, false, 126)
      if (pattern === undefined) throw new CmdError('usage: grep [-i] [-n] [-v] [-r] <pattern> [file]')
      let re: RegExp
      try {
        const source = f.has('F') ? pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : pattern
        re = new RegExp(f.has('w') ? `\\b(?:${source})\\b` : source, f.has('i') ? 'i' : '')
      } catch {
        throw new CmdError(`grep: invalid pattern '${pattern}'`)
      }
      // Like the real grep: status 1 when nothing matched (if grep -q … works in scripts).
      const none = () => new CmdError('', true)
      const hi = (l: string) => (f.has('v') ? l : l.replace(new RegExp(re.source, re.flags + 'g'), (m) => c('red', m)))
      const match = (l: string) => re.test(l) !== f.has('v')

      if (f.has('r') || files.some((p) => lookup(resolvePath(ctx.cwd, p))?.type === 'dir')) {
        if (ctx.policy) throw new CmdError('grep: recursive agent searches are unavailable; search individual files')
        const roots = files.length ? files : ['.']
        const out: string[] = []
        for (const r of roots) {
          for (const path of walk(resolvePath(ctx.cwd, r))) {
            const node = lookup(path)
            if (node?.type !== 'file' || node.dev) continue
            lines(node.content()).forEach((l, i) => {
              if (match(l)) out.push(`${c('magenta', prettyPath(path))}:${f.has('n') ? c('green', String(i + 1)) + ':' : ''}${hi(l)}`)
            })
          }
        }
        if (!out.length) throw none()
        return f.has('q') ? '' : out.join('\n')
      }
      const hits = lines(input(ctx, files, 'grep'))
        .map((l, i) => ({ l, i }))
        .filter(({ l }) => match(l))
      if (f.has('c')) return String(hits.length)
      if (!hits.length) throw none()
      if (f.has('q')) return ''
      return hits
        .map(({ l, i }) => (f.has('n') ? `${c('green', String(i + 1))}:` : '') + hi(l))
        .join('\n')
    },
  },
  sort: {
    desc: 'sort lines',
    usage: 'sort [-r] [-n] [file]',
    run: (ctx) => {
      const f = flags(ctx.args)
      const out = lines(input(ctx, f.rest, 'sort')).sort((a, b) => (f.has('n') ? parseFloat(a) - parseFloat(b) : a.localeCompare(b)))
      return (f.has('r') ? out.reverse() : out).join('\n')
    },
  },
  uniq: {
    desc: 'drop repeated adjacent lines',
    usage: 'uniq [-c] [file]',
    run: (ctx) => {
      const f = flags(ctx.args)
      const out: { l: string; n: number }[] = []
      for (const l of lines(input(ctx, f.rest, 'uniq'))) {
        if (out.length && out[out.length - 1].l === l) out[out.length - 1].n++
        else out.push({ l, n: 1 })
      }
      return out.map(({ l, n }) => (f.has('c') ? `${String(n).padStart(4)} ${l}` : l)).join('\n')
    },
  },
  tree: {
    desc: 'show directory tree',
    usage: 'tree [path]',
    run: (ctx) => {
      const abs = resolvePath(ctx.cwd, ctx.args[0] ?? '.')
      const node = lookup(abs)
      if (!node || node.type !== 'dir') throw new CmdError(`tree: ${ctx.args[0] ?? '.'}: not a directory`)
      return [c('blue', prettyPath(abs)), ...treeLines(node)].join('\n')
    },
  },
  echo: { desc: 'print arguments', usage: 'echo [text]', run: ({ args }) => args.join(' ') },
  touch: {
    desc: 'create empty files (in /tmp or Seafile)',
    usage: 'touch <file>...',
    run: async (ctx) => {
      const files = ctx.args.filter((a) => !a.startsWith('-'))
      if (!files.length) throw new CmdError("touch: missing file operand\nTry 'touch --help' for more information.")
      for (const a of files) await touchFile(ctx.cwd, a, actorOf(ctx))
    },
  },
  mkdir: {
    desc: 'make folders (in Seafile)',
    usage: 'mkdir [-p] <dir>...',
    run: async (ctx) => {
      const f = flags(ctx.args)
      if (!f.rest.length) throw new CmdError("mkdir: missing operand\nTry 'mkdir --help' for more information.")
      for (const a of f.rest) await makeDir(ctx.cwd, a, f.has('p'), actorOf(ctx))
    },
  },
  rm: {
    desc: 'remove files (in /tmp, or Seafile: into its trash; asks first where there is none)',
    usage: 'rm [-r] [-f] <path>...',
    run: async (ctx) => {
      const f = flags(ctx.args)
      // The site itself stays put, whatever the flags.
      const precious = f.rest.some((a) => ['/', HOME, '/home', '/srv/site'].includes(resolvePath(ctx.cwd, a)))
      if (f.has('r') && f.has('f') && (precious || !f.rest.length)) return `${c('yellow', 'Nice try.')} The only thing getting deleted today is your expectations.`
      if (!f.rest.length) throw new CmdError("rm: missing operand\nTry 'rm --help' for more information.")
      const ask = (question: string) => {
        ctx.print(question)
        return new Promise<boolean>((resolve) => {
          const done = (yes: boolean) => {
            ctx.onKey(null)
            resolve(yes)
          }
          ctx.signal.addEventListener('abort', () => done(false), { once: true })
          ctx.onKey((k) => {
            if (k.length === 1 || k === 'Enter' || k === 'Escape') done(k === 'y' || k === 'Y')
            return true
          })
        })
      }
      for (const a of f.rest) await removePath(ctx.cwd, a, { recursive: f.has('r') || f.has('R'), force: f.has('f'), dir: f.has('d'), ask, root: actorOf(ctx) })
    },
  },
  rmdir: {
    desc: 'remove empty folders',
    usage: 'rmdir <dir>...',
    run: async (ctx) => {
      if (!ctx.args.length) throw new CmdError("rmdir: missing operand\nTry 'rmdir --help' for more information.")
      for (const a of ctx.args) {
        const node = lookup(resolvePath(ctx.cwd, a))
        if (node && node.type !== 'dir') throw new CmdError(`rmdir: failed to remove '${a}': Not a directory`)
        if (node?.type === 'dir' && node.children.size) throw new CmdError(`rmdir: failed to remove '${a}': Directory not empty`)
        await removePath(ctx.cwd, a, { recursive: false, force: false, dir: true, root: actorOf(ctx) })
      }
    },
  },
  mv: {
    desc: 'move or rename (in /tmp and Seafile)',
    usage: 'mv <source>... <destination>',
    run: async (ctx) => moveOrCopy(ctx, 'move'),
  },
  cp: {
    desc: 'copy (into /tmp and Seafile)',
    usage: 'cp [-r] <source>... <destination>',
    run: async (ctx) => moveOrCopy(ctx, 'copy'),
  },
  tee: {
    desc: 'copy input to files and the screen',
    usage: 'tee [-a] <file>...',
    run: async (ctx) => {
      const f = flags(ctx.args)
      const text = ctx.stdin ?? ''
      for (const file of f.rest) await writeFile(ctx.cwd, file, text, f.has('a'), actorOf(ctx), 'tee')
      return text
    },
  },
  whoami: {
    desc: 'who is this',
    run: () =>
      !MENNO_PERSONA
        ? HANDLE
        : [
        c('accent', profile.name),
        `${profile.role} @ ${profile.company}`,
        '',
        profile.summary,
        '',
        `Run ${c('green', 'cv')} for the full picture or ${c('green', 'projects')} for the fun part.`,
          ].join('\n'),
  },
  id: { desc: 'user identity', hidden: true, run: () => `uid=1000(${HANDLE}) gid=1000(${HANDLE}) groups=1000(${HANDLE}),998(wheel),27(devops),42(omarchy)` },
  hostname: { desc: 'print hostname', hidden: true, run: () => 'mvlos' },
  uname: {
    desc: 'system info',
    usage: 'uname [-a]',
    run: ({ args }) => (args.includes('-a') ? `MvL OS mvlos ${VERSION}-menno #1 SMP PREEMPT_DYNAMIC ${new Date(BUILT).toUTCString()} wasm32 GNU/React` : 'MvL OS'),
  },
  date: { desc: 'current date and time', run: () => new Date().toString() },
  uptime: {
    desc: 'how long I have been running',
    run: () => `${new Date().toTimeString().slice(0, 8)} up ${fmtUptime()},  1 user,  load average: coffee, coffee, coffee`,
  },
  history: { desc: 'command history', run: ({ history }) => history.map((h, i) => `${String(i + 1).padStart(4)}  ${h}`).join('\n') },
  visited: {
    desc: 'websites opened from MvL OS, newest first',
    usage: 'visited [text] [-n N]   |   visited open <#>   |   visited forget <#>   |   visited clear',
    run: ({ args }) => {
      // Numbers count from the newest in the whole list, so they stay the same when filtering.
      const all = visits()
      const pick = (arg: string | undefined, cmd: string): Visit => {
        const v = all[Number(arg) - 1]
        if (!arg || !/^\d+$/.test(arg) || !v) throw new CmdError(`visited ${cmd}: no entry ${arg ?? ''}; run \`visited\` for the numbers`)
        return v
      }
      const shown = (v: Visit) => (v.url.startsWith('go:') ? `go/${v.url.slice(3)}` : v.url.replace(/^https?:\/\//, ''))
      if (args[0] === 'open') {
        const v = pick(args[1], 'open')
        if (v.url.startsWith('go:')) {
          const template = golinksTemplate()
          if (!template) throw new CmdError('visited open: no golinks account set. Run `go` to see how.')
          followGoLink(template, v.url.slice(3))
        } else openLink(v.url, { title: v.title })
        return `Opening ${shown(v)}`
      }
      if (args[0] === 'forget') {
        const v = pick(args[1], 'forget')
        forgetVisit(v.url)
        return `${c('green', '✓')} forgot ${shown(v)}`
      }
      if (args[0] === 'clear') {
        clearVisits()
        return `${c('green', '✓')} forgot ${all.length} website${all.length === 1 ? '' : 's'}`
      }
      const n = args.indexOf('-n')
      const limit = n >= 0 ? Number(args[n + 1]) : 20
      if (n >= 0 && !(limit > 0)) throw new CmdError('visited: -n needs a number')
      const text = args.filter((_, i) => n < 0 || (i !== n && i !== n + 1)).join(' ').toLowerCase()
      const rows = all
        .map((v, i) => ({ v, i }))
        .filter(({ v }) => !text || `${v.title ?? ''} ${v.url}`.toLowerCase().includes(text))
        .slice(0, limit)
      const off = spotlightPrefs().history ? '' : `\n${c('muted', 'Not remembering new ones: Settings → Spotlight → History.')}`
      if (!rows.length) return (all.length ? `Nothing visited matches “${text}”.` : 'Nothing visited yet. Websites opened from Spotlight, launchers, open and go show up here.') + off
      return (
        rows
          .map(({ v, i }) => {
            const where = v.url.startsWith('go:') ? c('cyan', shown(v)) : link(v.url, shown(v))
            const title = v.title && v.title !== shown(v) ? `${v.title}  ` : ''
            return `${c('muted', String(i + 1).padStart(3))}  ${c('muted', timeAgo(new Date(v.at).toISOString()).padStart(8))}  ${title}${where}`
          })
          .join('\n') +
        `\n${c('muted', 'visited open <#> opens one, visited forget <#> forgets it.')}` +
        off
      )
    },
  },
  env: { desc: 'environment variables', run: (ctx) => {
    let held = 0
    for (const k in ctx.env) { const n = k.length + ctx.env[k].length + 2; reserve(ctx, n * 4, held); held += n * 4 }
    return Object.entries(ctx.env).map(([k, v]) => `${k}=${v}`).join('\n')
  } },
  export: {
    desc: 'set an environment variable',
    usage: 'export NAME=value',
    run: (ctx) => {
      for (const a of ctx.args) {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(a)
        if (!m) throw new CmdError(`export: '${a}': not a valid identifier`)
        ctx.env[m[1]] = m[2]
      }
    },
  },
  which: {
    desc: 'locate a command',
    usage: 'which <command>',
    run: ({ args, env }) => {
      const aliases = aliasesOf(env)
      return args.map((a) => (aliases.has(a) ? `${a}: aliased to ${aliases.get(a)}` : commands[a] ? `/bin/${a}` : `${a} not found`)).join('\n')
    },
  },
  clear: { desc: 'clear the screen', run: (ctx) => ctx.clear() },
  exit: { desc: 'close this terminal', run: (ctx) => void ctx.exit() },
  logout: { desc: 'alias for exit', hidden: true, run: (ctx) => void ctx.exit() },
  tty: { desc: 'print the terminal name', run: (ctx) => (ctx.console ? '/dev/tty1' : '/dev/pts/0') },
  // Only the reading half of stty: the size follows the window and the text size, never the other way.
  stty: {
    desc: 'print the terminal size',
    usage: 'stty [size | -a]',
    run: (ctx) => {
      const { rows, cols } = ctx.size
      const [a] = ctx.args
      if (a === 'size') return `${rows} ${cols}`
      if (!a || a === '-a' || a === '--all') return `speed 38400 baud; rows ${rows}; columns ${cols}; line = 0;`
      throw new CmdError(`stty: ${a}: only reading the size works here (stty size)`)
    },
  },
  settings: {
    desc: "this terminal's settings: text size, zoom, extra keys",
    usage: 'settings [system]   (system opens the Settings app)',
    run: (ctx) => {
      const [a] = ctx.args
      if (a === 'system' || a === 'os') {
        if (!APPS.settings) throw new CmdError('settings: there is no Settings app here')
        ctx.openApp(APPS.settings)
        return
      }
      if (a && a !== 'terminal') throw new CmdError(`settings: ${a}: unknown\nusage: ${commands.settings.usage}`)
      if (!ctx.openSettings) throw new CmdError('settings: the text console has no settings; startx first')
      ctx.openSettings()
    },
  },
  startx: {
    desc: 'start the graphical session',
    hidden: true,
    run: (ctx) => {
      if (!ctx.startx) throw new CmdError('startx: a graphical session is already running on :0')
      ctx.startx()
    },
  },
  open: {
    desc: 'open an app, file or URL',
    usage: 'open [-n] <app|file|url>   (-n opens a new window)',
    run: async (ctx) => {
      if (ctx.args[0] === '-n') {
        const app = appNamed(ctx.args[1] ?? '')
        if (!app) throw new CmdError(`open: -n needs an app name: ${appNames().join(', ')}`)
        ctx.openNewApp(app)
        return
      }
      const target = ctx.args[0]
      if (!target) return `usage: open <app|file|url>\napps: ${appNames().filter((k, i, a) => a.findIndex((x) => APPS[x] === APPS[k]) === i).join(', ')}`
      if (/^https?:\/\//i.test(target)) {
        openLink(target)
        return `Opening ${link(target)}`
      }
      // An app's name wins, unless a path is clearly meant: one with a slash or a dot, or a file or
      // folder of that name right here.
      if (appNamed(target) && !pathMeant(target, ctx.cwd)) {
        ctx.openApp(APPS[target])
        return
      }
      const slug = target.replace(/\/$/, '').split('/').pop() ?? ''
      const abs = resolvePath(ctx.cwd, target)
      const node = lookup(abs)
      // /dev/seafile/<library> is the library as a device: Files shows what is in it. The other devices say why not.
      if (node?.type === 'file' && node.dev) {
        const { dev } = node
        if (dev.repo) {
          if (getAccount().seafile && !getLibraries()) await loadLibraries().catch(() => {})
          ctx.openNewApp('files', { path: sfPath(dev.repo) })
          return `Opening ${getLibraries()?.find((l) => l.id === dev.repo)?.name ?? slug} in Files`
        }
        if (dev.kind === 'block') throw new CmdError(`open: ${target}: a disk is not a document (lsblk lists the disks, Files shows what is mounted)`)
        throw new CmdError(`open: ${target}: ${node.name === 'null' ? 'nothing to open, it swallows everything' : `a stream of bytes, not a document (try: head -c 16 ${target} | xxd)`}`)
      }
      // A launcher (.desktop, src/data/launchers.ts) opens what it points at, wherever the file is.
      if (node?.type === 'file' && /\.desktop$/i.test(abs)) {
        const { launch, readLauncherFile } = await import('../data/launchers')
        const l = await readLauncherFile(abs)
        if (l) {
          launch(l, { open: (app, props) => ctx.openApp(app, props as Record<string, string>) })
          return l.app ? undefined : `Opening ${link(l.url)}`
        }
      }
      // Calendar and address-book files import into Calendar and Contacts, from Seafile or the browser's own files.
      if (node?.type === 'file' && pimAppFor(node.name)) {
        openImport(pimAppFor(node.name)!, [importFileOf(abs)])
        return
      }
      // A file in Seafile opens the way Files would open it (PDF, Preview, Zed…).
      if (node?.type === 'file' && node.sf) {
        await openSeafile({ open: (app, props) => ctx.openApp(app, props as Record<string, string>), openNew: (app, props) => ctx.openNewApp(app, props as Record<string, string>) }, node.sf)
        return
      }
      if (node?.type === 'file' && node.open) {
        if (node.open.url) {
          openLink(node.open.url)
          return `Opening ${link(node.open.url)}`
        }
        if (node.open.app) ctx.openApp(node.open.app as AppId, node.open.props)
        return
      }
      if (node?.type === 'dir') {
        ctx.openNewApp('files', { path: abs })
        return
      }
      if (cvMode() && [...projects, ...contributions].some((p) => p.slug === slug)) {
        ctx.openApp('projects', { slug })
        return
      }
      if (node?.type === 'file') {
        if (fileKind(node) === 'markdown') ctx.openApp('zed', { path: abs, view: 'preview', t: String(Date.now()) })
        else ctx.openNewApp(MEDIA_APP[fileKind(node)] ?? 'viewer', { path: abs })
        return
      }
      // Last, so files like README.md still open as files.
      const url = asWebAddress(target)
      if (url) {
        openLink(url)
        return `Opening ${link(url)}`
      }
      throw new CmdError(`open: ${target}: no app, file or URL by that name`)
    },
  },
  'xdg-open': { desc: 'alias for open', hidden: true, run: (ctx) => commands.open.run(ctx) },
  go: {
    desc: 'follow a go link through your golinks account',
    usage: 'go <alias>   |   go set <search url | token>   |   go unset   (go -- set follows an alias named set; Tab after go lists your aliases)',
    run: ({ args }) => {
      const template = golinksTemplate()
      const where = signedIn() ? 'synced to your account' : 'saved in this browser'
      if (args[0] === 'set') {
        const next = parseGolinks(args.slice(1))
        if (!next)
          throw new CmdError('go set: expected your golinks search URL, e.g. https://mvl.sh/r/%s?token=… (or a site and a token, or just a token for mvl.sh)')
        setGolinks(next)
        return `${c('green', '✓')} golinks account ${where}: ${maskGolinks(next)}\nTry ${c('cyan', 'go <alias>')}.`
      }
      if (args[0] === 'unset') {
        if (!template) return 'No golinks account set.'
        setGolinks(null)
        return `${c('green', '✓')} golinks account removed.`
      }
      const alias = (args[0] === '--' ? args.slice(1) : args).join(' ').trim()
      if (!alias) {
        if (!template)
          return [
            `No golinks account set. Make a token on ${link('https://mvl.sh/tokens')} (or your own ${link('https://git.mvl.sh/vleeuwenmenno/golinks', 'golinks')}),`,
            `then paste its search URL: ${c('cyan', 'go set https://mvl.sh/r/%s?token=…')}`,
          ].join('\n')
        return [`Account: ${maskGolinks(template)} ${c('muted', `(${where})`)}`, `Aliases: ${link(`${golinksSite(template)}/aliases`)}`, `usage: ${commands.go.usage}`].join('\n')
      }
      if (!template) throw new CmdError('go: no golinks account set. Run `go` to see how.')
      const url = golinksUrl(template, alias)
      followGoLink(template, alias)
      return `Opening ${link(url, `${golinksSite(template)}/r/${encodeURIComponent(alias)}`)}`
    },
  },
  cv: {
    desc: 'open my CV',
    run: (ctx) => {
      ctx.openApp('cv')
      return `Opened ${c('accent', 'cv-viewer')}. Prefer text? ${c('green', 'cat ~/cv.md')}`
    },
  },
  projects: {
    desc: 'list my projects',
    usage: 'projects [name]',
    run: (ctx) => {
      if (ctx.args[0]) return commands.open.run({ ...ctx, args: [ctx.args[0]] })
      return [
        ...projects.map((p) => `${c('accent', p.name.padEnd(12))} ${p.tagline}\n${' '.repeat(13)}${c('muted', p.stack.join(' · '))}  ${link(p.url ?? p.repo ?? '', (p.url ?? p.repo ?? '').replace(/^https:\/\//, ''))}`),
        '',
        c('muted', `open <name> for details, e.g. ${c('green', 'open boltwarden')}`),
      ].join('\n')
    },
  },
  contribs: {
    desc: 'open source I contribute to',
    run: () =>
      [
        ...contributions.map((x) => `${c('accent', `${x.owner}/${x.slug}`)}\n  ${x.description}\n${x.work.map((w) => `  ${c('green', '+')} ${w}`).join('\n')}\n  ${link(x.repo)}`),
      ].join('\n\n'),
  },
  contributions: { desc: 'alias for contribs', hidden: true, run: (ctx) => commands.contribs.run(ctx) },
  recent: {
    desc: 'latest activity from GitHub and git.mvl.sh',
    usage: 'recent [count] [repo-filter]',
    run: async (ctx) => {
      const n = parseInt(ctx.args.find((a) => /^\d+$/.test(a)) ?? '12', 10)
      const filter = ctx.args.find((a) => !/^\d+$/.test(a))?.toLowerCase()
      const s = await loadRecents()
      const items = s.items.filter((i) => !filter || i.repo.toLowerCase().includes(filter)).slice(0, n)
      if (!items.length) return s.status === 'error' ? c('red', `recent: could not reach GitHub (${s.error})`) : 'Nothing recent. Suspicious.'
      return items
        .map((i) => `${c('muted', timeAgo(i.date).padStart(8))}  ${c('yellow', KIND_ICON[i.kind] ?? '·')} ${c('cyan', i.repo.split('/')[1])}  ${link(i.url, i.title)}${i.detail ? c('muted', ` · ${i.detail}`) : ''}`)
        .join('\n')
    },
  },
  stars: {
    desc: 'live GitHub stars',
    run: async () => {
      const repos = [...projects.filter((p) => p.github).map((p) => p.github!), ...contributions.map((x) => x.github)]
      const counts = await Promise.all(repos.map(fetchStars))
      return repos.map((r, i) => `${c('yellow', '★')} ${String(counts[i] ?? '?').padStart(4)}  ${link(`https://github.com/${r}`, r)}`).join('\n')
    },
  },
  contact: {
    desc: 'how to reach me',
    run: (ctx) => {
      ctx.openApp('contact')
      const address = revealEmail()
      return [`${c('accent', 'email')}     ${link(`mailto:${address}`, address)}`, ...profile.links.map((l) => `${c('accent', l.label.toLowerCase().padEnd(10))}${link(l.url)}`)].join('\n')
    },
  },
  ps: {
    desc: 'running windows',
    run: ({ windows }) =>
      [
        c('muted', '  PID  STATE   TIME   COMMAND'),
        ...windows
          .slice()
          .sort((a, b) => a.pid - b.pid)
          .map((w) => {
            const secs = Math.floor((Date.now() - w.openedAt) / 1000)
            return `${String(w.pid).padStart(5)}  ${(w.minimized ? 'S' : 'R').padEnd(6)}  ${`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`.padStart(5)}  ${APP_NAMES[w.app]}`
          }),
      ].join('\n'),
  },
  kill: {
    desc: 'close a window by pid',
    usage: 'kill <pid>',
    run: (ctx) => {
      const pids = ctx.args.filter((a) => !a.startsWith('-'))
      if (!pids.length) throw new CmdError('usage: kill <pid>  (see `ps`)')
      for (const p of pids) {
        const pid = parseInt(p, 10)
        if (pid === 1) throw new CmdError('kill: (1) - Operation not permitted. init is load-bearing.')
        if (!ctx.windows.some((w) => w.pid === pid)) throw new CmdError(`kill: (${p}) - No such process`)
        ctx.closeWindow(pid)
      }
    },
  },
  killall: { desc: 'kill everything', hidden: true, run: () => c('yellow', 'killall: refusing to end the world without a ticket.') },
  theme: {
    desc: 'Omarchy theme, day/night mode and accent',
    usage: 'theme [light|dark|auto] | theme list | theme <omarchy-theme> | theme accent <name|theme>',
    run: (ctx) => {
      const [a, b] = ctx.args
      const s = themeSettings()
      if (!a)
        return [
          `${c('accent', themeLabel(s.name))} ${c('muted', `(${s.mode} mode · day ${s.light} · night ${s.dark}${s.accent ? ` · accent ${s.accent}` : ''})`)}`,
          `usage: ${commands.theme.usage}`,
        ].join('\n')
      if (a === 'list')
        return Object.keys(OMARCHY_THEMES)
          .map((t) => `${t === s.name ? c('accent', '●') : ' '} ${t.padEnd(18)} ${c('muted', OMARCHY_THEMES[t].mode)}`)
          .join('\n')
      if (a === 'light' || a === 'dark' || a === 'auto') {
        setMode(a)
        return `Mode: ${c('accent', a)} (${themeLabel(themeSettings().name)})`
      }
      if (a === 'accent') {
        if (!b || !ctx.setAccent(b)) throw new CmdError(`theme: accent must be one of: theme, ${Object.keys(ACCENTS).join(', ')}`)
        return `Accent: ${c('accent', b)}`
      }
      if (OMARCHY_THEMES[a]) {
        setTheme(a)
        return `Theme: ${c('accent', themeLabel(a))}`
      }
      // Older habit: `theme pink` meant the accent.
      if (ACCENTS[a] && ctx.setAccent(a)) return `Accent: ${c('accent', a)}`
      throw new CmdError(`theme: unknown theme '${a}' (try \`theme list\`)`)
    },
  },
  fastfetch: { desc: 'system summary', run: (ctx) => fastfetch(ctx) },
  neofetch: { desc: 'alias for fastfetch', hidden: true, run: (ctx) => fastfetch(ctx) },
  fortune: { desc: 'ops wisdom', run: () => FORTUNES[Math.floor(Math.random() * FORTUNES.length)] },
  cowsay: { desc: 'a cow says things', usage: 'cowsay [text]', run: (ctx) => cowsay(ctx.args.length ? ctx.args.join(' ') : ctx.stdin?.trim() || FORTUNES[Math.floor(Math.random() * FORTUNES.length)]) },
  sl: {
    desc: 'you meant ls',
    // Rendered by SlTrain in the terminal; piping it gives nothing, like the real thing.
    run: () => '{anim:sl}{/}',
  },
  sudo: {
    desc: 'run a command as root',
    usage: 'sudo <command>',
    run: async (ctx) => {
      const { args } = ctx
      if (/^rm\s+-\w*[rR]\w*\s+(-\S+\s+)*\/(\s|$)/.test(args.join(' ') + ' ')) return `${c('red', 'sudo:')} absolutely not.`
      if (args[0] === 'make' && args.slice(1).join(' ') === 'me a sandwich') return 'Okay.'
      // The signed-in user may (it is their filesystem table); visitors are not in sudoers.
      if (getAccount().status !== 'user') return `[sudo] password for ${HANDLE}: \n${c('red', `${HANDLE} is not in the sudoers file. This incident will be reported.`)}`
      if (!args.length) return 'usage: sudo command'
      if (['-i', '-s', 'su', 'bash', 'sh', 'msh'].includes(args[0])) throw new CmdError('sudo: no root shell here; put sudo in front of each command instead.')
      const printed: string[] = []
      const results = await runLine(args.map(shellQuote).join(' '), { ...ctx, root: true, print: ctx.tty ? ctx.print : (t) => void printed.push(t) })
      if (results.some((r) => !r.ok)) throw new CmdError(printed.join('\n'), true)
      return printed.join('\n')
    },
  },
  su: { desc: 'switch user', hidden: true, run: () => c('red', 'su: Authentication failure (there is no root here, only vibes)') },
  vim: { desc: 'editor', hidden: true, run: () => 'You are now trapped in vim. Just kidding: this filesystem is read-only. Type :q anyway, it helps.' },
  nvim: { desc: 'editor', hidden: true, run: (ctx) => commands.vim.run(ctx) },
  emacs: { desc: 'operating system', hidden: true, run: () => 'emacs: you already have an operating system open.' },
  ':q': { desc: 'quit vim', hidden: true, run: () => 'Freedom.' },
  ssh: { desc: 'no', hidden: true, run: () => c('yellow', 'ssh: you are already inside the only machine here.') },
  ping: {
    desc: 'time HTTPS round trips to a host',
    usage: 'ping [-c count] <host>',
    run: (ctx) => ping(ctx),
  },
  dig: {
    desc: 'DNS lookup (over HTTPS)',
    usage: 'dig [@server] [type] <name> [+short]   (type and name in any order)',
    run: async (ctx) => {
      const short = ctx.args.includes('+short')
      const { name, type, server } = dnsArgs(ctx.args.filter((a) => a !== '+short'), 'dig')
      const prefer = server ? resolverFor(server) : null
      const r = await resolve(name, type, ctx.signal, prefer, ctx)
      if (short) return r.answers.filter((a) => a.type === type).map((a) => a.data).join('\n')
      return [
        c('muted', `; <<>> DiG over HTTPS <<>> ${server ? `@${server} ` : ''}${name} ${type}`),
        ...(server && !prefer ? [c('yellow', `;; a browser can only reach DNS-over-HTTPS resolvers, so ${server} was not asked`)] : []),
        `;; status: ${r.status === 'NOERROR' ? c('green', r.status) : c('red', r.status)}, via ${r.resolver} in ${r.ms.toFixed(0)} ms`,
        '',
        ';; ANSWER SECTION:',
        ...(r.answers.length ? r.answers.map((a) => `${(a.name + '.').padEnd(28)} ${String(a.ttl).padStart(6)}  IN  ${c('yellow', a.type.padEnd(5))} ${a.data}`) : [c('muted', ';; (no records)')]),
      ].join('\n')
    },
  },
  host: {
    desc: 'DNS lookup, short form',
    usage: 'host <name> [type]',
    run: async (ctx) => {
      const { name, type: explicit, typeGiven, server } = dnsArgs(ctx.args, 'host')
      const types = typeGiven ? [explicit] : ['A', 'AAAA', 'MX']
      const prefer = server ? resolverFor(server) : null
      const results = await Promise.all(types.map((t) => resolve(name, t, ctx.signal, prefer, ctx)))
      if (results[0].status === 'NXDOMAIN') throw new CmdError(`Host ${name} not found: 3(NXDOMAIN)`)
      const verb: Record<string, string> = { A: 'has address', AAAA: 'has IPv6 address', MX: 'mail is handled by', CNAME: 'is an alias for', NS: 'name server', TXT: 'descriptive text' }
      const out = results.flatMap((r, i) => r.answers.filter((a) => a.type === types[i] || a.type === 'CNAME').map((a) => `${a.name} ${verb[a.type] ?? `has ${a.type} record`} ${a.data}`))
      return [...new Set(out)].join('\n') || `${name} has no ${types.join('/')} record`
    },
  },
  nslookup: {
    desc: 'DNS lookup, nslookup style',
    usage: 'nslookup <name>',
    run: async (ctx) => {
      const { name } = dnsArgs(ctx.args, 'nslookup')
      const [a, aaaa] = await Promise.all([resolve(name, 'A', ctx.signal, null, ctx), resolve(name, 'AAAA', ctx.signal, null, ctx)])
      if (a.status === 'NXDOMAIN') throw new CmdError(`** server can't find ${name}: NXDOMAIN`)
      const addrs = [...a.answers, ...aaaa.answers].filter((x) => x.type === 'A' || x.type === 'AAAA')
      return [`Server:\t\t${a.resolver}`, '', 'Non-authoritative answer:', ...addrs.flatMap((x) => [`Name:\t${x.name}`, `Address: ${x.data}`])].join('\n')
    },
  },
  cal: {
    desc: 'show a calendar',
    usage: 'cal [month] [year]',
    run: ({ args }) => {
      const now = new Date()
      const month = args[0] ? parseInt(args[0], 10) - 1 : now.getMonth()
      const year = args[1] ? parseInt(args[1], 10) : now.getFullYear()
      if (!(month >= 0 && month < 12) || !(year > 0 && year < 10000)) throw new CmdError('cal: usage: cal [month 1-12] [year]')
      const first = new Date(year, month, 1)
      const days = new Date(year, month + 1, 0).getDate()
      const title = first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
      const cells = [...Array((first.getDay() + 6) % 7).fill('  '), ...Array.from({ length: days }, (_, i) => {
        const d = String(i + 1).padStart(2)
        const isToday = year === now.getFullYear() && month === now.getMonth() && i + 1 === now.getDate()
        const isBday = month === 8 && i + 1 === 19
        return isToday ? `{c:accent}${d}{/}` : isBday ? `{c:magenta}${d}{/}` : d
      })]
      const rows: string[] = []
      for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i + 7).join(' '))
      return [' '.repeat(Math.max(0, Math.floor((20 - title.length) / 2))) + title, c('muted', 'Mo Tu We Th Fr Sa Su'), ...rows].join('\n')
    },
  },
  minecraft: {
    desc: 'status of my Minecraft server',
    run: async () => {
      const { status, error } = await fetchMinecraft(true)
      if (!status) throw new CmdError(`minecraft: could not reach the status API (${error})`)
      if (!status.online) return `${c('red', '●')} ${MC_ADDRESS} is offline right now.`
      return [
        `${c('green', '●')} ${c('bold', status.motd || MC_ADDRESS)}`,
        `  address  ${c('green', MC_ADDRESS)}`,
        `  version  Java ${status.version ?? '?'}`,
        `  players  ${status.players.online}/${status.players.max}${status.players.list.length ? `: ${status.players.list.join(', ')}` : c('muted', status.players.online ? ' (names hidden)' : ' (nobody mining right now)')}`,
        c('muted', `  history  open mcserver`),
      ].join('\n')
    },
  },
  mc: { desc: 'alias for minecraft', hidden: true, run: (ctx) => commands.minecraft.run(ctx) },
  heatmap: {
    desc: 'contribution graph, GitHub + git.mvl.sh',
    usage: 'heatmap [github|forgejo]',
    run: async ({ args }) => {
      const data = await loadContributions()
      if (!data?.days.length) throw new CmdError('heatmap: no contribution data (run `pnpm data` when building)')
      const source = args[0] === 'github' ? 'github' : args[0] === 'forgejo' || args[0] === 'gitea' ? 'forgejo' : 'all'
      const level = levels(data.days, source)
      // Fit the terminal: one column per week, newest on the right.
      const weeksWanted = Math.max(8, Math.min(53, Math.floor((window.innerWidth < 720 ? 300 : 640) / 9) - 5))
      const allWeeks: (typeof data.days)[] = []
      for (const d of data.days) {
        if (!allWeeks.length || new Date(`${d.date}T12:00:00`).getDay() === 0) allWeeks.push([])
        allWeeks[allWeeks.length - 1].push(d)
      }
      const weeks = allWeeks.slice(-weeksWanted)
      const days = weeks.flat()
      const shades = [c('muted', '·'), '{c:heat1}■{/}', '{c:heat2}■{/}', '{c:heat3}■{/}', '{c:heat4}■{/}']
      const labels = ['   ', 'Mon', '   ', 'Wed', '   ', 'Fri', '   ']
      const rows = labels.map((l, dow) => c('muted', l) + ' ' + weeks.map((w) => {
        const d = w.find((x) => new Date(`${x.date}T12:00:00`).getDay() === dow)
        return d ? shades[level(countFor(d, source))] : ' '
      }).join(''))
      const total = days.reduce((a, d) => a + countFor(d, source), 0)
      const name = source === 'github' ? 'GitHub' : source === 'forgejo' ? 'git.mvl.sh' : 'GitHub + git.mvl.sh'
      return [`${c('bold', total.toLocaleString('en-GB'))} contributions in the last ${weeks.length} weeks ${c('muted', `(${name})`)}`, '', ...rows, '', `${c('muted', 'Less')} ${shades.join(' ')} ${c('muted', 'More')}   ${c('muted', 'open activity for the full year')}`].join('\n')
    },
  },
  games: {
    desc: 'open the arcade',
    usage: 'games [tetris|pacman|minecraft|snake|minesweeper|pool|breakout]',
    run: (ctx) => {
      const game = ctx.args[0]
      if (game && !GAME_CATALOG.some((g) => g.id === game)) throw new CmdError(`games: no game called '${game}' (try ${GAME_CATALOG.map((g) => g.id).join(', ')})`)
      return launchGame(ctx, game)
    },
  },
  tetris: { desc: 'play tetris', hidden: true, run: (ctx) => commands.games.run({ ...ctx, args: ['tetris'] }) },
  pacman: { desc: 'play pac-man', hidden: true, run: (ctx) => commands.games.run({ ...ctx, args: ['pacman'] }) },
  snake: { desc: 'play snake', hidden: true, run: (ctx) => commands.games.run({ ...ctx, args: ['snake'] }) },
  minesweeper: { desc: 'play minesweeper', hidden: true, run: (ctx) => commands.games.run({ ...ctx, args: ['minesweeper'] }) },
  breakout: { desc: 'play breakout', hidden: true, run: (ctx) => commands.games.run({ ...ctx, args: ['breakout'] }) },
  pool: { desc: 'play 8-ball pool', hidden: true, run: (ctx) => commands.games.run({ ...ctx, args: ['pool'] }) },
  pepper: {
    desc: 'Pepper CLI against a simulated lab cluster',
    usage: "pepper [--local | TARGET] COMMAND   (try: pepper --help)",
    run: (ctx) => pepper(ctx),
  },
  files: {
    desc: 'open a folder in the Files app',
    usage: 'files [path]',
    run: (ctx) => {
      const abs = resolvePath(ctx.cwd, ctx.args[0] ?? '.')
      const node = lookup(abs)
      if (!node) throw new CmdError(`files: ${ctx.args[0]}: No such file or directory`)
      if (node.type === 'dir') ctx.openNewApp('files', { path: abs })
      else ctx.openNewApp('files', { path: abs.split('/').slice(0, -1).join('/') || '/', select: abs })
    },
  },
  photos: { desc: 'open the Photos app', run: (ctx) => openHere(ctx, 'photos') },
  mail: { desc: 'open the Mail app', run: (ctx) => openHere(ctx, 'mail') },
  contacts: { desc: 'open the Contacts app', run: (ctx) => openHere(ctx, 'contacts') },
  tasks: { desc: 'open the Tasks app', run: (ctx) => openHere(ctx, 'tasks') },
  weather: { desc: 'open the Weather app', run: (ctx) => openHere(ctx, 'weather') },
  changelog: {
    desc: 'MvL OS release notes from GitHub',
    usage: 'changelog [count] [version]   e.g. changelog 3 · changelog 1.80.0',
    run: async (ctx) => {
      const nArg = ctx.args.find((a) => /^\d+$/.test(a))
      const filter = ctx.args.find((a) => !/^\d+$/.test(a))?.replace(/^v/i, '').toLowerCase()
      const limit = Math.min(30, Math.max(1, parseInt(nArg ?? (filter ? '1' : '5'), 10)))
      let releases: Release[]
      try {
        releases = await loadChangelog()
      } catch (err) {
        throw new CmdError(`changelog: could not reach GitHub (${(err as Error).message})`)
      }
      const matched = filter
        ? releases.filter((r) => r.tag.replace(/^v/i, '').toLowerCase() === filter || r.name.toLowerCase().includes(filter) || r.tag.toLowerCase().includes(filter))
        : releases
      if (!matched.length) throw new CmdError(filter ? `changelog: no release matches “${filter}”` : 'changelog: no releases yet')
      const shown = matched.slice(0, limit)
      const blocks = shown.map((r) => formatRelease(r))
      const more = matched.length > shown.length ? `\n${c('muted', `…and ${matched.length - shown.length} more. Try changelog ${shown.length + 5} or changelog <version>.`)}` : ''
      const tip = `\n${c('muted', 'open changelog opens the app · changelog <version> shows one release')}`
      return blocks.join(`\n${c('muted', '─'.repeat(44))}\n`) + more + tip
    },
  },
  releases: { desc: 'alias for changelog', hidden: true, run: (ctx) => commands.changelog.run(ctx) },
  nautilus: { desc: 'alias for files', hidden: true, run: (ctx) => commands.files.run(ctx) },
  calc: {
    desc: 'calculator with units and currencies',
    usage: "calc <expression>   e.g. calc 5 ft 11 in to cm · calc €20 + 15 USD in GBP · calc 1 TB in GiB",
    run: async (ctx) => {
      const { args, stdin } = ctx
      const text = (args.length ? args.join(' ') : (stdin ?? '')).trim()
      if (!text) throw new CmdError(`usage: ${commands.calc.usage}`)
      let res = ctx.budget || ctx.policy ? smartCalc(text, null) : smartCalc(text)
      if (res?.kind === 'pending') res = smartCalc(text, await loadRates({
        signal: ctx.signal,
        ...(ctx.budget || ctx.policy ? {
          check: () => checkActor(actorOf(ctx)),
          readJson: (response: Response) => downloadJson(response, ctx),
          parseCache: async (raw: string) => { textWork(ctx, raw.length); return JSON.parse(await safeJq(['-c', '.'], raw, ctx)) },
          checkCache: async (data: unknown) => { const raw = await boundedJson(data, ctx); textWork(ctx, raw.length) },
        } : {}),
        authorize: () => {
          checkActor(actorOf(ctx))
          if (ctx.policy && !ctx.policy.grant.network) throw new CmdError('calc: fetching exchange rates needs network approval; run the currency calculation directly', false, 126)
        },
      }))
      if (!res || res.kind === 'pending') throw new CmdError(res ? 'calc: exchange rates are unavailable right now' : `calc: '${text}' is not something I can calculate`)
      if (res.kind === 'error') throw new CmdError(`calc: ${res.message}`)
      return [c('accent', res.value), ...res.alternatives.map((a) => c('muted', `= ${a}`)), ...(res.note ? [c('muted', res.note)] : [])].join('\n')
    },
  },
  units: { desc: 'alias for calc', hidden: true, run: (ctx) => commands.calc.run(ctx) },
  bc: { desc: 'alias for calc', hidden: true, run: (ctx) => commands.calc.run(ctx) },
  keys: {
    desc: 'every keyboard and mouse shortcut',
    run: (ctx) => {
      ctx.openApp('keys')
      return shortcuts().map((g) => [c('accent', g.area), ...g.keys.map(([k, what]) => `  ${c('green', k.padEnd(20))} ${what}`)].join('\n')).join('\n\n')
    },
  },
  shortcuts: { desc: 'alias for keys', hidden: true, run: (ctx) => commands.keys.run(ctx) },
  shutdown: {
    desc: 'power off (-r to reboot)',
    usage: 'shutdown [-r|-h|-c] [now]',
    run: (ctx) => {
      if (ctx.args.includes('-c')) return 'No scheduled shutdown to cancel.'
      return power(ctx, ctx.args.includes('-r') ? 'reboot' : 'power off')
    },
  },
  poweroff: { desc: 'alias for shutdown', hidden: true, run: (ctx) => power(ctx, 'power off') },
  halt: { desc: 'alias for shutdown', hidden: true, run: (ctx) => power(ctx, 'power off') },
  reboot: { desc: 'restart MvL OS', run: (ctx) => power(ctx, 'reboot') },
  msh: { desc: 'the shell: run a command line or a script', usage: 'msh [-nxe] [-c command [arg0 args…] | file [args…]]', man: MSH_MAN, run: viaShell('msh') },
  sh: { desc: 'alias for msh', hidden: true, run: viaShell('msh') },
  bash: { desc: 'alias for msh', hidden: true, run: viaShell('msh') },
  test: { desc: 'check files, strings and numbers (also [ … ])', usage: 'test <expr>   or   [ <expr> ]', run: viaShell('test') },
  printf: { desc: 'formatted output', usage: 'printf <format> [arguments…]', run: viaShell('printf') },
  read: { desc: 'read a line into variables', usage: 'read [-r] [-p prompt] [name…]', run: viaShell('read') },
  source: { desc: 'run a file in this shell', usage: 'source <file> [arguments…]', run: viaShell('source') },
  alias: { desc: 'give a command another name', usage: "alias [name[=value]]   e.g. alias ll='ls -l'", run: viaShell('alias') },
  unalias: { desc: 'remove an alias', usage: 'unalias [-a] <name>…', run: viaShell('unalias') },
  type: { desc: 'what a name is: alias, function, builtin or command', usage: 'type <name>…', run: viaShell('type') },
  sleep: { desc: 'wait a while', usage: 'sleep <seconds>[s|m|h]', run: viaShell('sleep') },
  true: { desc: 'succeed', hidden: true, run: () => '' },
  false: { desc: 'fail', hidden: true, run: () => { throw new CmdError('', true) } },
  seq: {
    desc: 'print a sequence of numbers',
    usage: 'seq [first [step]] last',
    run: (ctx) => {
      const { args } = ctx
      const nums = args.filter((a) => a !== '-w').map(Number)
      if (!nums.length || nums.some((n) => !Number.isFinite(n))) throw new CmdError('usage: seq [first [step]] last')
      const [first, step, last] = nums.length === 1 ? [1, 1, nums[0]] : nums.length === 2 ? [nums[0], 1, nums[1]] : nums
      if (step === 0) throw new CmdError('seq: step must not be zero')
      const out: number[] = []
      for (let n = first; step > 0 ? n <= last : n >= last; n += step) {
        reserve(ctx, 64, out.length * 64)
        out.push(n)
        if (n + step === n) throw new CmdError('seq: step does not advance')
        if (out.length > 100_000) throw new CmdError('seq: that is a lot of numbers (100,000 at most)')
      }
      const width = args.includes('-w') ? Math.max(...out.map((n) => String(n).length)) : 0
      return out.map((n) => String(n).padStart(width, '0')).join('\n')
    },
  },
  basename: {
    desc: 'the last part of a path',
    usage: 'basename <path> [suffix]',
    run: ({ args }) => {
      if (!args[0]) throw new CmdError('basename: missing operand')
      const base = args[0].replace(/\/+$/, '').split('/').pop() || '/'
      return args[1] && base !== args[1] && base.endsWith(args[1]) ? base.slice(0, -args[1].length) : base
    },
  },
  dirname: {
    desc: 'a path without its last part',
    usage: 'dirname <path>',
    run: ({ args }) => {
      if (!args[0]) throw new CmdError('dirname: missing operand')
      const p = args[0].replace(/\/+$/, '')
      const i = p.lastIndexOf('/')
      return i < 0 ? '.' : p.slice(0, i) || '/'
    },
  },
  headlines: { desc: 'what the sticky note says', hidden: true, run: () => headlines.map((h) => `• ${h}`).join('\n') },
}

// The real-network and device tools live in extra.ts.
Object.assign(commands, appDataCommands, extraCommands, byteCommands, findCommands, chmodCommands, mountCommands, nanoCommands, unzipCommands, tarCommands, skillsCommands, widgetCommands, agentsCommands, vtCommands)
// Menno's CV in the terminal: only on his CV page (src/os/cvMode.ts).
if (!cvMode()) for (const name of ['cv', 'projects', 'contribs', 'recent', 'stars', 'contact', 'heatmap', 'minecraft', 'mc', 'headlines']) delete commands[name]
// /bin lists them all, like a real one (hidden easter eggs included; not the odd names like :q).
dynamic.commands = () =>
  Object.keys(commands)
    .filter((k) => /^[a-z0-9][\w.+-]*$/i.test(k))
    .sort()
    .map((name) => ({ name, desc: commands[name].desc }))

/** Shuts down or reboots the whole "machine" after the broadcast has had a moment on screen. */
function power(ctx: Ctx, what: 'reboot' | 'power off') {
  setTimeout(what === 'reboot' ? reboot : shutdown, 500)
  return `Broadcast message from ${HANDLE}@mvlos on ${ctx.console ? 'tty1' : 'pts/0'}:\n\nThe system will ${what} now!`
}

/**
 * Arguments the way dig, host and nslookup take them: the name and record type in either order,
 * `-t TYPE`, `-type=TYPE`, and a server as `@server` (dig) or a trailing address (host, nslookup).
 */
function dnsArgs(args: string[], cmd: string): { name: string; type: string; typeGiven: boolean; server?: string } {
  let type: string | undefined
  let server: string | undefined
  const names: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a.startsWith('@')) server = a.slice(1)
    else if (a === '-t' || a === '-q' || a === '-type') type = (args[++i] ?? '').toUpperCase()
    else if (/^-(type|query)=/i.test(a)) type = a.split('=')[1].toUpperCase()
    else if (a.startsWith('+') || a.startsWith('-')) continue
    else if (!type && a.toUpperCase() in RECORD_TYPES && !a.includes('.')) type = a.toUpperCase()
    else names.push(a)
  }
  if (type && !(type in RECORD_TYPES)) throw new CmdError(`${cmd}: unsupported record type '${type}' (try ${Object.keys(RECORD_TYPES).join(', ')})`)
  // host and nslookup take the server as a second name.
  if (cmd !== 'dig' && names.length > 1 && !server) server = names.pop()
  const name = names[0]?.replace(/^[a-z]+:\/\//i, '').replace(/[/?#:].*$/, '').replace(/\.$/, '').toLowerCase()
  if (!name) throw new CmdError(`usage: ${cmd} [@server] [type] <name>`)
  if (names.length > 1) throw new CmdError(`${cmd}: one name at a time (got ${names.join(', ')})`)
  if (!/^([a-z0-9_-]+\.)*[a-z0-9_-]+$/.test(name)) throw new CmdError(`${cmd}: '${names[0]}' is not a valid domain name`)
  return { name, type: type ?? 'A', typeGiven: !!type, server }
}

/** Resolves after `ms`, or immediately when the signal aborts (Ctrl+C). */
function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const t = setTimeout(done, ms)
    signal.addEventListener('abort', done)
  })
}

// Browsers cannot send ICMP, so ping times an HTTPS HEAD request instead. `no-cors` lets it
// reach any host: the response is opaque, but it only resolves once the server has answered.
async function ping(ctx: Ctx): Promise<string> {
  let count = 4
  let target = ''
  for (let i = 0; i < ctx.args.length; i++) {
    if (ctx.args[i] === '-c') count = parseInt(ctx.args[++i], 10)
    else target = ctx.args[i]
  }
  if (!target) throw new CmdError('usage: ping [-c count] <host>')
  if (!Number.isFinite(count) || count < 1) throw new CmdError('ping: invalid count')
  count = Math.min(count, 20)

  const host = target.replace(/^[a-z]+:\/\//i, '').replace(/[/?#].*$/, '').toLowerCase()
  if (!/^([a-z0-9-]+\.)*[a-z0-9-]+(:\d{1,5})?$/.test(host)) throw new CmdError(`ping: ${target}: Name or service not known`)
  const url = `https://${host}/`
  const hostname = host.replace(/:\d+$/, '')

  // Resolve first like real ping, so a typo fails with the real error and the header shows the IP.
  let address: string | null = /^\d+\.\d+\.\d+\.\d+$/.test(hostname) ? hostname : null
  if (!address) {
    try {
      const r = await lookupAddress(hostname, ctx.signal, ctx)
      if (!r.address) throw new CmdError(`ping: ${hostname}: ${r.status === 'NXDOMAIN' ? 'Name or service not known' : `no address (${r.status})`}`)
      address = r.address
    } catch (err) {
      checkDownload(ctx)
      if (err instanceof CmdError) throw err
      /* DNS-over-HTTPS unreachable: ping anyway and let the browser resolve */
    }
  }

  const lines: string[] = []
  let held = 0
  const out = (l: string) => { reserve(ctx, l.length, held); held += l.length; return ctx.tty ? ctx.print(l) : lines.push(l) }
  const times: number[] = []
  let sent = 0
  let fastFails = 0

  out(`PING ${host}${address && address !== hostname ? ` (${address})` : ''} over HTTPS (browsers cannot send ICMP)`)
  for (let seq = 1; seq <= count && !ctx.signal.aborted; seq++) {
    sent++
    const timeout = new AbortController()
    const stop = () => timeout.abort()
    const timer = setTimeout(stop, 4000)
    ctx.signal.addEventListener('abort', stop)
    const t0 = performance.now()
    try {
      checkDownload(ctx)
      const response = await fetch(url, { method: 'HEAD', mode: 'no-cors', cache: 'no-store', credentials: 'omit', signal: timeout.signal })
      void response.body?.cancel().catch(() => {})
      checkDownload(ctx)
      const ms = performance.now() - t0
      times.push(ms)
      out(`reply from ${host}: seq=${seq} time=${ms.toFixed(1)} ms${seq === 1 ? c('muted', '  (includes DNS + TLS setup)') : ''}`)
    } catch {
      if (ctx.signal.aborted) break
      const ms = performance.now() - t0
      if (ms < 3990) fastFails++
      out(c('red', `no reply from ${host}: seq=${seq} ${ms >= 3990 ? 'timed out' : `connection failed after ${ms.toFixed(0)} ms`}`))
    } finally {
      clearTimeout(timer)
      ctx.signal.removeEventListener('abort', stop)
    }
    if (seq < count && !ctx.signal.aborted) await sleep(1000, ctx.signal)
  }

  if (ctx.signal.aborted) out('^C')
  const loss = sent ? Math.round(((sent - times.length) / sent) * 100) : 0
  out(`--- ${host} ping statistics ---`)
  out(`${sent} requests sent, ${times.length} replies, ${loss}% loss`)
  if (times.length) {
    const avg = times.reduce((a, b) => a + b, 0) / times.length
    out(`rtt min/avg/max = ${Math.min(...times).toFixed(1)}/${avg.toFixed(1)}/${Math.max(...times).toFixed(1)} ms`)
  }
  // A request that fails without timing out never left the browser: with a resolved address that
  // means a tracker blocker refused the host.
  if (!times.length && fastFails === sent && sent)
    out(
      c(
        'muted',
        address
          ? `${hostname} resolves to ${address}, but your browser refused every request. Tracking protection or an ad blocker is blocking it from other sites.`
          : `Every request was refused right away. Either ${host} does not exist, or your browser or an extension (tracking protection, an ad blocker) blocks it from other sites.`,
      ),
    )
  if (!times.length && sent) throw new CmdError(ctx.tty ? '' : lines.join('\n'))
  return lines.join('\n')
}

/** Writes a file in /tmp. A mode set with chmod can refuse it (Permission denied, in `who`'s words); root may. */
export function writeTmp(cwd: string, target: string, content: string, append: boolean, actor: Actor = false, who = '') {
  checkActor(actor)
  const root = typeof actor === 'boolean' ? actor : actor.root
  const abs = resolvePath(cwd, target)
  const refused = typeof actor === 'boolean' ? null : actor.policy?.write(abs)
  if (refused) throw new CmdError(refused)
  if (!abs.startsWith('/tmp/') || abs.slice(5).includes('/')) throw new CmdError(`${target}: Read-only file system`)
  const name = abs.slice(5)
  const existing = tmp().children.get(name)
  if (existing && !allows(abs, existing, 'w', root)) throw new CmdError(`${who ? `${who}: ` : ''}${target}: Permission denied`)
  const prev = existing?.type === 'file' ? existing.content() : ''
  reserve(typeof actor === 'boolean' ? {} : actor, (append ? prev.length : 0) + content.length + 1)
  const next = append && prev ? (prev.endsWith('\n') ? prev + content : `${prev}\n${content}`) : content
  // Writing to a file keeps its mode (chmod +x, then edit: still runs).
  tmp().children.set(name, { type: 'file', name, size: next.length, content: () => next, mode: existing?.mode })
}

// ---------------------------------------------------------------------------
// The shell itself lives in msh/: it finds commands here.

setShellHooks({ commands, executable: (name, cwd, root) => executable(name, cwd, root), manPage, asksHelp, suggest, strip, isAppName })

/** Games run from the terminal; on the text console there is no display, so one gets started. */
function launchGame(ctx: Ctx, game?: string) {
  const props = game ? { game } : undefined
  if (!ctx.startx) return void ctx.openNewApp('games', props)
  const name = GAME_CATALOG.find((g) => g.id === game)?.name ?? 'the arcade'
  ctx.startx({ app: 'games', props })
  return `${c('yellow', 'No display on tty1.')} Starting a fresh graphical session for ${name}...`
}

/**
 * `./tetris.game` (or just `tetris.game`) runs a game file, and /bin/ls the command itself. Anything
 * else the shell finds here is not a script (those are msh's own, see scriptAt): without an x bit
 * it is `Permission denied`, with one it is not something this shell can run.
 */
function executable(name: string, cwd: string, root = false): Command | undefined {
  const local = name.includes('/')
  if (!local && !name.endsWith('.game')) return undefined
  const abs = resolvePath(cwd, name)
  const node = lookup(abs)
  if (!node) return local ? { desc: '', run: () => { throw new CmdError(`msh: no such file or directory: ${name}`) } } : undefined
  if (node.type === 'dir') return { desc: '', run: () => { throw new CmdError(`msh: is a directory: ${name}`) } }
  const denied = (why: string) => ({ desc: '', run: () => { throw new CmdError(`msh: ${name}: ${why}`, false, 126) } })
  if (!canRun(abs, node, root)) return denied('Permission denied')
  // /bin/ls and friends: the command itself.
  if (node.exec && commands[node.name]) return commands[node.name]
  const game = node.open?.app === 'games' ? node.open.props?.game : undefined
  if (game) return { desc: 'play a game', run: (ctx) => launchGame(ctx, game) }
  return denied('Exec format error')
}

function suggest(name: string) {
  const near = Object.keys(commands).find((k) => !commands[k].hidden && levenshtein(k, name) <= 1)
  return near ? `. Did you mean '${near}'?` : ''
}

function levenshtein(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return d[a.length][b.length]
}

/** The word being typed at the end of a line: backslash-escaped spaces (My\ Library) stay in it. */
export const WORD_RE = /((?:\\.|[^\s\\])*)$/
/** A name as one shell word: spaces and shell characters get a backslash (My\ Library). */
export const escapeArg = (s: string) => s.replace(/([\s\\'"$`&|;<>()])/g, '\\$1')
const unescapeArg = (s: string) => s.replace(/\\(.)/g, '$1')

/** One thing Tab can put on the line: `value` replaces the word being typed, `label` is what the picker shows. */
export type Completion = { value: string; label: string; hint?: string }

/** What Tab could complete the last word of `line` to: commands for the first word, paths (and app
 * names after `open`) for the rest. `before` is the line up to that word. */
export function completions(line: string, cwd: string, aliases: Iterable<string> = []): { before: string; word: string; items: Completion[] } {
  const raw = WORD_RE.exec(line)![1]
  const before = line.slice(0, line.length - raw.length)
  const word = unescapeArg(raw)
  const isFirst = !before.trim() || /(\||;|&&)\s*$/.test(before)
  // Commands that know their own arguments (find's tests, fd's options) answer first.
  const [name, ...args] = before.split(/\||;|&&/).pop()!.trim().split(/\s+/)
  const own = !isFirst && commands[name]?.complete?.(args, word)
  if (own && own.length) return { before, word, items: own }
  if (isFirst && !word.includes('/'))
    return {
      before,
      word,
      items: [
        ...[...aliases].filter((a) => a.startsWith(word)).sort().map((a) => ({ value: a, label: a, hint: 'alias' })),
        ...Object.keys(commands).filter((k) => !commands[k].hidden && k.startsWith(word) && ![...aliases].includes(k)).map((k) => ({ value: k, label: k, hint: commands[k].desc })),
      ],
    }
  const slash = word.lastIndexOf('/')
  const dirPart = slash >= 0 ? word.slice(0, slash + 1) : ''
  const namePart = word.slice(slash + 1)
  const dirAbs = resolvePath(cwd, dirPart || '.')
  const dirNode = lookup(dirAbs)
  const items: Completion[] =
    dirNode?.type === 'dir'
      ? [...dirNode.children.values()]
          .filter((n) => n.name.startsWith(namePart) && (namePart.startsWith('.') || !n.name.startsWith('.')))
          // As a command (`./te<Tab>`), only folders and things that run: files with an x bit (modes.ts).
          .filter((n) => !isFirst || n.type === 'dir' || canRun(`${dirAbs === '/' ? '' : dirAbs}/${n.name}`, n))
          .map((n) => (n.type === 'dir' ? { value: `${dirPart}${n.name}/`, label: `${n.name}/`, hint: 'folder' } : { value: dirPart + n.name, label: n.name, hint: isFirst && fileKind(n) !== 'game' ? 'executable' : fileKind(n) }))
      : []
  if (/^\s*open\s+$/.test(before) && !dirPart) items.push(...appNames().filter((a) => a.startsWith(word) && !items.some((i) => i.value === a)).map((a) => ({ value: a, label: a, hint: 'app' })))
  return { before, word, items }
}

/** Tab: one match completes the word; several complete what they share, and come back to pick from. */
export function complete(line: string, cwd: string, aliases: Iterable<string> = []): { line: string; items: Completion[] } {
  const { before, word, items } = completions(line, cwd, aliases)
  if (items.length === 1) {
    const done = items[0].value
    return { line: before + escapeArg(done) + (done.endsWith('/') ? '' : ' '), items: [] }
  }
  if (items.length > 1) {
    let prefix = items[0].value
    for (const { value } of items) while (!value.startsWith(prefix)) prefix = prefix.slice(0, -1)
    return { line: before + escapeArg(prefix.length > word.length ? prefix : word), items }
  }
  return { line, items: [] }
}
