import { gzipSync } from 'node:zlib'
import type { Plugin } from 'vite'
import { GAME_CATALOG } from './src/apps/games/catalog.ts'

/** The big games' own code (Games.tsx loads it when one is picked), and what their loading screen shows. */
const BIG: Record<string, { module: string; art?: string; font?: string }> = {
  empires: { module: '/src/apps/games/EmpiresAtWar.tsx', art: '/games/empires/world/title.webp', font: 'orbitron-latin' },
  gladiator: { module: '/src/apps/games/Gladiator.tsx', font: 'cinzel-latin' },
}
/** Never in the page of a game: they bring the whole desktop. */
const DESKTOP = ['/src/os/Shell.tsx', '/src/os/apps.tsx']

type File = [url: string, kind: 'script' | 'style', size: number]

/** Serves play.html for /play and /play/<game>, and fills in its loading screen: the games, and (in a
 * build) which files each one needs and their sizes, so they are all asked for at once and the bar
 * follows real downloads. */
export const playPage = (): Plugin => {
  const rewrite = (req: { url?: string }, _res: unknown, next: () => void) => {
    if (req.url && /^\/play(\/[^/?.]*)?\/?(\?|$)/.test(req.url)) req.url = '/play.html'
    next()
  }
  return {
    name: 'mvlos-play',
    configureServer: (server) => void server.middlewares.use(rewrite),
    configurePreviewServer: (server) => void server.middlewares.use(rewrite),
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (!ctx.filename.endsWith('/play.html')) return
        const bundle = ctx.bundle
        const size = (code: string | Uint8Array) => gzipSync(code).length
        const needs = (names: string[], skip = new Set<string>()): File[] => {
          const out: File[] = []
          const visit = (name: string) => {
            const file = bundle![name]
            if (!file || skip.has(name)) return
            skip.add(name)
            if (file.type === 'chunk') {
              for (const m of Object.keys(file.modules)) if (DESKTOP.some((d) => m.endsWith(d))) throw new Error(`The game page would load the desktop: ${m} is in ${name}. Something src/play.tsx imports brings it in.`)
              out.push([`/${name}`, 'script', size(file.code)])
              file.viteMetadata?.importedCss.forEach(visit)
              file.imports.forEach(visit)
            } else out.push([`/${name}`, 'style', size(file.source)])
          }
          names.forEach(visit)
          return out
        }
        const seen = new Set<string>()
        const boot = bundle && ctx.chunk ? needs([ctx.chunk.fileName], seen) : []
        const list = Object.fromEntries(
          GAME_CATALOG.map(({ id, name, blurb, glyph, color }) => {
            const big = BIG[id]
            const font = big?.font && (bundle ? Object.keys(bundle).find((f) => new RegExp(`^assets/${big.font}-(?!ext-)[\\w-]+\\.woff2$`).test(f)) : `src/fonts/${big.font}.woff2`)
            let files: File[] = []
            if (bundle && big) {
              const chunk = Object.values(bundle).find((c) => c.type === 'chunk' && c.facadeModuleId?.endsWith(big.module))
              if (!chunk) throw new Error(`No chunk for ${big.module}: its game page has nothing to preload (vite.play.ts)`)
              files = needs([chunk.fileName], new Set(seen))
            }
            return [id, { name, blurb, glyph, color, ...(big?.art && { art: big.art }), ...(font && { font: `/${font}` }), ...(files.length && { files }) }]
          }),
        )
        const data = JSON.stringify({ list, boot }).replace(/</g, '\\u003c')
        return html.replace(/\/\*GAMES\*\/[\s\S]*?\/\*GAMES\*\//, () => data)
      },
    },
  }
}
