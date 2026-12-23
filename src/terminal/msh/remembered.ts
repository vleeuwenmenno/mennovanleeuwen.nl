// Which command lines "don't ask again" covers. The server decides with it (server/agents.ts
// decideTerminal) and both Agents windows use it to offer the choice, so what is offered, what is
// remembered and what then runs without asking are the same. It reads the parsed line, and it fails
// closed: a line it cannot account for in full asks.

import { childrenOf, nestedEnd, parse, type Node, type Redirect } from './parse.ts'

/**
 * Commands that run other command lines, delete, move or copy files, use the network or change what
 * a name means: never "don't ask again" for these.
 */
const NEVER = new Set(['msh', 'sh', 'bash', 'eval', 'source', '.', 'alias', 'unalias', 'xargs', 'find', 'fd', 'sudo', 'env', 'command', 'watch', 'exec', 'rm', 'mv', 'cp', 'curl', 'wget', 'calc', 'units', 'bc'])

/** Thrown for anything in a line that a remembered command name says nothing about. */
class Asks extends Error {}

/**
 * Whether expanding this text runs a command: $(…) or `…`, also inside "…", ${…} and $((…)). It
 * reads quotes as the interpreter's expandInto and expandHeredoc do (`heredoc`: quotes are only
 * characters). Inside ${…} and $((…)) quoting is not looked at: any substitution there counts.
 */
function substitutes(raw: string, heredoc = false): boolean {
  let double = false
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (ch === '\\') i++
    else if (ch === '`') return true
    else if (ch === "'" && !double && !heredoc) {
      i = raw.indexOf("'", i + 1)
      if (i < 0) return false
    } else if (ch === '"' && !heredoc) double = !double
    else if (ch === '$' && (raw[i + 1] === '(' || raw[i + 1] === '{')) {
      if (raw[i + 1] === '(' && raw[i + 2] !== '(') return true
      const end = nestedEnd(raw, i)
      if (/`|\$\(/.test(raw.slice(i + 2, end))) return true
      i = end - 1
    }
  }
  return false
}

const word = (raw: string) => {
  if (substitutes(raw)) throw new Asks()
}

/** Reading, a here-document, moving one descriptor onto another, and /dev/null: any other redirect writes a file. */
function redirect(r: Redirect) {
  switch (r.op) {
    case '<':
      return word(r.target)
    case '<<':
    case '<<-':
      if (!r.heredoc || (!r.heredoc.quoted && substitutes(r.heredoc.body, true))) throw new Asks()
      return
    case '>&':
    case '<&':
      // `>&3` writes a file called 3: only these name a descriptor (interp.ts redirected).
      if (!/^[12-]$/.test(r.target)) throw new Asks()
      return
    default:
      if (r.target !== '/dev/null') throw new Asks()
  }
}

/** A command word that can only mean one command: no quotes, expansions or globs, and no path but /bin/name (a path is a script). */
function commandName(raw: string): string {
  const name = /^\/bin\/[^/]+$/.test(raw) ? raw.slice(5) : raw
  if ((name !== '[' && !/^[\w.:+-]+$/.test(name)) || NEVER.has(name)) throw new Asks()
  return name
}

function visit(n: Node, names: Set<string>) {
  switch (n.t) {
    case 'simple':
      if (n.words.length) names.add(commandName(n.words[0]))
      n.words.forEach(word)
      n.assigns.forEach(([, value]) => word(value))
      break
    case 'for':
      n.items?.forEach(word)
      break
    case 'case':
      word(n.word)
      n.arms.forEach((arm) => arm.patterns.forEach(word))
      break
    case 'arith':
      // Quotes do not hide a substitution in (( … )).
      if (/`|\$\(/.test(n.expr)) throw new Asks()
      break
    case 'func':
      // It gives a name another meaning for the rest of the line.
      throw new Asks()
  }
  if ('redirs' in n) n.redirs.forEach(redirect)
  childrenOf(n).forEach((child) => visit(child, names))
}

/**
 * The commands a line runs, when those names are all there is to it; null when the line has to ask
 * whatever is remembered: it does not parse, runs a substitution, names a command through a
 * variable, quotes, a glob or a path, defines a function, writes a file through a redirect, or runs
 * one of NEVER. Quoted text and variables in the arguments are fine.
 */
export function rememberableCommands(line: string): string[] | null {
  const names = new Set<string>()
  try {
    visit(parse(line), names)
  } catch {
    return null
  }
  return names.size ? [...names] : null
}
