import { ARTIFACT_SANDBOX } from '../src/data/artifacts.ts'

// Response headers for artifact files served from /a/r/<token>/… (server/artifactRender.ts).
// Built from scratch: never spread SECURITY (server/http.ts) into these.

/** Hosts an artifact may load scripts, styles and fonts from without the network switch. */
export const LIBRARY_HOSTS = ['https://cdn.jsdelivr.net', 'https://cdnjs.cloudflare.com', 'https://unpkg.com', 'https://esm.sh'] as const

/** The sandbox flags, both for the CSP sandbox directive and the iframe's sandbox attribute. Never allow-same-origin, allow-modals, allow-top-navigation or allow-popups-to-escape-sandbox. */
export const SANDBOX_FLAGS = ARTIFACT_SANDBOX

const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8',
  gltf: 'model/gltf+json',
  txt: 'text/plain; charset=utf-8',
  md: 'text/plain; charset=utf-8',
  glsl: 'text/plain; charset=utf-8',
  vert: 'text/plain; charset=utf-8',
  frag: 'text/plain; charset=utf-8',
  obj: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  webm: 'video/webm',
  wasm: 'application/wasm',
  glb: 'model/gltf-binary',
  bin: 'application/octet-stream',
}

/** The Content-Type for a file path by its extension (lower-cased), or null when the type is not allowed. */
export function contentTypeFor(path: string): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  if (dot === -1) return null
  const ext = name.slice(dot + 1).toLowerCase()
  return Object.prototype.hasOwnProperty.call(CONTENT_TYPES, ext) ? CONTENT_TYPES[ext] : null
}

// Characters that could break out of a CSP source or header value.
const UNSAFE_BASE = /[\s;,'"\\]/

/** The separate origin artifacts are served from (ARTIFACTS_ORIGIN); null when unset. */
export function artifactsOrigin(): string | null {
  const raw = process.env.ARTIFACTS_ORIGIN
  if (!raw) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('ARTIFACTS_ORIGIN is not a valid URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('ARTIFACTS_ORIGIN must be http or https')
  if (url.pathname !== '/') throw new Error('ARTIFACTS_ORIGIN must not have a path')
  if (url.search || url.hash) throw new Error('ARTIFACTS_ORIGIN must not have a query or hash')
  if (url.username || url.password) throw new Error('ARTIFACTS_ORIGIN must not have credentials')
  return url.origin
}

function checkAncestors(ancestors: string) {
  if (ancestors === "'self'") return
  if (UNSAFE_BASE.test(ancestors)) throw new Error('Artifact frame-ancestors has unsafe characters')
  let url: URL
  try {
    url = new URL(ancestors)
  } catch {
    throw new Error('Artifact frame-ancestors is not a valid URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Artifact frame-ancestors must be http or https')
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) throw new Error('Artifact frame-ancestors must be an origin')
}

function checkBase(base: string) {
  if (!base.endsWith('/')) throw new Error('Artifact base URL must end with a slash')
  if (UNSAFE_BASE.test(base)) throw new Error('Artifact base URL has unsafe characters')
  let url: URL
  try {
    url = new URL(base)
  } catch {
    throw new Error('Artifact base URL is not a valid URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Artifact base URL must be http or https')
  if (url.search || url.hash) throw new Error('Artifact base URL must not have a query or hash')
}

/**
 * Every header of a response from the render route, including errors (404) and range responses.
 * `base`: the absolute URL of this render token's folder, ending in '/' (`https://host/a/r/<token>/`).
 * `network`: the artifact's network switch.
 */
export function renderHeaders(opts: { base: string; network: boolean; ancestors?: string }): Record<string, string> {
  const { base, network, ancestors = "'self'" } = opts
  checkBase(base)
  checkAncestors(ancestors)
  const libs = LIBRARY_HOSTS.join(' ')
  const net = network ? ' https:' : ''
  const csp = [
    `sandbox ${SANDBOX_FLAGS}`,
    `default-src 'none'`,
    `script-src ${base} ${libs}${net} 'unsafe-inline' 'unsafe-eval' blob:`,
    `style-src ${base} ${libs}${net} https://fonts.googleapis.com 'unsafe-inline'`,
    `font-src ${base} ${libs}${net} https://fonts.gstatic.com data:`,
    `img-src ${base}${net} data: blob:`,
    `media-src ${base}${net} data: blob:`,
    `connect-src ${base} ${libs}${net}`,
    `worker-src ${base} blob:`,
    `frame-src 'none'`,
    `form-action 'none'`,
    `base-uri 'none'`,
    `frame-ancestors ${ancestors}`,
  ].join('; ')
  return {
    'Content-Security-Policy': csp,
    'Permissions-Policy':
      'camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), serial=(), hid=(), bluetooth=(), payment=(), publickey-credentials-get=(), clipboard-read=()',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'private, no-cache',
    'Strict-Transport-Security': 'max-age=31536000',
  }
}
