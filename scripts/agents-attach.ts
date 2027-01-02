// Browser regression against a running scratch Vite server. All API fetches are mocked, no writes.
// Attaching to an Agents message: on a phone "+" has one Attach… that opens Camera, Photo library
// and Browse files apart from MvL Photos and Seafile; a tablet's + opens that sheet at once; a mouse
// keeps one menu. Which file chooser each opens, that closing it changes nothing, and that photos
// too big for a message are drawn down to fit while other files keep their limits.
// DATA_DIR=<scratch> vite --port 5242 --strictPort
// pnpm check:agents-attach http://127.0.0.1:5242 [folder for screenshots]
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { photoShare } from '../src/data/photoAttachments.ts'
import { launch, newPage, sleep, type Browser } from './perf/cdp.ts'

// --- the room shared between photos -----------------------------------------------------------
const MB = 1024 * 1024
const chars = (bytes: number) => Math.ceil(bytes / 3) * 4
const sum = (sizes: number[], share: number) => sizes.reduce((n, s) => n + chars(Math.min(s, share)), 0)
assert.equal(photoShare([3 * MB], []), 5 * MB, 'one photo may have the normal 5 MB')
assert.equal(photoShare([12 * MB], []), 5 * MB, 'and never more')
assert.equal(photoShare([1 * MB, 2 * MB, 3 * MB], []), 5 * MB, 'photos that fit together are left alone')
for (const [sizes, text] of [
  [[4 * MB, 4 * MB, 4 * MB], 0],
  [[0.2 * MB, 12 * MB, 12 * MB], 0],
  [Array.from({ length: 10 }, () => 6 * MB), 0],
  [[6 * MB, 6 * MB], 9_000_000],
  [[Infinity, Infinity, 1 * MB, Infinity], 1000],
] as const) {
  const attached = text ? [{ kind: 'text', text: 'x'.repeat(text) }] : []
  const share = photoShare([...sizes], attached)
  const free = 14_000_000 - sum([...sizes], share) - text
  const later = (10 - sizes.length - attached.length) * chars(MB / 2)
  assert(free >= 0 && free <= later + 1000, `${sizes.length} photos fill the room, but for the ones to come: ${free} of ${later}`)
}
{
  // The camera gives one at a time: the tenth fits too.
  const taken: { kind: string; data: string }[] = []
  for (let i = 0; i < 10; i++) {
    const share = photoShare([6 * MB], taken)
    assert(share >= MB / 2 - 100, // (base64 rounding)
      `photo ${i + 1} may have ${share} bytes`)
    taken.push({ kind: 'image', data: 'x'.repeat(chars(Math.min(6 * MB, share))) })
  }
  assert(taken.reduce((n, f) => n + f.data.length, 0) <= 14_000_000, 'ten photos one by one fit in a message')
}
assert(photoShare([0.2 * MB, 12 * MB, 12 * MB], []) > photoShare([12 * MB, 12 * MB, 12 * MB], []), 'a small photo leaves its room to the others')
assert.equal(photoShare([1 * MB], [{ kind: 'image', data: 'x'.repeat(14_000_000) }]), 0, 'no room left')
const pdf = { kind: 'text', text: '', pdf: { pictures: [{ data: 'x'.repeat(7_000_000) }] } }
assert(photoShare([6 * MB, 6 * MB], [pdf]) < 2.7 * MB, "a PDF's page pictures count")

// --- the message box --------------------------------------------------------------------------
const url = new URL(process.argv[2] ?? 'http://127.0.0.1:5242')
if (url.hostname !== '127.0.0.1' || Number(url.port) < 5170 || Number(url.port) > 5299) throw new Error('Use a scratch Vite server on 127.0.0.1:5170–5299')
const shots = process.argv[3]
const fixture = fileURLToPath(new URL('./fixtures/agent-image-sources/source.png', import.meta.url))

const inject = (seafile: boolean) => `
{
 // The dev server clears the sign-in cookie of a visitor: keep the fake account's id readable.
 const d=Object.getOwnPropertyDescriptor(Document.prototype,'cookie');
 Object.defineProperty(document,'cookie',{configurable:true,get(){const c=d.get.call(document);return /mvlos_uid=/.test(c)?c:(c?c+'; ':'')+'mvlos_uid=1'},set(v){if(!/^mvlos_uid=/.test(v))d.set.call(document,v)}});
 document.cookie='mvlos_login=fixture; path=/';
}
document.addEventListener('DOMContentLoaded',()=>{const st=document.createElement('style');st.textContent='.notices{display:none!important}';document.head.append(st)});
window.EventSource=class extends EventTarget { close() {} };
const rawFetch=window.fetch.bind(window);
window.fetch=async(input, init)=>{
 const path=new URL(typeof input==='string'?input:input.url,location.href).pathname;
 if(!path.startsWith('/api/'))return rawFetch(input,init);
 const json=(value)=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
 if(path==='/api/me')return json({authEnabled:true,user:{id:1,login:'fixture',admin:false,githubScopes:[]},forges:[],seafile:${seafile ? "{server:'https://files.example',account:'fixture'}" : 'null'},integrations:{ollama:'settings'}});
 if(path==='/api/agents/models')return json([{name:'fixture',vision:true}]);
 if(path==='/api/photos/status')return json({seafile:null,immich:{name:'Fixture'}});
 if(path==='/api/agents/tasks')return json({tasks:[],enabled:false});
 if(path==='/api/prefs')return json({});
 return json([]);
};
`

