import { createHash } from 'node:crypto'
import { LIBRARY_HOSTS } from './artifactHeaders.ts'

// The page's side of the JavaScript console (README "Artifacts", Console): one inline script that the
// render route (server/artifactRender.ts) puts in front of a page's own scripts when the owner's
// viewer asks for it, in the bytes it answers with only. It tells the frame's parent, with
// postMessage, what the page logs and what goes wrong, and runs what is typed in the console's input
// line. src/data/artifactConsole.ts is the other end, and trusts none of it.
//
// Rules for the script: no line comments and every statement ended (its lines are joined into one, so
// the page's own line numbers stay right), nothing thrown out of it, and nothing the page can stumble
// over: the element removes itself, and there are no globals.

const SCRIPT = String.raw`
(() => {
  const D = document, W = window, P = W.parent;
  if (D.currentScript) D.currentScript.remove();
  if (P === W) return;
  try {
    const C = W.console, now = Date.now, clock = performance.now.bind(performance), later = W.setTimeout.bind(W);
    const gopd = Object.getOwnPropertyDescriptor, protoOf = Object.getPrototypeOf, own = Object.prototype.hasOwnProperty;
    const mapEntries = Map.prototype.entries, setValues = Set.prototype.values, attr = Element.prototype.getAttribute;
    const isoDate = Date.prototype.toISOString, regText = RegExp.prototype.toString;
    const E = W.Error, N = W.Node, json = JSON.stringify, FN = Function, EV = eval, AF = protoOf(async function () {}).constructor;

    let q = [], due = 0, last = -1e9, busy = false;
    let from = -1e9, logs = 0, errs = 0, ms = 0, chars = 0, cut = 0, cutErrs = 0, left = 0;
    const flush = () => {
      due = 0;
      if (cut) q.push({ k: 'more', n: cut, r: cutErrs });
      cut = cutErrs = 0;
      if (!q.length) return;
      const batch = q;
      q = [];
      last = clock();
      let text = json(batch);
      if (text.length > 1.5e6) text = json([{ k: 'more', n: batch.length, r: 0 }]);
      P.postMessage({ mvl: 'console', v: text }, '*');
    };
    const plan = () => {
      const t = clock();
      if (t - last > 100) flush();
      else if (!due || t - due > 300) {
        due = t;
        later(() => { try { flush(); } catch (_) {} }, 100);
      }
    };
    const room = (err) => {
      const t = clock();
      if (t - from > 1000) {
        from = t;
        logs = errs = ms = chars = 0;
      }
      return err ? errs++ < 50 && ms < 60 && chars < 3e5 : logs++ < 100 && ms < 30 && chars < 2e5;
    };
    const add = (err, make) => {
      if (busy) return;
      busy = true;
      try {
        if (room(err)) {
          const t = clock();
          let x;
          left = 20000;
          try { x = make(); } catch (_) { x = { l: err ? 'error' : 'log', p: [['x', '(could not be read)']] }; }
          x.t = now();
          q.push(x);
          ms += clock() - t;
        } else {
          cut++;
          if (err) cutErrs++;
        }
        plan();
      } catch (_) {}
      busy = false;
    };

    const clip = (s, n) => {
      const max = Math.max(0, Math.min(n, left));
      const r = s.length > max ? s.slice(0, max) + '…' : s;
      left -= r.length;
      chars += r.length;
      return r;
    };
    const nameOf = (v) => {
      for (let o = v, i = 0; o && i < 10; o = protoOf(o), i++) {
        const d = gopd(o, 'constructor');
        if (!d) continue;
        const n = typeof d.value === 'function' && gopd(d.value, 'name');
        return n && typeof n.value === 'string' && n.value ? n.value.slice(0, 80) : 'Object';
      }
      return 'Object';
    };
    const errText = (e) => {
      const n = typeof e.name === 'string' ? e.name : 'Error', m = typeof e.message === 'string' ? e.message : '';
      return m ? n + ': ' + m : n;
    };
    const stackOf = (e) => {
      try {
        let s = '';
        for (let i = 0; e instanceof E && i < 3; e = e.cause, i++) {
          const t = typeof e.stack === 'string' ? e.stack : '';
          s += (i ? '\nCaused by: ' + (t.indexOf(e.message) < 0 ? errText(e) + '\n' : '') : '') + t.slice(0, 4000);
        }
        return clip(s, 6000);
      } catch (_) { return ''; }
    };
    const places = (s) => {
      const r = [];
      for (const line of String(s).slice(0, 6000).split('\n')) {
        const m = /([^\s()@]+:\d+:\d+)\)?$/.exec(line.trim());
        if (m) r.push(m[1]);
      }
      return r;
    };
    const elText = (v) => {
      if (v.nodeType !== 1) return String(v.nodeName).toLowerCase();
      const id = attr.call(v, 'id'), cls = attr.call(v, 'class');
      return '<' + String(v.nodeName).toLowerCase() + (id ? '#' + id : '') + (cls ? '.' + cls.trim().replace(/\s+/g, '.') : '') + '>';
    };
    /* A value as plain data: leaves are [kind, text], objects and lists [kind, name, [[key, value]…], cut short]. */
    const ser = (value, top) => {
      let nodes = 300;
      const todo = [];
      const node = (v, first, depth, up) => {
        nodes--;
        const t = typeof v;
        if (t === 'string') return ['s', clip(v, first ? 5000 : 400)];
        if (t === 'number') return ['n', Object.is(v, -0) ? '-0' : String(v)];
        if (t === 'boolean') return ['n', String(v)];
        if (t === 'bigint') return ['n', clip(String(v), 400) + 'n'];
        if (t === 'undefined' || v === null) return ['u', String(v)];
        if (t === 'symbol') return ['f', clip(String(v), 200)];
        try {
          if (t === 'function') {
            const n = gopd(v, 'name');
            return ['f', 'ƒ ' + clip(n && typeof n.value === 'string' ? n.value : '', 80) + '()'];
          }
          if (v === W) return ['d', 'Window'];
          if (v instanceof E) return ['e', clip(errText(v), 2000)];
          if (N && v instanceof N) return ['d', clip(elText(v), 200)];
          if (v instanceof Date) return ['d', isNaN(v) ? 'Invalid Date' : isoDate.call(v)];
          if (v instanceof RegExp) return ['d', clip(regText.call(v), 400)];
          for (let c = up; c; c = c.up) if (c.v === v) return ['x', '(circular)'];
          const list = Array.isArray(v), view = ArrayBuffer.isView(v) && typeof v.length === 'number';
          const size = list || view ? v.length : v instanceof Map || v instanceof Set ? v.size : v instanceof ArrayBuffer ? v.byteLength : -1;
          const out = [list || view || v instanceof Set ? 'a' : 'o', nameOf(v) + (size < 0 ? '' : '(' + size + ')'), [], 0];
          if (depth >= 4 || nodes < 0 || left <= 0) out[3] = 1;
          else todo.push({ v, out, depth, up, size, list: list || view });
          return out;
        } catch (_) { return ['x', '(could not be read)']; }
      };
      const root = node(value, top, 0, null);
      for (let i = 0; i < todo.length; i++) {
        const { v, out, depth, up, size, list } = todo[i], items = out[2], chain = { v, up };
        const put = (k, x) => {
          if (items.length >= 50 || nodes <= 0 || left <= 0) return !(out[3] = 1);
          items.push([k, node(x, false, depth + 1, chain)]);
          return true;
        };
        const prop = (k) => {
          if (items.length >= 50 || nodes <= 0 || left <= 0) return !(out[3] = 1);
          const d = gopd(v, k);
          if (d && !own.call(d, 'value')) { nodes--; items.push([clip(String(k), 100), ['x', '(getter)']]); return true; }
          return d ? put(clip(String(k), 100), d.value) : list ? (items.push([String(k), ['x', 'empty']]), true) : true;
        };
        try {
          if (list) for (let j = 0; j < size && prop(j); j++);
          else if (v instanceof Map) {
            const it = mapEntries.call(v);
            for (let r = it.next(); !r.done && put(clip(typeof r.value[0] === 'object' && r.value[0] ? nameOf(r.value[0]) : String(r.value[0]), 100), r.value[1]); r = it.next());
          } else if (v instanceof Set) {
            const it = setValues.call(v);
            for (let r = it.next(), j = 0; !r.done && put(String(j++), r.value); r = it.next());
          } else if (!(v instanceof ArrayBuffer)) {
            let j = 0;
            for (const k in v) if (j++ > 500 || !prop(k)) { out[3] = 1; break; }
          }
        } catch (_) { items.push(['', ['x', '(could not be read)']]); }
      }
      return root;
    };
    /* What console.log(…) was given: %s and its kin filled in, %c dropped. */
    const parts = (a) => {
      const r = [], rest = [];
      let i = 0;
      if (typeof a[0] === 'string') {
        i = 1;
        const text = a[0].slice(0, 5001).replace(/%([sdifoOc%])/g, (m, c) => {
          if (c === '%') return '%';
          if (i >= a.length) return m;
          const v = a[i++], t = typeof v;
          if (c === 'c') return '';
          if (t === 'function' || (t === 'object' && v)) { rest.push(ser(v, false)); return ''; }
          return c === 'd' || c === 'i' ? String(t === 'symbol' ? NaN : parseInt(v, 10)) : c === 'f' ? String(t === 'symbol' ? NaN : parseFloat(v)) : String(v);
        });
        r.push(['s', clip(text, 5000)]);
      }
      for (const x of rest) r.push(x);
      for (let n = 0; i < a.length; i++, n++) {
        if (n >= 20) { r.push(['x', '(' + (a.length - i) + ' more)']); break; }
        r.push(ser(a[i], true));
      }
      return r;
    };

    for (const l of ['log', 'info', 'warn', 'error', 'debug']) {
      const f = C && C[l];
      if (typeof f !== 'function') continue;
      C[l] = new Proxy(f, {
        apply(target, self, a) {
          add(l === 'error', () => {
            const s = String(new E().stack || ''), x = { l, p: parts(a), at: places(s)[3] || '' };
            for (let i = 0; i < a.length && i < 5 && !x.s; i++) if (a[i] && typeof a[i] === 'object' && a[i] instanceof E) x.s = stackOf(a[i]);
            return x;
          });
          return Reflect.apply(target, self, a);
        },
      });
    }

    let blocked = '';
    W.addEventListener('error', (e) => {
      const el = e.target;
      if (el && el !== W && el.nodeName) add(true, () => {
        const href = el.src || el.href || el.currentSrc || '', url = String(href.baseVal || href);
        if (url && url === blocked) return { l: 'error', k: 'skip' };
        return { l: 'error', k: 'load', p: [['s', clip('Could not load <' + String(el.nodeName).toLowerCase() + '> ' + url, 2000)]] };
      });
      else if (typeof e.message === 'string') add(true, () => {
        const x = { l: 'error', k: 'error', p: [['s', clip(e.message || 'Error', 5000)]], at: e.lineno ? e.filename + ':' + e.lineno + ':' + e.colno : '' };
        if (e.error instanceof E) x.s = stackOf(e.error);
        else if (e.error && typeof e.error === 'object') x.p.push(ser(e.error, true));
        return x;
      });
    }, true);
    W.addEventListener('unhandledrejection', (e) => add(true, () => {
      const r = e.reason, err = r instanceof E, s = err ? stackOf(r) : '';
      return { l: 'error', k: 'error', p: [['s', 'Uncaught (in promise)'], err ? ['e', clip(errText(r), 5000)] : ser(r, true)], at: places(s)[0] || '', s };
    }), true);
    W.addEventListener('securitypolicyviolation', (e) => {
      if (e.disposition === 'report') return;
      add(true, () => {
        blocked = String(e.blockedURI);
        return { l: 'error', k: 'csp', p: [['s', clip('Blocked by the content security policy (' + (e.effectiveDirective || e.violatedDirective) + '): ' + blocked, 2000)]], at: e.sourceFile && e.lineNumber ? e.sourceFile + ':' + e.lineNumber + ':' + e.columnNumber : '' };
      });
    }, true);
    W.addEventListener('pagehide', () => { try { flush(); } catch (_) {} });

    /* The input line. Only the parent asks, and the page's own message listeners don't see it. */
    const say = (x) => { x.t = now(); q.push(x); flush(); };
    const compiled = (F, code) => { try { return new F(code); } catch (_) { return null; } };
    const tail = '\n//# sourceURL=console';
    const run = async (i, code) => {
      say({ k: 'ack', i });
      left = 20000;
      try {
        const bare = code.trim().replace(/;+$/, '');
        let r;
        if (/\bawait\b/.test(code)) {
          let f = compiled(AF, 'return (' + bare + '\n)' + tail);
          for (let at = bare.length, tries = 0; !f && tries < 40; tries++) {
            at = Math.max(bare.lastIndexOf(';', at - 1), bare.lastIndexOf('\n', at - 1));
            if (at < 0) break;
            f = compiled(AF, bare.slice(0, at) + '\n;return (' + bare.slice(at + 1) + '\n)' + tail);
          }
          r = await (f || new AF(code + tail)).call(W);
        } else r = EV((bare[0] === '{' && compiled(FN, 'return (' + bare + '\n)') ? '(' + bare + '\n)' : code) + tail);
        left = 20000;
        say({ k: 'result', i, l: 'log', p: [ser(r, false)] });
      } catch (err) {
        left = 20000;
        const known = err instanceof E;
        say({ k: 'result', i, l: 'error', p: [['s', 'Uncaught'], known ? ['e', clip(errText(err), 5000)] : ser(err, true)], s: known ? stackOf(err) : '' });
      }
    };
    W.addEventListener('message', (e) => {
      if (e.source !== P) return;
      const d = e.data;
      if (!d || d.mvl !== 'console' || d.op !== 'run' || typeof d.code !== 'string') return;
      e.stopImmediatePropagation();
      run(d.id, d.code).catch(() => {});
    }, true);

    /* A classic script of another origin only ever says "Script error.", and to a sandboxed page its
       own files are another origin. Asked for with CORS (these all allow it) they say everything. */
    if (D.readyState === 'loading') {
      const base = /^.*?\/a\/r\/[^/]+\//.exec(W.location.href), open = LIBS.concat(base ? base[0] : []);
      const seen = new MutationObserver((records) => {
        for (const r of records) for (const n of r.addedNodes) {
          if (n.nodeName !== 'SCRIPT' || !n.src || n.type === 'module' || attr.call(n, 'crossorigin') !== null) continue;
          if (open.some((o) => n.src.startsWith(o))) n.crossOrigin = 'anonymous';
        }
      });
      seen.observe(D, { childList: true, subtree: true });
      D.addEventListener('DOMContentLoaded', () => seen.disconnect(), { once: true });
    }

    say({ k: 'start', u: W.location.href });
  } catch (_) {}
})()`

