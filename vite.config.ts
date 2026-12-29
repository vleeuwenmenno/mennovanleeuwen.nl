import { createHash } from 'node:crypto'
import { execSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import zlib, { brotliCompress, gzip } from 'node:zlib'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { handleApi } from './server/api.ts'
import { checkArtifactsConfig, handleArtifactHost, handleArtifactRender, onArtifactsHost } from './server/artifactRender.ts'
import { handleArtifactShare } from './server/artifactShares.ts'
import { APP_PAGE, handleArtifactApp } from './server/artifactApp.ts'
import { empiresUpgrade, startEmpires } from './server/empires.ts'
import { startAgents } from './server/agents.ts'
import { callUpgrade } from './server/agentCall.ts'
import { startAgentTasks } from './server/agentTasks.ts'
import { startCheckin } from './server/agentCheckin.ts'
import { startMinecraftWatch } from './server/minecraft.ts'
import { startNotifications } from './server/watchers.ts'
import { playPage } from './vite.play.ts'

/** The /api routes and the artifacts' /a/ routes during `pnpm dev` and `pnpm preview`, like server/index.ts in production. */
const liveApi = (): Plugin => {
  const artifacts = async (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname
    if (await handleArtifactHost(req, res, path)) return true
    if (path.startsWith('/a/')) return (await handleArtifactRender(req, res, path)) || (await handleArtifactShare(req, res, path))
    // An artifact's own page is app.html; its manifest and icons are answered here.
    if (APP_PAGE.test(path)) req.url = '/app.html' + new URL(req.url!, 'http://localhost').search
    return handleArtifactApp(req, res, path)
  }
  const handler = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, next: () => void) => {
    artifacts(req, res).then((done) => done || handleApi(req, res)).then((handled) => handled || next(), next)
  }
  // The Empires At War multiplayer socket and voice calls'; other upgrades (Vite's hot reload) are left alone.
  const upgrade = (req: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
    if (onArtifactsHost(req)) return void socket.destroy()
    void (empiresUpgrade(req, socket, head) || callUpgrade(req, socket, head))
  }
  return {
    name: 'live-api',
    configureServer: (server) => {
      checkArtifactsConfig()
      server.middlewares.use(handler)
      server.httpServer?.on('upgrade', upgrade)
      startEmpires()
      startAgents()
      // Agent tasks only run in the dev server with AGENT_TASKS=on.
      startAgentTasks({ dev: true })
      startCheckin()
      startMinecraftWatch()
      startNotifications()
    },
    configurePreviewServer: (server) => {
      checkArtifactsConfig()
      server.middlewares.use(handler)
      server.httpServer.on('upgrade', upgrade)
      startEmpires()
      startAgents()
      startAgentTasks()
      startCheckin()
      startMinecraftWatch()
      startNotifications()
    },
  }
}

/**
 * Builds dist/sw.js from pwa/sw.js with the files to precache, every hashed file of the build and
 * a version derived from them, so each release ships a new worker and installed copies are offered
 * the update.
 *
 * The precache is what booting the desktop and the Agents page needs (both are index.html): the
 * entry script and everything it imports up front (the bundle graph's static imports, the same set
 * index.html modulepreloads), their CSS, the fonts the first screen draws with, and the listed
 * statics. Chunks loaded on demand (games, big apps, pdf.js, the terminal's programs) are cached by
 * the worker the first time they are used, which keeps a first visit on a slow network light.
 */