// Pictures show as thumbnails and other files as chips, each with its own Remove.
const ATTACHED = `document.querySelectorAll('.agt-composer button[aria-label^="Remove "]').length`
const attached = (n: number) => `${ATTACHED} === ${n} && !document.querySelector('.agt-composer .agt-files')?.textContent.includes('Reading')`

type Chooser = { mode: string; backendNodeId: number }
async function open(browser: Browser, width: number, height: number, touch: boolean, seafile = true) {
  const page = await newPage(browser, width, height, inject(seafile))
  if (touch) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true })
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  }
  let chooser: Chooser | null = null
  browser.on((m) => { if (m.method === 'Page.fileChooserOpened') chooser = m.params as unknown as Chooser })
  await page.send('Page.setInterceptFileChooserDialog', { enabled: true })
  await page.send('Page.navigate', { url: new URL('/agents', url).href })
  await page.waitFor("!!document.querySelector('.agt-composer textarea')", 30_000)
  /** A real tap or click in the middle of what `find` gives: a file chooser opens for nothing less. */
  const press = async (find: string) => {
    await page.waitFor(`!!(${find})`, 5000)
    await sleep(250) // the sheet's own rise
    const { x, y } = await page.eval<{ x: number; y: number }>(`(() => { const r = (${find}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    if (!touch) return page.click(x, y)
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  const row = (label: string) => `[...document.querySelectorAll('.ash-item')].find((b) => b.querySelector('.ash-label').textContent === ${JSON.stringify(label)})`
  return {
    page,
    press,
    row,
    rows: () => page.eval<string[]>("[...document.querySelectorAll('.ash-menu > li')].flatMap((l) => l.className === 'ash-sep' ? [] : l.className === 'ash-group' ? ['# ' + l.textContent] : [l.querySelector('.ash-label').textContent])"),
    /** The chooser opened since the last call, with the input it is for. */
    async chooser() {
      for (let i = 0; i < 30 && !chooser; i++) await sleep(100)
      const c = chooser
      chooser = null
      assert(c, 'a file chooser opened')
      const { node } = await page.send('DOM.describeNode', { backendNodeId: c.backendNodeId })
      const at = Object.fromEntries(Array.from({ length: node.attributes.length / 2 }, (_, i) => [node.attributes[i * 2], node.attributes[i * 2 + 1]])) as Record<string, string>
      return { mode: c.mode, from: at['data-attach'], accept: at.accept ?? null, capture: at.capture ?? null, pick: (files: string[]) => page.send('DOM.setFileInputFiles', { backendNodeId: c.backendNodeId, files }) }
    },
    chips: () => page.eval<number>(ATTACHED),
    draft: () => page.eval<{ name: string; source: string; mime: string; kind: string; chars: number }[]>("import('/src/data/agentDrafts.ts').then((m) => (m.getDraft('new')?.files ?? []).map((f) => ({ name: f.name, source: f.source, mime: f.mime, kind: f.kind, chars: (f.data ?? f.text).length })))"),
    shot: async (name: string) => {
      if (!shots) return
      await sleep(300)
      writeFileSync(`${shots}/${name}.png`, Buffer.from((await page.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    },
  }
}

const DEVICE = ['# On this device', 'Camera', 'Photo library', 'Browse files']
const browser = await launch(1280, 800)
try {
  for (const [width, height] of [[320, 568], [390, 844]] as const) {
    const p = await open(browser, width, height, true)
    const at = `${width} px`
    await p.press("document.querySelector('.agt-plus')")
    await p.page.waitFor("!!document.querySelector('.ash')")
    const main = await p.rows()
    assert.deepEqual(main.slice(0, 2), ['Attach…', 'Give to a subagent…'], `${at}: one way to attach at the top`)
    for (const kept of ['Mode', 'Tools', 'Work folder', 'Image settings', 'Permissions']) assert(main.includes(kept), `${at}: ${kept} is still there`)
    assert.equal(main.length, 7, `${at}: and nothing else: ${main}`)
    await p.shot(`plus-${width}`)
    await p.press(p.row('Attach…'))
    await p.page.waitFor("document.querySelector('.ash-title').textContent === 'Attach'")
    assert.deepEqual(await p.rows(), [...DEVICE, '# In MvL OS', 'MvL Photos', 'Seafile'], `${at}: the device, then MvL OS`)
    await p.shot(`attach-${width}`)
    const fit = await p.page.eval<{ low: number; wide: boolean; clipped: string[]; below: boolean; scrolls: boolean }>(`(() => {
      const body = document.querySelector('.ash-body'), items = [...document.querySelectorAll('.ash-item')]
      return { low: Math.min(...items.map((b) => b.getBoundingClientRect().height)), wide: body.scrollWidth > body.clientWidth || document.documentElement.scrollWidth > innerWidth,
        clipped: items.filter((b) => b.scrollWidth > b.clientWidth).map((b) => b.textContent), below: document.querySelector('.ash').getBoundingClientRect().bottom > innerHeight + 1, scrolls: body.scrollHeight > body.clientHeight + 1 }
    })()`)
    assert(fit.low >= 44 && !fit.wide && !fit.clipped.length && !fit.below && !fit.scrolls, `${at}: every row is big enough and in view: ${JSON.stringify(fit)}`)
    // Back to the first page, and in again.
    await p.press("document.querySelector('.ash-back')")
    await p.page.waitFor("document.querySelector('.ash-title').textContent === 'Add to this chat'")
    await p.press(p.row('Attach…'))
    for (const [label, want] of [
      ['Camera', { mode: 'selectSingle', from: 'camera', accept: 'image/*', capture: 'environment' }],
      ['Photo library', { mode: 'selectMultiple', from: 'library', accept: 'image/*', capture: null }],
      ['Browse files', { mode: 'selectMultiple', from: 'files', accept: null, capture: null }],
    ] as const) {
      if (!(await p.page.eval("!!document.querySelector('.ash')"))) {
        await p.press("document.querySelector('.agt-plus')")
        await p.press(p.row('Attach…'))
      }
      await p.press(p.row(label))
      const { pick, ...got } = await p.chooser()
      assert.deepEqual(got, want, `${at}: ${label}`)
      assert.equal(await p.page.eval("!!document.querySelector('.ash')"), false, `${at}: the sheet closed`)
      const before = await p.chips()
      if (label === 'Camera') {
        // Closed without a photo: nothing changes, and it can be opened again.
        await sleep(200)
        assert.equal(await p.chips(), before)
      }
      await pick([fixture])
      await p.page.waitFor(attached(before + 1), 5000)
    }
    await sleep(600)
    assert.deepEqual((await p.draft()).map((f) => [f.source, f.kind]), [['Camera', 'image'], ['Photo library', 'image'], ['This device', 'image']], `${at}: all three through the same reading`)
    assert.deepEqual(p.page.errors, [])
    // The two places in MvL OS open their own pickers.
    await p.press("document.querySelector('.agt-plus')")
    await p.press(p.row('Attach…'))
    await p.press(p.row('MvL Photos'))
    await p.page.waitFor("!!document.querySelector('.image-dialog')", 5000)
    await p.page.close()
  }
  {
    // Photos as a phone takes them: too big alone, and too big together.
    const p = await open(browser, 390, 844, true, false)
    await p.press("document.querySelector('.agt-plus')")
    await p.press(p.row('Attach…'))
    assert.deepEqual(await p.rows(), [...DEVICE, '# In MvL OS', 'MvL Photos'], 'no Seafile without a linked account')
    await p.page.eval("document.querySelector('.ash-backdrop').click()")
    await p.page.eval(`(async () => {
      const c = document.createElement('canvas'); c.width = 4000; c.height = 3000
      const x = c.getContext('2d'), d = x.createImageData(c.width, c.height)
      let seed = 7
      for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16) & 255
      x.putImageData(d, 0, 0)
      window.__photo = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.95))
      window.__give = (from, n, blob = window.__photo, name = 'IMG.jpg') => {
        const t = new DataTransfer(); for (let i = 0; i < n; i++) t.items.add(new File([blob], n > 1 ? i + name : name, { type: blob.type }))
        const e = document.querySelector('.agt-composer input[data-attach=' + from + ']'); e.files = t.files; e.dispatchEvent(new Event('change', { bubbles: true }))
      }
    })()`)
    assert(await p.page.eval<number>('window.__photo.size') > 5 * MB, 'the made photo is over 5 MB')
    const settled = (n: number) => p.page.waitFor(attached(n), 30_000)
    const error = () => p.page.eval<string>("document.querySelector('.agt-composer')?.parentElement.innerText ?? ''")
    await p.page.eval("window.__give('files', 1)")
    await p.page.waitFor("document.body.innerText.includes('IMG.jpg is over 5 MB')", 10_000)
    assert.equal(await p.chips(), 0, 'Browse files keeps the 5 MB limit')
    await p.page.eval("window.__give('camera', 1)")
    await settled(1)
    await p.page.eval("window.__give('library', 2)")
    await settled(3)
    await sleep(600)
    const three = await p.draft()
    assert(three.every((f) => f.mime === 'image/jpeg' && f.chars <= 7_000_000) && three.reduce((n, f) => n + f.chars, 0) <= 14_000_000, `drawn down to fit one message: ${JSON.stringify(three)}`)
    assert(!(await error()).includes('over 5 MB'), 'and the earlier error is gone')
    // More than a message takes: the rest is left out, and said.
    await p.page.eval(`window.__give('library', 9, new Blob([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))], { type: 'image/png' }), 'small.png')`)
    await settled(10)
    await p.page.waitFor("document.body.innerText.includes('2 photos were left out: a message takes 10 attachments')", 5000)
    assert.deepEqual(p.page.errors, [])
    await p.page.close()
  }
  {
    // A GIF cannot be resized without losing frames. A second selection can
    // also start before the first one has been read into the draft.
    const p = await open(browser, 390, 844, true, false)
    const give = (count: number, mb: number, type: string) => `{
      const t = new DataTransfer()
      for (let i = 0; i < ${count}; i++) t.items.add(new File([new Uint8Array(${mb * MB})], i + '.${type}', { type: 'image/${type}' }))
      const e = document.querySelector('.agt-composer input[data-attach=library]')
      e.files = t.files
      e.dispatchEvent(new Event('change', { bubbles: true }))
    }`
    const tooBig = "document.body.innerText.includes('too big together')"
    await p.page.eval(give(3, 4, 'gif'))
    await p.page.waitFor(tooBig, 10_000)
    assert.equal(await p.chips(), 0, 'oversize GIF batch stays out')
    await p.page.eval(give(2, 3, 'jpeg').repeat(2))
    await p.page.waitFor(attached(2), 15_000)
    await p.page.waitFor(tooBig, 10_000)
    assert.equal(await p.chips(), 2, 'only one concurrent batch fits')
    await p.page.close()
  }
  {
    // A tablet has the room for the row of pills, so its + is only for attaching: the sheet at once.
    const p = await open(browser, 1024, 768, true)
    await p.press("document.querySelector('button[aria-label=\"Attach files\"]')")
    await p.page.waitFor("document.querySelector('.ash-title')?.textContent === 'Attach'")
    assert.deepEqual(await p.rows(), [...DEVICE, '# In MvL OS', 'MvL Photos', 'Seafile', 'Give to a subagent…'], 'tablet')
    await p.shot('attach-tablet')
    await p.press(p.row('Camera'))
    assert.equal((await p.chooser()).capture, 'environment')
    await p.page.close()
  }
  {
    const p = await open(browser, 1280, 800, false)
    await p.press("document.querySelector('button[aria-label=\"Attach files\"]')")
    await p.page.waitFor("!!document.querySelector('.ctx-menu')")
    const menu = () => p.page.eval<string[]>("[...document.querySelectorAll('.ctx-item .ctx-label')].map((l) => l.firstChild.textContent)")
    assert.deepEqual(await menu(), ['From this computer…', 'From MvL Photos…', 'From Seafile…', 'Give to a subagent…'], 'a mouse keeps one short menu, with no camera')
    await p.shot('attach-desktop')
    await p.press("[...document.querySelectorAll('.ctx-item')].find((b) => b.textContent.includes('this computer'))")
    const { pick, ...got } = await p.chooser()
    assert.deepEqual(got, { mode: 'selectMultiple', from: 'files', accept: null, capture: null }, 'one click to any file on the computer')
    await pick([fixture])
    await p.page.waitFor(attached(1), 5000)
    await sleep(600)
    assert.equal((await p.draft())[0].source, 'This computer')
    await p.page.eval("document.querySelector('.agt-composer textarea').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 600, clientY: 400 }))")
    await p.page.waitFor("!!document.querySelector('.ctx-menu')")
    const field = await menu()
    for (const l of ['Attach from this computer…', 'Attach from MvL Photos…', 'Attach from Seafile…']) assert(field.includes(l), `the text field's menu: ${l} in ${field}`)
    assert.deepEqual(p.page.errors, [])
  }
  console.log('Attaching: the phone, tablet and mouse menus, the three device choosers, cancelling, and photos drawn down to fit passed')
} finally { await browser.close() }