/** The script element, on one line. */
export const CONSOLE_SCRIPT = `<script>${SCRIPT.trim()
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s*\n\s*/g, ' ')
  .replace('LIBS', () => JSON.stringify(LIBRARY_HOSTS.map((h) => `${h}/`)))}</script>`

const TAG = createHash('sha256').update(CONSOLE_SCRIPT).digest('hex').slice(0, 12)
/** The ETag of a page with the script in it: another body than the file's, and new when the script changes. */
export const consoleEtag = (hash: string) => `"${hash}-c${TAG}"`

const BOM = 'ï»¿'
/** What may come before a page's first own content: whitespace, comments, the doctype, <html> and, last, <head>. */
const AHEAD = /[\t\n\f\r ]+|<!--(?:-?>|[\s\S]*?--!?>)|<(?:!(?!--)|\?)[^>]*>|<html(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>|<head(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/iy

/**
 * Where the script goes: after the doctype (before it, the page would change to quirks mode), <html>
 * and <head>, whichever are there, and before anything else. Null for a page that isn't in UTF-8.
 */
export function consolePlace(page: Buffer): number | null {
  // One character per byte, so an index is an offset.
  const text = page.toString('latin1')
  if (/^(?:ÿþ|þÿ)/.test(text)) return null
  let at = text.startsWith(BOM) ? 3 : 0
  for (;;) {
    AHEAD.lastIndex = at
    const m = AHEAD.exec(text)
    if (!m) return at
    at = AHEAD.lastIndex
    if (/^<head/i.test(m[0])) return at
  }
}

/** The page with the script in it, its line numbers unchanged. */
export function withConsole(page: Buffer): Buffer {
  const at = consolePlace(page)
  return at === null ? page : Buffer.concat([page.subarray(0, at), Buffer.from(CONSOLE_SCRIPT), page.subarray(at)])
}