// The fonts worth having before they are drawn: JetBrains Mono (the UI) and its symbols, and
// Caveat (notes on the desktop). Other scripts' subsets (latin-ext) and the games' fonts come on use.
const BOOT_FONT = /^assets\/(jetbrains-mono-latin|jetbrains-mono-symbols|caveat-latin)-(?!ext-)[\w-]+\.woff2$/
const serviceWorker = (): Plugin => ({
  name: 'mvlos-sw',
  apply: 'build',
  generateBundle: {
    // After Vite's own steps, so the CSS and index.html are final.
    order: 'post',
    handler(_, bundle) {
      const boot = new Set<string>()
      const visit = (name: string) => {
        const file = bundle[name]
        if (!file || boot.has(name)) return
        boot.add(name)
        if (file.type === 'chunk') {
          file.imports.forEach(visit)
          file.viteMetadata?.importedCss.forEach(visit)
          // Not its other assets: the widget worker and its 500 KB of WebAssembly only run for
          // custom desktop widgets, and the fonts are picked from the CSS below.
        } else if (name.endsWith('.css')) {
          for (const [, ref] of String(file.source).matchAll(/url\(["']?\/?(assets\/[^)"'?#]+)/g)) if (BOOT_FONT.test(ref)) visit(ref)
        }
      }
      for (const [name, file] of Object.entries(bundle)) if (file.type === 'chunk' && file.isEntry) visit(name)
      // And whatever the pages themselves name (their script, CSS, modulepreloads and preloads).
      for (const html of [bundle['index.html'], bundle['play.html']])
        if (html?.type === 'asset') for (const [, ref] of String(html.source).matchAll(/(?:href|src)="\/(assets\/[^"]+)"/g)) visit(ref)
      const built = Object.keys(bundle)
        .filter((f) => f.startsWith('assets/') && !f.endsWith('.map'))
        .map((f) => `/${f}`)
      const statics = ['/', '/favicon.svg', '/manifest.webmanifest', '/icons/app.svg', '/icons/app-192.png', '/icons/boltwarden.svg', '/agents', '/play', '/agents.webmanifest', '/icons/agents.svg', '/icons/agents-192.png', '/recents.json', '/contributions.json']
      const precache = [...statics, ...[...boot].filter((f) => !f.endsWith('.map')).map((f) => `/${f}`)]
      const template = readFileSync(new URL('./pwa/sw.js', import.meta.url), 'utf8')
      // The worker's own code counts too, so a change to it alone still gets a fresh shell cache.
      const version = createHash('sha256').update(`${template}\n${precache.join('\n')}\n${built.join('\n')}`).digest('hex').slice(0, 12)
      const source = template.replace('__VERSION__', () => version).replace('__PRECACHE__', () => JSON.stringify(precache)).replace('__BUILT__', () => JSON.stringify(built))
      this.emitFile({ type: 'asset', fileName: 'sw.js', source })
    },
  },
})

/**
 * Brotli (quality 11) and gzip (level 9) copies next to each text (and WebAssembly) file of the build, for
 * server/index.ts to send to browsers that accept them. Only kept when smaller than the file.
 */
const precompress = (): Plugin => {
  let outDir = 'dist'
  return {
    name: 'mvlos-precompress',
    apply: 'build',
    configResolved: (c) => void (outDir = resolve(c.root, c.build.outDir)),
    async closeBundle() {
      // WebAssembly too: ONNX Runtime's, for voice calls, goes from 12 MB to under 3.
      const TEXT = /\.(js|mjs|css|html|svg|json|webmanifest|txt|wasm)$/
      const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : TEXT.test(e.name) ? [join(dir, e.name)] : []))
      const br = promisify(brotliCompress)
      const gz = promisify(gzip)
      await Promise.all(
        walk(outDir).map(async (path) => {
          const raw = await readFile(path)
          if (raw.length < 256) return
          const [b, g] = await Promise.all([
            br(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length, [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT } }),
            gz(raw, { level: 9 }),
          ])
          if (b.length < raw.length) await writeFile(`${path}.br`, b)
          if (g.length < raw.length) await writeFile(`${path}.gz`, g)
        }),
      )
    },
  }
}

/** Release builds get APP_VERSION/APP_COMMIT from the workflow; local ones ask git. */
const git = (cmd: string) => {
  try {
    return execSync(`git ${cmd}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return ''
  }
}
const pkgVersion = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version as string
const appVersion = process.env.APP_VERSION?.replace(/^v/, '') || git('describe --tags --always --dirty').replace(/^v/, '') || `${pkgVersion}-dev`
const appCommit = process.env.APP_COMMIT || git('rev-parse HEAD')

// .env (GITHUB_TOKEN, GITHUB_CLIENT_ID, ...) for the /api routes in dev, as compose passes it in production.
Object.assign(process.env, { ...loadEnv('development', process.cwd(), ''), ...process.env })

export default defineConfig({
  plugins: [react(), playPage(), liveApi(), serviceWorker(), precompress()],
  // Only a voice call imports it, long after the page has loaded: found then, the dev server would reload the page.
  optimizeDeps: { include: ['onnxruntime-web/wasm'] },
  build: { rolldownOptions: { input: ['index.html', 'play.html', 'app.html'] } },
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __APP_COMMIT__: JSON.stringify(appCommit),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  // Listen on all interfaces so the dev site can be opened from a phone over Tailscale or LAN.
  server: { host: '0.0.0.0', allowedHosts: ['.ts.net'] },
  preview: { host: '0.0.0.0', allowedHosts: ['.ts.net'] },
})
