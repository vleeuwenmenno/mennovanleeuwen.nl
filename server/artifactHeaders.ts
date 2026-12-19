// Response headers for artifact files served from /a/r/<token>/… (server/artifactRender.ts).
// Built from scratch: never spread SECURITY (server/http.ts) into these.

/** Hosts an artifact may load scripts, styles and fonts from without the network switch. */
export const LIBRARY_HOSTS = ['https://cdn.jsdelivr.net', 'https://cdnjs.cloudflare.com', 'https://unpkg.com', 'https://esm.sh'] as const

/** The sandbox flags, both for the CSP sandbox directive and the iframe's sandbox attribute. Never allow-same-origin, allow-modals, allow-top-navigation or allow-popups-to-escape-sandbox. */
export const SANDBOX_FLAGS = 'allow-scripts allow-forms allow-popups allow-pointer-lock allow-downloads'

/** The Content-Type for a file path by its extension (lower-cased), or null when the type is not allowed. */
export function contentTypeFor(path: string): string | null {
  void path
  throw new Error('not implemented')
}

/**
 * Every header of a response from the render route, including errors (404) and range responses.
 * `base`: the absolute URL of this render token's folder, ending in '/' (`https://host/a/r/<token>/`).
 * `network`: the artifact's network switch.
 */
export function renderHeaders(opts: { base: string; network: boolean }): Record<string, string> {
  void opts
  throw new Error('not implemented')
}
