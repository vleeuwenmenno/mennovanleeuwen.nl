// Checks visual blocks (src/data/visual/): `node scripts/visual-check.ts`. Good specs of every
// type read and normalise as expected (loose JSON included), bad ones give errors that name the
// field, the text version (terminal, shared pages) says what the picture shows, the layout keeps
// nodes apart, every example in the Agents prompt is itself a valid spec, and the scene kind's SVG
// sanitizer (svg.ts) lets no script, handler, outside reference or loading CSS through.

import { isNumberCell, isTotalLabel, parseLoose, parseVisual, visualBlockText, validateVisual, compareChange, compareStep, progressState, withUnit, sparkText, ratingText, type Visual, type VisualResult } from '../src/data/visual/spec.ts'
import { layered } from '../src/data/visual/layout.ts'
import { HUES, hueAt } from '../src/data/visual/hues.ts'
import { VISUAL_PROMPT } from '../src/data/visual/prompt.ts'
import { parseMarkdown } from '../src/data/markdown/parse.ts'
import { resolveColours, sanitizeSvg, serializeSvg, SCENE_LIMITS, SCENE_PALETTE, type ScenePalette } from '../src/data/visual/svg.ts'

let failed = 0
let passed = 0
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++
  else {
    failed++
    console.log(`FAIL ${name}${detail === undefined ? '' : `\n  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`)
  }
}
const good = (name: string, src: string): Visual[] => {
  const r = parseVisual(src)
  check(`${name}: reads`, r.ok, r.ok ? undefined : r.errors)
  return r.ok ? r.visuals : []
}
const bad = (name: string, src: string, path: string | RegExp, message?: RegExp): VisualResult => {
  const r = parseVisual(src)
  check(`${name}: is an error`, !r.ok, r.ok ? r.visuals : undefined)
  if (!r.ok) {
    const hit = r.errors.find((e) => (typeof path === 'string' ? e.path === path : path.test(e.path)) && (!message || message.test(e.message)))
    check(`${name}: names ${path}`, !!hit, r.errors)
  }
  return r
}

// --- loose JSON ----------------------------------------------------------------------------------
{
  const r = parseLoose(`{
    // a comment
    type: 'flow', /* another */
    edges: ["a -> b", "b -> c",],
    title: "x" "y": 2
  }`)
  check('loose: comments, single quotes, bare keys, trailing commas', r.ok && (r.value as { type: string }).type === 'flow', r)
  check('loose: a missing comma is forgiven', r.ok && (r.value as Record<string, unknown>).y === 2, r)
  const e = parseLoose('{\n  "type": "flow",\n  "edges": ["a -> b"\n')
  check('loose: an unclosed list says where', !e.ok && e.line === 4, e)
  const s = parseLoose('{"a": "no end\n}')
  check('loose: an unclosed string names line 1', !s.ok && s.line === 1 && /quote/.test(s.message), s)
  check('loose: bare words are strings, icon:slug included', (() => {
    const v = parseLoose('{type: grid, result: icon:stick}')
    return v.ok && (v.value as Record<string, string>).result === 'icon:stick'
  })())
  check('loose: __proto__ is ignored', (() => {
    const v = parseLoose('{"__proto__": {"x": 1}}')
    return v.ok && ({} as Record<string, unknown>).x === undefined && Object.getPrototypeOf(v.value) === Object.prototype
  })())
  const deep = parseLoose('['.repeat(60) + ']'.repeat(60))
  check('loose: deep nesting is refused, not a stack overflow', !deep.ok)
}

// --- flow --------------------------------------------------------------------------------------
{
  const [f] = good('flow', JSON.stringify({ type: 'flow', direction: 'LR', nodes: [{ id: 'a', label: 'Start', shape: 'round' }, { id: 'b', label: 'OK?', shape: 'diamond', group: 'g' }], edges: ['a -> b', { from: 'b', to: 'a', label: 'no' }, ['b', 'Done', 'yes']] }))
  if (f?.type === 'flow') {
    check('flow: direction LR is right', f.direction === 'right')
    check('flow: an edge to an unknown name makes the node', f.nodes.some((n) => n.id === 'Done' && n.label === 'Done'), f.nodes)
    check('flow: three edges, labels kept', f.edges.length === 3 && f.edges[1].label === 'no' && f.edges[2].label === 'yes', f.edges)
    check('flow: shapes', f.nodes[0].shape === 'round' && f.nodes[1].shape === 'diamond')
    check('flow: groups from nodes', f.groups.length === 1 && f.groups[0].id === 'g')
  }
  const [chain] = good('flow chain', '{"edges": ["icon:oak_log Log -> 4x Planks -> Stick: craft"]}')
  if (chain?.type === 'flow') {
    check('flow: type guessed from edges', chain.type === 'flow')
    check('flow: a chain is two edges, the label on the last', chain.edges.length === 2 && chain.edges[1].label === 'craft' && !chain.edges[0].label, chain.edges)
    check('flow: an icon in an edge end', chain.nodes[0].icon === 'oak_log' && chain.nodes[0].label === 'Log', chain.nodes[0])
    check('flow: a count in an edge end', chain.nodes[1].count === 4 && chain.nodes[1].label === 'Planks', chain.nodes[1])
  }
  const [byLabel] = good('flow by label', '{"type":"flow","nodes":[{"id":"x","label":"Mix"}],"edges":[{"source":"Mix","target":["Bake","Cool"]}]}')
  if (byLabel?.type === 'flow') check('flow: edges find nodes by label, source/target aliases, a list of targets', byLabel.edges.length === 2 && byLabel.edges[0].from === 'x', byLabel.edges)
  bad('flow without nodes', '{"type":"flow"}', 'nodes')
  bad('flow edge without to', '{"type":"flow","edges":[{"from":"a"}]}', 'edges[0].to')
  bad('flow edge as nonsense', '{"type":"flow","edges":["just words"]}', 'edges[0]')
  bad('flow nodes not a list', '{"type":"flow","nodes":3}', 'nodes')
  const many = { type: 'flow', edges: Array.from({ length: 400 }, (_, i) => `n${i} -> n${i + 1}`) }
  const r = validateVisual(many)
  check('flow: over the limits it draws the first ones, with a warning', r.ok && r.visuals[0].type === 'flow' && r.visuals[0].nodes.length <= 150 && r.warnings.length > 0, r.ok ? r.warnings : r.errors)
}

// --- grids -------------------------------------------------------------------------------------
{
  const [g] = good('grid pattern', '{"type":"grid","title":"Crafting table","pattern":["PP","PP"],"key":{"P":"icon:oak_planks Oak planks"},"via":"Crafting grid","result":"icon:crafting_table"}')
  if (g?.type === 'grid') {
    const one = g.grids[0]
    check('grid: 2×2 from a pattern', one.rows === 2 && one.cols === 2 && one.slots.every((s) => s?.icon === 'oak_planks' && s.label === 'Oak planks'), one)
    check('grid: result label from the slug', one.result[0]?.icon === 'crafting_table' && one.result[0].label === 'Crafting table', one.result)
    check('grid: the block title is not repeated on its only grid', g.title === 'Crafting table' && !one.title)
  }
  const [pick] = good('grid slots', '{"type":"grid","slots":[["icon:iron_ingot","icon:iron_ingot","icon:iron_ingot"],[null,"icon:stick",null],[".","icon:stick",""]],"result":{"label":"Iron pickaxe","icon":"iron_pickaxe","emoji":"⛏️"}}')
  if (pick?.type === 'grid') {
    const one = pick.grids[0]
    check('grid: null, "." and "" are empty slots', one.slots.filter((s) => s === null).length === 4, one.slots)
    check('grid: result emoji as fallback', one.result[0].emoji === '⛏️' && one.result[0].icon === 'iron_pickaxe')
  }
  const [chain] = good('grid chain', '{"type":"grid","grids":[{"slots":["Iron ore","Coal"],"cols":1,"via":"Furnace","result":"Iron ingot"},{"ingredients":["Flour","Water","Salt","Yeast"],"via":"Knead 10 min","result":"2x 🍞 Dough"}]}')
  if (chain?.type === 'grid') {
    check('grid: two grids in a chain', chain.grids.length === 2)
    check('grid: flat slots with cols', chain.grids[0].rows === 2 && chain.grids[0].cols === 1)
    check('grid: flat ingredients wrap at 3', chain.grids[1].cols === 3 && chain.grids[1].rows === 2)
    check('grid: a count and an emoji in a string', chain.grids[1].result[0].count === 2 && chain.grids[1].result[0].emoji === '🍞' && chain.grids[1].result[0].label === 'Dough', chain.grids[1].result)
  }
  bad('grid with nothing', '{"type":"grid"}', 'slots')
  bad('grid slots not a list', '{"type":"grid","slots":"PPP"}', 'slots')
  const r = parseVisual('{"type":"grid","pattern":["AB"],"key":{"A":"Apple"},"result":"Pie"}')
  check('grid: a letter missing from the key is a warning, not an error', r.ok && r.warnings.some((w) => w.path === 'key'), r)
}

// --- tree, timeline ------------------------------------------------------------------------------
{
  const [t] = good('tree', '{"type":"tree","root":{"label":"Animals","children":["Cats",{"label":"Dogs","children":[{"label":"Corgi","emoji":"🐕"}]}]}}')
  if (t?.type === 'tree') check('tree: nested children, string children', t.roots[0].children.length === 2 && t.roots[0].children[1].children[0].emoji === '🐕')
  good('tree guessed from children', '{"label":"Root","children":["a","b"]}')
  bad('tree without root', '{"type":"tree"}', 'root')
  const [tl] = good('timeline', '{"type":"timeline","events":[{"date":"1969","label":"Moon landing","note":"Apollo 11"},"Later"]}')
  if (tl?.type === 'timeline') check('timeline: date alias, string events', tl.events[0].when === '1969' && tl.events[1].label === 'Later')
  bad('timeline without events', '{"type":"timeline"}', 'events')
}

// --- charts --------------------------------------------------------------------------------------
{
  const [c] = good('chart data list', '{"type":"chart","chart":"bar","data":[{"label":"Mon","value":3},{"label":"Tue","value":"5.5 h"}],"unit":"h"}')
  if (c?.type === 'chart') check('chart: values from strings with units', c.series[0].values[1] === 5.5 && c.labels[1] === 'Tue', c)
  const [m] = good('chart series', '{"type":"chart","chart":"line","labels":["Q1","Q2","Q3"],"series":[{"name":"A","values":[1,2,3]},{"name":"B","values":[3,null,1]}]}')
  if (m?.type === 'chart') check('chart: two series, a gap kept as null', m.series.length === 2 && m.series[1].values[1] === null && m.chart === 'line')
  const [o] = good('chart data object', '{"type":"pie","data":{"Rent":900,"Food":300}}')
  if (o?.type === 'chart') check('chart: "type": "pie" is a pie chart', o.chart === 'pie' && o.labels.join() === 'Rent,Food')
  const [w] = good('chart wide rows', '{"type":"chart","data":[{"month":"Jan","apples":3,"pears":4},{"month":"Feb","apples":5,"pears":1}]}')
  if (w?.type === 'chart') check('chart: rows with several value fields are several series', w.series.length === 2 && w.series[0].name === 'apples', w.series)
  bad('chart without numbers', '{"type":"chart","data":[{"label":"x","value":"lots"}]}', 'data', /no numbers/)
  bad('chart without data', '{"type":"chart"}', 'series')
}

// --- progress ------------------------------------------------------------------------------------
{
  const [p] = good('progress', JSON.stringify({ type: 'progress', title: 'December budgets', unit: '€', items: [
    { label: 'Entertainment', value: 81.99, max: 125, icon: '🎬' },
    { label: 'Groceries', spent: '410', limit: '400' },
    { label: 'Savings', used: 60, goal: 250 },
  ] }))
  if (p?.type === 'progress') {
    check('progress: rows, icon emoji, value/max', p.items.length === 3 && p.items[0].value === 81.99 && p.items[0].max === 125 && p.items[0].emoji === '🎬', p.items[0])
    check('progress: value and max aliases', p.items[1].value === 410 && p.items[1].max === 400, p.items[1])
    check('progress: unit kept, total on by default for two or more rows', p.unit === '€' && p.total === true)
  }
  const [aliases] = good('progress aliases', '{"type":"budgets","unit":"GB","data":[{"label":"Photos","current":40,"target":100},{"label":"Docs","done":3,"budget":100}],"total":false}')
  if (aliases?.type === 'progress') check('progress: data, current/target/done/budget aliases, total:false', aliases.items.length === 2 && aliases.items[0].value === 40 && aliases.items[0].max === 100 && aliases.items[1].value === 3 && aliases.total === false, aliases)
  for (const t of ['meter', 'budget', 'gauge', 'goal', 'goals', 'quota'])
    check(`progress: type alias ${t}`, good(`alias ${t}`, JSON.stringify({ type: t, items: [{ label: 'x', value: 1, max: 2 }] }))[0]?.type === 'progress')
  check('progress: chart:"progress"', good('chart progress', '{"type":"chart","chart":"progress","items":[{"label":"x","value":1,"max":2}]}')[0]?.type === 'progress')
  const [pct] = good('progress percent', '{"type":"progress","items":[{"label":"Sleep","value":80},{"label":"Run","percent":30}]}')
  if (pct?.type === 'progress') check('progress: a missing max with value <= 100 becomes 100 and %', pct.unit === '%' && pct.items[0].max === 100 && pct.items[1].value === 30 && pct.total === false, pct)
  const [forced] = good('progress explicit total', '{"type":"progress","unit":"%","total":true,"items":[{"label":"a","value":10},{"label":"b","value":20}]}')
  check('progress: total:true is kept', forced?.type === 'progress' && forced.total === true)
  const r = parseVisual('{"type":"progress","items":[{"label":"Huge","value":300},{"label":"Okay","value":1,"max":2}]}')
  check('progress: a value without max is a warning and left out', r.ok && r.visuals[0].type === 'progress' && r.visuals[0].items.length === 1 && r.warnings.some((w) => w.path === 'items[0]'), r)
  bad('progress without items', '{"type":"progress","title":"x"}', 'items')
  bad('progress with no values', '{"type":"progress","items":[{"label":"x"}]}', 'items', /no rows/)
  const text = visualBlockText('{"type":"progress","title":"Budgets","unit":"€","items":[{"label":"Fun","value":81.99,"max":125},{"label":"Food","value":140,"max":125}],"total":false}')
  check('text: progress rows with bar, numbers and left/over', !!text && text[0] === 'Budgets' && text[1].includes('€81.99 / €125 · €43.01 left') && text[2].includes('€15 over'), text)
}

// --- heatmap -------------------------------------------------------------------------------------
{
  const [h] = good('heatmap', '{"type":"heatmap","title":"Spending by weekday","rows":["Groceries","Dining"],"columns":["Mon","Tue","Wed"],"values":[[12,0,30],[0,25,null]],"unit":"€"}')
  if (h?.type === 'heatmap') check('heatmap: rows, columns, values, null and unit', h.rows.length === 2 && h.columns.length === 3 && h.values[0][2] === 30 && h.values[1][2] === null && h.unit === '€' && h.scale === 'sequential', h)
  const [a] = good('heatmap aliases', '{"type":"heat_map","y":["A"],"x":["Mon","Tue"],"values":[["€12","0"]]}')
  if (a?.type === 'heatmap') check('heatmap: y/x aliases and numeric strings', a.rows.join() === 'A' && a.columns.join() === 'Mon,Tue' && a.values[0][0] === 12 && a.values[0][1] === 0, a)
  const [ym] = good('heatmap yLabels xLabels', '{"type":"heat","yLabels":["A","B"],"xLabels":["Mon","Tue"],"values":[[1,2],[3,4]]}')
  if (ym?.type === 'heatmap') check('heatmap: yLabels/xLabels and the "heat" alias', ym.rows.join() === 'A,B' && ym.columns.join() === 'Mon,Tue', ym)
  const [obj] = good('heatmap object of objects', '{"type":"matrixmap","rows":["Groceries","Dining"],"columns":["Mon","Tue"],"values":{"Groceries":{"Mon":12,"Tue":0},"Dining":{"Mon":0,"Tue":25}}}')
  if (obj?.type === 'heatmap') check('heatmap: object of objects', obj.values[0].join() === '12,0' && obj.values[1].join() === '0,25', obj)
  const [tri] = good('heatmap triples', '{"type":"intensity","values":[{"row":"Groceries","column":"Mon","value":12},{"row":"Dining","column":"Tue","value":"25"}]}')
  if (tri?.type === 'heatmap') check('heatmap: triples make rows and columns', tri.rows.join() === 'Groceries,Dining' && tri.columns.join() === 'Mon,Tue' && tri.values[0][1] === null && tri.values[1][1] === 25, tri)
  const [dv] = good('heatmap diverging', '{"type":"heatmap","rows":["A"],"columns":["Mon","Tue"],"values":[[-5,10]],"scale":"diverging","mid":0}')
  if (dv?.type === 'heatmap') check('heatmap: diverging with mid', dv.scale === 'diverging' && dv.mid === 0, dv)
  const [dvm] = good('heatmap diverging mid', '{"type":"heatmap","rows":["A"],"columns":["Mon"],"values":[[3]],"scale":"diverging","mid":"mid"}')
  if (dvm?.type === 'heatmap') check('heatmap: mid "mid" centres on the range', dvm.mid === 3, dvm)
  const [lim] = good('heatmap no labels', '{"type":"heatmap","values":[[1,2],[3,4]]}')
  if (lim?.type === 'heatmap') check('heatmap: labels are made when missing', lim.rows.length === 2 && lim.columns.length === 2, lim)
  const [badCell] = good('heatmap non-numbers', '{"type":"heatmap","rows":["A"],"columns":["Mon","Tue"],"values":[["1","lots"]]}')
  const badCellRes = parseVisual('{"type":"heatmap","rows":["A"],"columns":["Mon","Tue"],"values":[["1","lots"]]}')
  check('heatmap: a non-number is a warning and left empty', badCell?.type === 'heatmap' && badCell.values[0][1] === null && badCellRes.warnings.some((w) => w.path === 'values'), badCellRes.warnings)
  const text = visualBlockText('{"type":"heatmap","rows":["Groceries","Dining"],"columns":["Mon","Tue"],"values":[[12,null],[0,25]],"unit":"€"}')
  check('heatmap: text fallback is a table of numbers', JSON.stringify(text) === JSON.stringify([' | Mon | Tue', 'Groceries | €12 | –', 'Dining | €0 | €25']), text)
  bad('heatmap without values', '{"type":"heatmap","rows":["A"],"columns":["Mon"]}', 'values')
  bad('heatmap without numbers', '{"type":"heatmap","rows":["A"],"columns":["Mon"],"values":[["no"]]}', 'values', /no numbers/)
}

// --- cards, table, several, errors ----------------------------------------------------------------
{
  const [c] = good('cards', '{"type":"cards","cards":[{"label":"Iron","icon":"iron_ingot","text":"Smelt ore","value":"x3","tags":["metal"]},"🍎 Apple"]}')
  if (c?.type === 'cards') check('cards: fields and a string card', c.cards[0].value === 'x3' && c.cards[0].tags[0] === 'metal' && c.cards[1].emoji === '🍎')
  const [t] = good('table', '{"type":"table","columns":["Item","Use"],"rows":[["icon:stick Stick","Tools"],[12, null]]}')
  if (t?.type === 'table') check('table: icon cells, numbers, empty cells', t.rows[0][0]?.icon === 'stick' && t.rows[1][0]?.label === '12' && t.rows[1][1] === null)
  const [o] = good('table of objects', '{"type":"table","rows":[{"name":"a","n":1},{"name":"b","n":2}]}')
  if (o?.type === 'table') check('table: object rows make the columns', o.columns.join() === 'name,n' && o.rows[1][1]?.label === '2')
  const several = good('several in a list', '[{"type":"flow","edges":["a -> b"]},{"type":"cards","cards":["x"]}]')
  check('several: two visuals', several.length === 2)
  check('several: {"visuals": [...]}', good('several in visuals', '{"visuals":[{"type":"cards","cards":["x"]}]}').length === 1)
  bad('unknown type', '{"type":"sankey","nodes":["a"]}', 'type', /Unknown type "sankey"/)
  bad('no type at all', '{"hello":1}', 'type', /Missing/)
  bad('not an object', '"flow"', '(spec)')
  bad('empty', '   ', '(spec)', /empty/)
  bad('json error', '{"type": "flow", "edges": [}', /^line 1, column \d+$/)
  bad('error in the second of several', '[{"type":"cards","cards":["x"]},{"type":"flow","edges":[{"from":"a"}]}]', '[1].edges[0].to')
  check('aliases: "kind": "flowchart"', good('kind alias', '{"kind":"flowchart","links":[["a","b"]]}')[0]?.type === 'flow')
}

// --- table sparklines -----------------------------------------------------------------------------
{
  const src = JSON.stringify({ type: 'table', title: 'Sales', columns: ['Month', 'Trend', 'Note'], rows: [
    ['Jan', 'spark:1,4,2,6 €380', 'ok'],
    ['Feb', 'spark: 1, 4, 2, 6', null],
    ['Mar', { spark: [1, 4, 2, 6], label: 'Sales' }, 'x'],
    ['Apr', { spark: '1, 4, 2', text: 'near miss' }, 'y'],
  ] })
  const [t] = good('table sparklines', src)
  if (t?.type === 'table') {
    check('spark: string cell has numbers and trailing label', t.rows[0][1]?.spark?.join() === '1,4,2,6' && t.rows[0][1]?.label === '€380', t.rows[0][1])
    check('spark: spaces after commas are accepted', t.rows[1][1]?.spark?.join() === '1,4,2,6' && t.rows[1][1]?.label === '', t.rows[1][1])
    check('spark: object cell with array and label', t.rows[2][1]?.spark?.join() === '1,4,2,6' && t.rows[2][1]?.label === 'Sales', t.rows[2][1])
    check('spark: near-miss object string form and text label', t.rows[3][1]?.spark?.join() === '1,4,2' && t.rows[3][1]?.label === 'near miss', t.rows[3][1])
  }
  const near = parseVisual('{"type":"table","columns":["A"],"rows":[[{"spark":[1,4,2]}],[{"sparkline":"2 3 4","label":"x"}],[{"spark":[5,6],"name":"n"}]]}')
  check('spark: near-miss aliases read without warnings', near.ok && near.visuals[0].type === 'table' && near.visuals[0].rows[0][0]?.spark?.join() === '1,4,2' && near.visuals[0].rows[1][0]?.spark?.join() === '2,3,4' && near.visuals[0].rows[2][0]?.label === 'n' && near.warnings.length === 0, near.ok ? near.warnings : near)
  const badNum = parseVisual('{"type":"table","columns":["A","B"],"rows":[["spark:1,x,3","spark:5"]]}')
  check('spark: invalid numbers warn and the cell stays text', badNum.ok && badNum.visuals[0].type === 'table' && !badNum.visuals[0].rows[0][0]?.spark && badNum.visuals[0].rows[0][0]?.label === 'spark:1,x,3' && badNum.visuals[0].rows[0][1]?.label === 'spark:5' && badNum.warnings.some((w) => w.path === 'rows[0][0].spark') && badNum.warnings.some((w) => w.path === 'rows[0][1].spark'), badNum.ok ? badNum.warnings : badNum)
  const badObj = parseVisual('{"type":"table","columns":["A"],"rows":[[{"spark":[1,"x",3],"label":"Bad"}]]}')
  check('spark: invalid object numbers warn and show the label', badObj.ok && badObj.visuals[0].type === 'table' && !badObj.visuals[0].rows[0][0]?.spark && badObj.visuals[0].rows[0][0]?.label === 'Bad' && badObj.warnings.some((w) => w.path === 'rows[0][0].spark'), badObj.ok ? badObj.warnings : badObj)
  const many = parseVisual(JSON.stringify({ type: 'table', columns: ['A'], rows: [['spark:' + Array.from({ length: 30 }, (_, i) => i).join(',')]] }))
  check('spark: over the point limit warns and cuts', many.ok && many.visuals[0].type === 'table' && many.visuals[0].rows[0][0]?.spark?.length === 24 && many.warnings.some((w) => /spark/.test(w.path)), many.ok ? many.warnings : many)
  check('spark: text fallback uses block bars then the label', sparkText([1, 4, 2, 6]) === '▁▅▂█' && JSON.stringify(visualBlockText('{"type":"table","columns":["Month","Trend"],"rows":[["Jan","spark:1,4,2,6 €380"],["Feb","plain"]]}')) === JSON.stringify(['Month | Trend', 'Jan | ▁▅▂█ €380', 'Feb | plain']), visualBlockText('{"type":"table","columns":["Month","Trend"],"rows":[["Jan","spark:1,4,2,6 €380"],["Feb","plain"]]}'))
  check('prompt: mentions spark table cells', VISUAL_PROMPT.includes('"spark:1,4,2,6"'))
}

// --- ratings on list rows and cards ---------------------------------------------------------------
{
  const src = JSON.stringify({ type: 'list', items: [
    { title: 'Phone', rating: 4.5 },
    { title: 'Laptop', rating: { value: 8, max: 10 } },
    { title: 'Mouse', rating: '4/5' },
    { title: 'Keyboard', rating: '8/10' },
    { title: 'Near miss', stars: '3', rating: undefined },
  ] })
  const [l] = good('list ratings', src)
  if (l?.type === 'list') {
    check('rating: number defaults to out of 5', l.items[0].rating?.value === 4.5 && l.items[0].rating?.max === 5, l.items[0].rating)
    check('rating: object value and max', l.items[1].rating?.value === 8 && l.items[1].rating?.max === 10, l.items[1].rating)
    check('rating: "4/5" string', l.items[2].rating?.value === 4 && l.items[2].rating?.max === 5, l.items[2].rating)
    check('rating: "8/10" string', l.items[3].rating?.value === 8 && l.items[3].rating?.max === 10, l.items[3].rating)
    check('rating: stars near-miss alias', l.items[4].rating?.value === 3 && l.items[4].rating?.max === 5, l.items[4].rating)
  }
  const cardRes = parseVisual(JSON.stringify({ type: 'cards', cards: [
    { label: 'A', rating: 4.5 },
    { label: 'B', rating: { score: '8', outOf: 10 } },
    { label: 'C', rating: '7 out of 10' },
    { label: 'D', rating: '4.5 stars' },
  ] }))
  check('rating: cards accept number, object aliases and loose strings', cardRes.ok && cardRes.visuals[0].type === 'cards' && cardRes.visuals[0].cards[0].rating?.value === 4.5 && cardRes.visuals[0].cards[1].rating?.value === 8 && cardRes.visuals[0].cards[1].rating?.max === 10 && cardRes.visuals[0].cards[2].rating?.value === 7 && cardRes.visuals[0].cards[2].rating?.max === 10 && cardRes.visuals[0].cards[3].rating?.value === 4.5 && cardRes.warnings.length === 0, cardRes.ok ? cardRes : cardRes.warnings)
  const clamp = parseVisual(JSON.stringify({ type: 'list', items: [
    { title: 'High', rating: 7 },
    { title: 'Low', rating: -1 },
    { title: 'Over', rating: { value: 12, max: 10 } },
  ] }))
  check('rating: out-of-range values clamp with a warning', clamp.ok && clamp.visuals[0].type === 'list' && clamp.visuals[0].items[0].rating?.value === 5 && clamp.visuals[0].items[1].rating?.value === 0 && clamp.visuals[0].items[2].rating?.value === 10 && clamp.warnings.filter((w) => /rating/.test(w.path)).length === 3, clamp.ok ? clamp.warnings : clamp)
  const bad = parseVisual(JSON.stringify({ type: 'cards', cards: [
    { label: 'Bad', rating: 'great' },
    { label: 'Zero max', rating: { value: 4, max: 0 } },
  ] }))
  check('rating: unreadable and zero-max ratings warn and are left out', bad.ok && bad.visuals[0].type === 'cards' && !bad.visuals[0].cards[0].rating && !bad.visuals[0].cards[1].rating && bad.warnings.some((w) => w.path === 'cards[0].rating') && bad.warnings.some((w) => w.path === 'cards[1].rating'), bad.ok ? bad.warnings : bad)
  check('rating: text fallback', ratingText({ value: 4.5, max: 5 }) === '★★★★½ 4.5/5' && ratingText({ value: 8, max: 10 }) === '8/10', [ratingText({ value: 4.5, max: 5 }), ratingText({ value: 8, max: 10 })])
  const cardText = visualBlockText('{"type":"cards","cards":[{"label":"Iron","rating":4.5},{"label":"Gold","rating":{"value":8,"max":10}}]}')
  check('rating: cards text version includes it', JSON.stringify(cardText) === JSON.stringify(['• Iron ★★★★½ 4.5/5', '• Gold 8/10']), cardText)
  const listText = visualBlockText('{"type":"list","items":[{"title":"Phone","rating":"4/5"}]}')
  check('rating: list text version includes it', listText?.join('\n') === '1. Phone ★★★★ 4/5', listText)
  check('prompt: mentions item rating', VISUAL_PROMPT.includes('"rating":4.5'))
}

// --- timeline: you are here -----------------------------------------------------------------------
{
  const [t] = good('timeline current event', JSON.stringify({ type: 'timeline', events: [
    { label: 'Ordered' }, { label: 'Shipped', current: true }, { label: 'Delivered' },
  ] }))
  if (t?.type === 'timeline') {
    check('timeline: event current:true marks it, earlier done, later upcoming', t.events[1].current === true && t.events[0].done === true && !t.events[0].current && !t.events[2].done && !t.events[2].current, t.events)
  }
  const [byIndex] = good('timeline current index', JSON.stringify({ type: 'timeline', events: ['Ordered', 'Shipped', 'Out for delivery', 'Delivered'], current: 2 }))
  if (byIndex?.type === 'timeline') check('timeline: current index (0-based) marks that event and the earlier ones done', byIndex.events[2].current === true && byIndex.events[0].done === true && byIndex.events[1].done === true && !byIndex.events[3].done && !byIndex.events[3].current, byIndex.events)
  const [byLabel] = good('timeline current label', JSON.stringify({ type: 'timeline', events: ['Ordered', 'Shipped', 'Delivered'], current: 'shipped' }))
  check('timeline: current label matches an event case-insensitively', byLabel?.type === 'timeline' && byLabel.events[1].current === true && byLabel.events[0].done === true, byLabel)
  const [byStringIndex] = good('timeline current string index', '{"type":"timeline","events":["a","b","c"],"current":"1"}')
  check('timeline: current as a numeric string is an index', byStringIndex?.type === 'timeline' && byStringIndex.events[1].current === true, byStringIndex)
  const [doneEvent] = good('timeline done event', '{"type":"timeline","events":[{"label":"Done","done":true},{"label":"Open"}]}')
  check('timeline: done:true without a current marker', doneEvent?.type === 'timeline' && doneEvent.events[0].done === true && !doneEvent.events[1].done && !doneEvent.events[1].current, doneEvent)
  const [doneAfter] = good('timeline done after current', JSON.stringify({ type: 'timeline', events: [{ label: 'A' }, { label: 'B', current: true }, { label: 'C', done: true }, { label: 'D' }] }))
  if (doneAfter?.type === 'timeline') check('timeline: an explicit done after current stays done, later neutral', doneAfter.events[2].done === true && !doneAfter.events[3].done && !doneAfter.events[3].current, doneAfter.events)
  const multi = parseVisual(JSON.stringify({ type: 'timeline', events: [{ label: 'A' }, { label: 'B', current: true }, { label: 'C', current: true }] }))
  check('timeline: several current events warn and the first wins', multi.ok && multi.visuals[0].type === 'timeline' && multi.visuals[0].events[1].current === true && !multi.visuals[0].events[2].current && multi.warnings.some((w) => /current/.test(w.path)), multi.ok ? multi.warnings : multi)
  const badRef = parseVisual(JSON.stringify({ type: 'timeline', events: ['A', 'B'], current: 'Nope' }))
  check('timeline: an unknown current label warns and is ignored', badRef.ok && badRef.visuals[0].type === 'timeline' && !badRef.visuals[0].events.some((e) => e.current) && badRef.warnings.some((w) => w.path === 'current'), badRef.ok ? badRef.warnings : badRef)
  const badIdx = parseVisual(JSON.stringify({ type: 'timeline', events: ['A', 'B'], current: 9 }))
  check('timeline: an out-of-range current index warns and is ignored', badIdx.ok && badIdx.warnings.some((w) => w.path === 'current'), badIdx.ok ? badIdx.warnings : badIdx)
  const badFlag = parseVisual(JSON.stringify({ type: 'timeline', events: [{ label: 'A', current: 'maybe' }] }))
  check('timeline: an unreadable current flag warns', badFlag.ok && badFlag.warnings.some((w) => w.path === 'events[0].current'), badFlag.ok ? badFlag.warnings : badFlag)
  const text = visualBlockText('{"type":"timeline","events":[{"label":"Ordered"},{"label":"Shipped","current":true},{"label":"Delivered"}]}')
  check('timeline: text fallback uses ✓, ▶ (now) and ○', JSON.stringify(text) === JSON.stringify(['✓ Ordered', '▶ Shipped (now)', '○ Delivered']), text)
  const plainText = visualBlockText('{"type":"timeline","events":[{"when":"1969","label":"Moon landing"}]}')
  check('timeline: text fallback unchanged without markers', JSON.stringify(plainText) === JSON.stringify(['1969 · Moon landing']), plainText)
  check('prompt: timeline example marks current', VISUAL_PROMPT.includes('"current":true'))
}

// --- list, and found pictures (image:<id>) --------------------------------------------------------
{
  const ID = 'w0123456789abcdef01234567'
  const [l] = good('list', JSON.stringify({ type: 'list', title: 'JP', items: [
    { image: `image:${ID}`, title: 'Calbee Jagabee うすしお味', text: 'Potato sticks', fields: { Quantity: 'Lots!', Where: 'Konbini' }, note: 'Big bags' },
    { image: '🍵', name: 'Matcha', fields: [['Quantity', 2]], checked: true, price: '¥980' },
    { icon: 'iron_ingot', title: 'Iron', fields: [{ label: 'Use', value: 'Tools' }, 'Where: Mines'] },
    'icon:stick Stick',
    {},
  ] }))
  if (l?.type === 'list') {
    check('list: numbered by default, the empty item left out', l.numbered && l.items.length === 4, l.items.length)
    check('list: a found picture, the title as written, text, fields, note', l.items[0].picture?.image === ID && l.items[0].title === 'Calbee Jagabee うすしお味' && l.items[0].text === 'Potato sticks' && l.items[0].fields.map((f) => f.join('=')).join() === 'Quantity=Lots!,Where=Konbini' && l.items[0].note === 'Big bags', l.items[0])
    check('list: an emoji picture, name as title, pairs, checked, price as a field', l.items[1].picture?.emoji === '🍵' && l.items[1].title === 'Matcha' && l.items[1].checked === true && l.items[1].fields.map((f) => f.join('=')).join() === 'Quantity=2,Price=¥980', l.items[1])
    check('list: icon pictures, {label, value} and "Label: value" fields', l.items[2].picture?.icon === 'iron_ingot' && l.items[2].fields.map((f) => f.join('=')).join() === 'Use=Tools,Where=Mines', l.items[2])
    check('list: a string item', l.items[3].title === 'Stick' && l.items[3].picture?.icon === 'stick', l.items[3])
  }
  const lt = visualBlockText(JSON.stringify({ type: 'list', items: [{ image: `image:${ID}`, title: 'Jagabee', text: 'Sticks', fields: { Quantity: 'Lots!' }, note: 'Big', checked: false }] }))
  check('list: text version', lt?.join('\n') === '0 of 1 done\n1. [ ] Jagabee\n   Sticks\n   Quantity: Lots!\n   Note: Big', lt)
  check('list: "numbered": false', good('unnumbered', '{"type":"list","numbered":false,"items":["a"]}')[0]?.type === 'list' && visualBlockText('{"type":"list","numbered":false,"items":["a"]}')?.[0] === '• a')
  check('list: guessed from items, and "shopping_list" is a list', good('list guessed', '{"items":[{"title":"a"}]}')[0]?.type === 'list' && good('list alias', '{"type":"shopping_list","items":["a"]}')[0]?.type === 'list')
  check('list: the old "list" written with cards still reads', (() => {
    const [x] = good('list with cards', '{"type":"list","cards":[{"label":"Iron","text":"Smelt"}]}')
    return x?.type === 'list' && x.items[0].title === 'Iron' && x.items[0].text === 'Smelt'
  })())
  bad('list without items', '{"type":"list","title":"x"}', 'items')
  bad('list of empty items', '{"type":"list","items":[{}]}', 'items', /no items/)

  // Checklists: aliases force checkboxes, groups, hidden done, and the text version's count line.
  for (const alias of ['checklist', 'todo', 'todos', 'packing', 'tasks']) {
    const [x] = good(`list alias ${alias}`, JSON.stringify({ type: alias, items: ['Milk', { title: 'Eggs', checked: true }] }))
    check(`list alias ${alias}: every item has a checkbox`, x?.type === 'list' && x.items[0].checked === false && x.items[1].checked === true, x)
  }
  const [plainList] = good('plain list keeps no checkboxes', '{"type":"list","items":["a",{"title":"b"}]}')
  check('list: plain list items have no checkbox', plainList?.type === 'list' && plainList.items.every((it) => it.checked === undefined), plainList)
  const [grouped] = good('checklist item groups', JSON.stringify({ type: 'checklist', items: [{ title: 'Socks', group: 'Clothes', checked: true }, { title: 'Passport' }, { title: 'Shirt', group: 'Clothes' }, { title: 'Charger', group: 'Tech', checked: false }] }))
  if (grouped?.type === 'list') {
    check('checklist: items with a group stay together in first-seen order', grouped.items.map((it) => it.title).join() === 'Socks,Shirt,Passport,Charger', grouped.items)
    check('checklist: group kept on the row', grouped.items[0].group === 'Clothes' && grouped.items[2].group === undefined, grouped.items)
    check('checklist: items without checked become unchecked', grouped.items[2].checked === false && grouped.items[0].checked === true)
  }
  const [groupSpec] = good('checklist groups shape', JSON.stringify({ type: 'packing', title: 'Trip', hideDone: true, groups: [{ title: 'Clothes', items: ['Socks', { title: 'Shirt', checked: true }] }, { title: 'Tech', items: [{ title: 'Charger', done: 'no' }] }] }))
  if (groupSpec?.type === 'list') {
    check('checklist: groups:[{title, items}] flattens with group headings', groupSpec.items.map((it) => `${it.group}:${it.title}:${it.checked}`).join('|') === 'Clothes:Socks:false|Clothes:Shirt:true|Tech:Charger:false', groupSpec.items)
    check('checklist: hideDone is read', groupSpec.hideDone === true)
  }
  const guessed = good('list guessed from groups', '{"groups":[{"title":"A","items":["x"]}]}')
  check('list: type guessed from groups, rows grouped', guessed[0]?.type === 'list' && guessed[0].items[0].title === 'x', guessed)
  const [near] = good('checklist near-miss shapes', '{"type":"list","checkboxes":true,"items":[{"title":"a","done":"yes"},{"title":"b","bought":"no"}]}')
  check('checklist: loose yes/no and checkboxes:true are accepted', near?.type === 'list' && near.items[0].checked === true && near.items[1].checked === false, near)
  const warnNear = parseVisual('{"type":"list","items":[{"title":"a","checked":"maybe"}]}')
  check('checklist: an unreadable checked value warns and is not done', warnNear.ok && warnNear.warnings.some((w) => w.path === 'items[0].checked') && warnNear.visuals[0].type === 'list' && warnNear.visuals[0].items[0].checked === false, warnNear)
  const checklistText = visualBlockText(JSON.stringify({ type: 'checklist', groups: [{ title: 'Clothes', items: [{ title: 'Socks', checked: true }, { title: 'Shirt' }] }, { title: 'Tech', items: [{ title: 'Charger', checked: false }] }] }))
  check('checklist: text version has the count line, group counts, [x] and [ ]', checklistText?.join('\n') === '1 of 3 done\nClothes (1/2)\n1. [x] Socks\n2. [ ] Shirt\nTech (0/1)\n3. [ ] Charger', checklistText)
  // image:<id> wherever icon:<slug> goes.
  const [cards] = good('cards with a found picture', `{"type":"cards","cards":[{"label":"Jagabee","image":"image:${ID}","icon":"chips"}]}`)
  check('cards: image:<id> beside an icon keeps both (the icon is the fallback)', cards?.type === 'cards' && cards.cards[0].image === ID && cards.cards[0].icon === 'chips', cards)
  const [tab] = good('table with a found picture', `{"type":"table","columns":["Item"],"rows":[["image:${ID} Jagabee"]]}`)
  check('table: "image:<id> Label" cells', tab?.type === 'table' && tab.rows[0][0]?.image === ID && tab.rows[0][0]?.label === 'Jagabee', tab)
  const [grid] = good('grid with a found picture', `{"type":"grid","slots":["image:${ID}"],"result":"Chips"}`)
  check('grid: image:<id> slots', grid?.type === 'grid' && grid.grids[0].slots[0]?.image === ID)
  const [bogus] = good('a bad image id is no picture', '{"type":"list","items":[{"image":"image:../../x","title":"x"},{"image":"image:<id>","title":"y"}]}')
  check('list: an image id outside [A-Za-z0-9_-]{6,64} is ignored', bogus?.type === 'list' && !bogus.items[0].picture && !bogus.items[1].picture, bogus)
}

// --- stats (KPI tiles) --------------------------------------------------------------------------
{
  const [s] = good('stats', JSON.stringify({ type: 'stats', title: 'December', stats: [
    { label: 'Spent', value: '€192.27', change: '+12%', good: 'down', trend: [120, 150, 192], note: 'vs November' },
    { label: 'Left', value: 1128, prefix: '€' },
    { label: 'Days to go', value: 14, unit: 'days' },
    { label: 'Savings rate', value: 12.5, unit: '%', change: -3 },
  ] }))
  if (s?.type === 'stats') {
    check('stats: title and four tiles', s.title === 'December' && s.stats.length === 4, s)
    check('stats: string value, change text, direction and good', s.stats[0].value === '€192.27' && s.stats[0].change === '12%' && s.stats[0].dir === 'up' && s.stats[0].good === 'down', s.stats[0])
    check('stats: trend and note kept', s.stats[0].trend?.join() === '120,150,192' && s.stats[0].note === 'vs November', s.stats[0])
    check('stats: a number with prefix or unit', s.stats[1].value === '€1,128' && s.stats[2].value === '14 days' && s.stats[3].value === '12.5%', [s.stats[1], s.stats[2], s.stats[3]])
    check('stats: good defaults to up; a negative change goes down', s.stats[1].good === 'up' && s.stats[3].dir === 'down' && s.stats[3].change === '3%', s.stats[3])
  }
  const [m] = good('stats map', '{"type":"kpi","metrics":{"Spent":"€192","Left":"€1,128","Days":14}}')
  if (m?.type === 'stats') check('stats: alias type, metrics field, an object map', m.stats.length === 3 && m.stats[0].label === 'Spent' && m.stats[0].value === '€192' && m.stats[2].value === '14', m.stats)
  const [t] = good('stats aliases', '{"type":"summary","tiles":[{"name":"Spent","value":192,"prefix":"€","delta":12.5,"invert":true,"spark":["1","4",9],"subtitle":"vs last month"},"Saved: €30"]}')
  if (t?.type === 'stats') {
    check('stats: tiles alias, name/value/prefix/delta/invert/spark/note', t.stats[0].label === 'Spent' && t.stats[0].value === '€192' && t.stats[0].change === '12.5%' && t.stats[0].dir === 'up' && t.stats[0].good === 'down' && t.stats[0].trend?.join() === '1,4,9' && t.stats[0].note === 'vs last month', t.stats[0])
    check('stats: a "Label: value" string tile', t.stats[1].label === 'Saved' && t.stats[1].value === '€30', t.stats[1])
  }
  check('stats: type guessed from metrics', good('stats guessed', '{"metrics":[{"label":"A","value":1}]}')[0]?.type === 'stats')
  check('stats: "stat"/"numbers"/"kpis" aliases', good('stat alias', '{"type":"stat","stats":[{"label":"A","value":1}]}')[0]?.type === 'stats' && good('numbers alias', '{"type":"numbers","data":[{"label":"A","value":1}]}')[0]?.type === 'stats' && good('kpis alias', '{"type":"kpis","items":[{"label":"A","value":1}]}')[0]?.type === 'stats')
  const w = parseVisual('{"type":"stats","stats":[{"label":"A","value":1,"trend":[5],"change":true,"good":"sideways"},{"label":"B","value":"2","trend":["x",2,3]}]}')
  check('stats: bad trend, change and good are warnings, not errors', w.ok && w.warnings.some((x) => x.path === 'stats[0].trend') && w.warnings.some((x) => x.path === 'stats[0].change') && w.warnings.some((x) => x.path === 'stats[0].good') && w.warnings.some((x) => x.path === 'stats[1].trend'), w.ok ? w.warnings : w)
  const empty = parseVisual('{"type":"stats","stats":[{"label":"A","value":"1"},{}]}')
  check('stats: an empty tile is a warning, not an error', empty.ok && empty.warnings.some((x) => x.path === 'stats[1]'), empty.ok ? empty.warnings : empty)
  bad('stats without stats', '{"type":"stats","title":"x"}', 'stats')
  bad('stats not a list or map', '{"type":"stats","stats":"€192"}', 'stats')
  bad('stats with only empty tiles', '{"type":"stats","stats":[{}]}', 'stats', /tile/i)
  const many = validateVisual({ type: 'stats', stats: Array.from({ length: 20 }, (_, i) => ({ label: `S${i}`, value: i })) })
  check('stats: over the tile limit it draws the first 12, with a warning', many.ok && many.visuals[0].type === 'stats' && many.visuals[0].stats.length === 12 && many.warnings.some((x) => x.path === 'stats'), many.ok ? many.warnings : many.errors)
  const txt = visualBlockText('{"type":"stats","title":"December","stats":[{"label":"Spent","value":"€192.27","change":"+12%","good":"down","note":"vs November"},{"label":"Left","value":"€1,128","change":-4}]}')
  check('stats: text version', JSON.stringify(txt) === JSON.stringify(['December', '• Spent: €192.27 (▲ 12%) — vs November', '• Left: €1,128 (▼ 4%)']), txt)
  check('stats: the prompt mentions stats', VISUAL_PROMPT.includes('"type":"stats"'))
}

// --- compare -------------------------------------------------------------------------------------
{
  const spec = '{"type":"compare","title":"Groceries","a":"November","b":"December","unit":"€","good":"down","items":[{"label":"Groceries","a":312,"b":380},{"label":"Rent","a":900,"b":900},{"label":"Subscriptions","a":0,"b":12},{"label":"Old phone","a":40,"b":0}]}'
  const [c] = good('compare', spec)
  if (c?.type === 'compare') {
    check('compare: names, unit, good, rows in order', c.title === 'Groceries' && c.a === 'November' && c.b === 'December' && c.unit === '€' && c.good === 'down' && c.items.map((r) => r.label).join() === 'Groceries,Rent,Subscriptions,Old phone', c)
    check('compare: values kept, missing and zero', c.items[0].a === 312 && c.items[0].b === 380 && c.items[2].a === 0 && c.items[3].b === 0, c.items)
  }
  const ch = compareChange({ label: 'Groceries', a: 312, b: 380 }, '€', 'down')
  check('compare: change text with unit and percent', ch.text === '€312 → €380 (+€68, +22%)', ch)
  check('compare: good down makes a rise bad, a fall good, and up the reverse', ch.tone === 'bad' && compareChange({ label: 'x', a: 380, b: 312 }, '€', 'down').tone === 'good' && compareChange({ label: 'x', a: 312, b: 380 }, '€', 'up').tone === 'good' && compareChange({ label: 'x', a: 312, b: 380 }).tone === 'neutral')
  check('compare: new and gone', compareChange({ label: 'x', a: 0, b: 12 }, '€').text === '€12 (new)' && compareChange({ label: 'x', a: null, b: 12 }, '€').text === '€12 (new)' && compareChange({ label: 'x', a: 40, b: 0 }, '€').text === '€40 (gone)' && compareChange({ label: 'x', a: 40, b: null }, '€').text === '€40 (gone)')
  check('compare: no change is neutral', compareChange({ label: 'x', a: 900, b: 900 }, '€', 'down').text === '€900 → €900 (no change)' && compareChange({ label: 'x', a: 900, b: 900 }, '€', 'down').tone === 'neutral')
  check('compare: text version', JSON.stringify(visualBlockText(spec)) === JSON.stringify(['Groceries', 'November vs December', 'Groceries: €312 → €380 (+€68, +22%)', 'Rent: €900 → €900 (no change)', 'Subscriptions: €12 (new)', 'Old phone: €40 (gone)']), visualBlockText(spec))
  // Forgiving near-misses: aliases, item keys, period names, rows/data, string numbers.
  check('compare: type aliases', ['comparison', 'versus', 'vs', 'delta', 'diff', 'change'].every((t) => good(`compare alias ${t}`, JSON.stringify({ type: t, items: [{ label: 'x', a: 1, b: 2 }] }))[0]?.type === 'compare'))
  check('compare: guessed from a/b rows without a type', good('compare guessed', '{"items":[{"label":"x","a":1,"b":2}]}')[0]?.type === 'compare')
  const [alt] = good('compare aliases', '{"type":"compare","labels":["Last","This"],"unit":"kg","rows":[{"name":"Flour","before":"1.5 kg","after":"2 kg"},{"label":"Sugar","from":3,"to":2},{"title":"Salt","old":1,"new":1},{"category":"Rice","previous":4,"current":5},{"item":"Beans","last":2,"this":1}]}')
  if (alt?.type === 'compare') {
    check('compare: labels, rows, item key aliases, string numbers', alt.a === 'Last' && alt.b === 'This' && alt.unit === 'kg' && alt.items.length === 5 && alt.items[0].a === 1.5 && alt.items[0].b === 2 && alt.items[4].b === 1, alt)
  }
  const [periods] = good('compare from/to periods', '{"type":"compare","from":"Q1","to":"Q2","data":{"Sales":{"a":10,"b":12}}}')
  if (periods?.type === 'compare') check('compare: from/to names and data object rows', periods.a === 'Q1' && periods.b === 'Q2' && periods.items[0].label === 'Sales' && periods.items[0].b === 12, periods)
  const [tuple] = good('compare tuple rows', '{"type":"compare","items":[["A",1,2],["B",3,4]]}')
  if (tuple?.type === 'compare') check('compare: [label, a, b] rows', tuple.items[1].label === 'B' && tuple.items[1].a === 3 && tuple.items[1].b === 4, tuple)
  const warn = parseVisual('{"type":"compare","good":"sideways","items":[{"label":"ok","a":1,"b":2},{"label":"bad","a":"lots","b":"none"},{}]}')
  check('compare: a bad direction warns and stays neutral', warn.ok && warn.warnings.some((w) => w.path === 'good') && warn.visuals[0].type === 'compare' && !warn.visuals[0].good, warn)
  check('compare: unreadable rows warn and are left out', warn.ok && warn.visuals[0].type === 'compare' && warn.visuals[0].items.length === 1 && warn.warnings.some((w) => w.path === 'items[1]'), warn.ok ? warn.warnings : warn)
  bad('compare without rows', '{"type":"compare","title":"x"}', 'items')
  bad('compare rows not a list', '{"type":"compare","items":3}', 'items')
  bad('compare with only text values', '{"type":"compare","items":[{"label":"x","a":"lots","b":"none"}]}', 'items', /no rows/)
  const capped = validateVisual({ type: 'compare', items: Array.from({ length: 120 }, (_, i) => ({ label: `r${i}`, a: i, b: i + 1 })) })
  check('compare: over the item limit it warns and cuts', capped.ok && capped.visuals[0].type === 'compare' && capped.visuals[0].items.length === 100 && capped.warnings.length > 0, capped.ok ? capped.warnings : capped.errors)
}

// --- scene: the SVG sanitizer -------------------------------------------------------------------
{
  const colours = Object.fromEntries(SCENE_PALETTE.map((k, i) => [k, `rgb(${i}, ${i}, ${i})`])) as ScenePalette
  const out = (svg: string, icons?: Map<string, string | null>) => {
    const r = sanitizeSvg(svg)
    return r.ok ? serializeSvg(r.scene, { colours, icons }) : `ERROR ${r.message}`
  }
  /** What must never be in a sanitized drawing (the root's own xmlns aside). */
  const DANGER = [/<script/i, /<foreignObject/i, /<iframe/i, /<a[\s>]/i, /<animate/i, /<set[\s>]/i, /<svg[^>]*<svg/is, /\son[a-z]+\s*=/i, /javascript:/i, /vbscript:/i, /https?:/i, /\/\/evil/i, /@import/i, /url\((?!#)/i, /data:(?!image\/png;base64,)/i, /<!ENTITY/i, /<!DOCTYPE/i, /<filter/i, /<mask/i, /xlink:href/i]
  const safe = (name: string, svg: string, keep?: RegExp) => {
    const o = out(svg)
    const body = o.replace(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, '<svg')
    const hit = DANGER.find((d) => d.test(body))
    check(`sanitize: ${name}: nothing dangerous left`, !hit, `${hit} in ${o}`)
    if (keep) check(`sanitize: ${name}: the drawing is kept`, keep.test(o), o)
    return o
  }
  const R = '<rect width="10" height="10"/>'
  safe('onload on the root', `<svg onload="alert(1)" viewBox="0 0 10 10">${R}</svg>`, /<rect/)
  safe('handlers in any case', `<svg viewBox="0 0 10 10"><rect ONLOAD="alert(1)" onClick='alert(1)' onmouseover=alert(1) width="5" height="5"/></svg>`, /<rect width="5" height="5"\/>/)
  safe('a script element', `<svg viewBox="0 0 10 10"><script>alert(1)</script><script type="text/javascript"><![CDATA[ if (a<b) alert(1) ]]></script>${R}</svg>`, /<rect/)
  safe('script, upper case and namespaced', `<svg viewBox="0 0 10 10"><SCRIPT>alert(1)</SCRIPT><svg:script>alert(1)</svg:script>${R}</svg>`, /<rect/)
  safe('a javascript: link', `<svg viewBox="0 0 10 10"><a href="javascript:alert(1)"><text y="5">click</text></a><a xlink:href="javascript:alert(1)">${R}</a><rect width="2" height="2"/></svg>`, /<rect width="2"/)
  safe('an encoded javascript: link', `<svg viewBox="0 0 10 10"><use href="&#x6A;ava&#x09;script:alert(1)"/><use href="java\nscript:alert(1)"/>${R}</svg>`, /<rect/)
  safe('foreignObject', `<svg viewBox="0 0 10 10"><foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(1)"/></div></foreignObject>${R}</svg>`, /<rect/)
  safe('use to an outside file', `<svg viewBox="0 0 10 10"><use href="http://evil.example/x.svg#a"/><use xlink:href="//evil.example/x.svg#a"/><use href="data:image/svg+xml,&lt;svg onload=alert(1)&gt;"/>${R}</svg>`, /<rect/)
  safe('CSS url() in attributes', `<svg viewBox="0 0 10 10"><rect fill="url(http://evil.example/x)" stroke="url('//evil.example/y')" width="3" height="3"/><rect style="fill:url(http://evil.example/z);stroke:red" width="4" height="4"/></svg>`, /<rect width="3" height="3"\/><rect style="stroke:rgb\(7, 7, 7\)"/)
  safe('a style element that loads', `<svg viewBox="0 0 10 10"><style>@import url(http://evil.example/a.css);</style><style>rect{fill:url(//evil.example/b)}</style><style>rect{fill:u\\72l(http://evil.example/c)}</style><style>rect { background: image-set("http://evil.example/d" 1x) }</style>${R}</svg>`, /<rect/)
  const css = safe('a plain style element', `<svg viewBox="0 0 10 10"><style>.belt { fill: var(--accent); stroke: border } rect:hover{opacity:.5}</style><rect class="belt" width="10" height="10"/></svg>`)
  check('sanitize: a plain style element is kept, its variables resolved', css.includes('<style>.belt{fill:rgb(0, 0, 0);stroke:border}rect:hover{opacity:.5}</style>'), css)
  safe('a style element with a closing tag trick', `<svg viewBox="0 0 10 10"><style>rect{fill:red}</style><script>alert(1)</script></style>${R}</svg>`, /<rect/)
  safe('entities from a DOCTYPE are never expanded', `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "<script>alert(1)</script>"><!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;">]><svg viewBox="0 0 10 10"><text y="5">&x;&lol2;</text></svg>`, /<text y="5">&amp;x;&amp;lol2;<\/text>/)
  safe('CDATA text is text', `<svg viewBox="0 0 10 10"><text y="5"><![CDATA[<script>alert(1)</script> & co]]></text></svg>`, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; co/)
  safe('a nested svg', `<svg viewBox="0 0 10 10"><svg onload="alert(1)"><rect width="1" height="1"/></svg><g><svg><script>alert(1)</script></svg></g>${R}</svg>`, /<rect width="10"/)
  safe('animation that sets an attribute', `<svg viewBox="0 0 10 10"><rect width="10" height="10"><animate attributeName="href" to="javascript:alert(1)"/><set attributeName="onmouseover" to="alert(1)"/></rect><animateTransform attributeName="transform"/></svg>`, /<rect width="10" height="10"\/>/)
  safe('images other than icon:<slug>', `<svg viewBox="0 0 10 10"><image href="https://evil.example/x.png" width="5" height="5"/><image href="data:image/svg+xml;base64,PHN2Zz4=" width="5"/><image xlink:href="data:image/png;base64,AAAA"/>${R}</svg>`, /<rect/)
  safe('a value that tries to close its quote', `<svg viewBox="0 0 10 10"><rect id='a"/><script>alert(1)</script>' fill='red" onload="alert(1)' class="x&quot; onload=&quot;alert(1)" width="10" height="10"/></svg>`, /<rect width="10" height="10"\/>/)
  safe('tags split in odd places', `<svg viewBox="0 0 10 10"><scr<script>ipt>alert(1)</script><<script>script>alert(1)<</script>/script>${R}</svg>`)
  safe('a comment holding a script', `<svg viewBox="0 0 10 10"><!-- <script>alert(1)</script> -->${R}</svg>`, /<rect/)
  safe('xml:base, xmlns and other namespaces', `<svg xmlns:x="http://evil.example" xml:base="http://evil.example/" viewBox="0 0 10 10"><rect x:href="http://evil.example" xml:base="http://evil.example/" width="10" height="10"/></svg>`, /<rect width="10" height="10"\/>/)
  safe('filter, mask, iframe, embed, object', `<svg viewBox="0 0 10 10"><filter id="f"><feImage href="http://evil.example/x"/></filter><mask id="m"/><iframe src="javascript:alert(1)"/><embed src="x"/><object data="x"/>${R}</svg>`, /<rect/)
  const loop = out(`<svg viewBox="0 0 10 10"><g id="a"><use href="#a"/><rect width="1" height="1"/></g><g id="b"><use href="#a"/></g><use href="#b"/><use href="#missing"/><use href="#r"/><rect id="r" width="2" height="2"/></svg>`)
  check('sanitize: a use of itself, of a use or of nothing is left out; a plain one kept', (loop.match(/<use/g) ?? []).length === 2 && loop.includes('<use href="#r"/>') && loop.includes('<g id="b"><use href="#a"/></g>'), loop)
  const st = out(`<svg viewBox="0 0 10 10"><rect style="fill: blue; position: fixed; stroke-width: 2; behavior: url(x.htc)" width="1" height="1"/></svg>`)
  check('sanitize: a style attribute keeps only allowed properties', st.includes('style="fill:rgb(12, 12, 12);stroke-width:2"'), st)
  // Theme colours, icons, size.
  const t = out(`<svg viewBox="0 0 100 50"><rect fill="accent" stroke="var(--fg)" width="5" height="5"/><circle fill="copper" stroke="var(--nope, #123456)" r="3"/><path stroke="Muted" d="M0 0L5 5"/></svg>`)
  check('scene: palette names and var(--x) are the theme colours, others pass', t.includes('fill="rgb(0, 0, 0)" stroke="rgb(1, 1, 1)"') && t.includes('fill="copper" stroke="#123456"') && t.includes('stroke="rgb(3, 3, 3)"'), t)
  check('scene: resolveColours leaves a gradient url alone', resolveColours('url(#g)', colours) === 'url(#g)')
  check('scene: the root carries the size and the foreground as the default fill', /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 100 50" width="100" height="50" fill="rgb\(1, 1, 1\)"/.test(t), t.slice(0, 200))
  const png = 'data:image/png;base64,iVBORw0KGgo='
  const ic = out(`<svg viewBox="0 0 100 50"><image href="icon:Fluid_Tank" x="2" y="3" width="20" height="20"/><image href="icon:gone" x="40" y="3" width="20" height="20"/></svg>`, new Map([['fluid_tank', png], ['gone', null]]))
  check('scene: an icon is inlined as a data: picture', ic.includes(`<image href="${png}" x="2" y="3" width="20" height="20"/>`), ic)
  check('scene: a missing icon is a dashed tile with its letter', /<rect x="40" y="3" width="20" height="20"[^>]*stroke-dasharray="4 3"\/><text[^>]*>G<\/text>/.test(ic), ic)
  const found = sanitizeSvg(`<svg viewBox="0 0 100 50"><image href="image:w0123456789abcdef01234567" x="1" y="1" width="30" height="30"/><image href="image:bad/../x" width="5"/><image href="image:gone12" x="50" width="20" height="20"/></svg>`)
  check('scene: <image href="image:<id>"> is a picture to inline, a bad id is dropped', found.ok && found.scene.icons.join() === 'image:w0123456789abcdef01234567,image:gone12', found)
  if (found.ok) {
    const s = serializeSvg(found.scene, { colours, icons: new Map([['image:w0123456789abcdef01234567', png], ['image:gone12', null]]) })
    check('scene: a found picture is inlined, a missing one is a tile without a letter', s.includes(`<image href="${png}" x="1" y="1" width="30" height="30"/>`) && /<rect x="50" y="0" width="20" height="20"[^>]*stroke-dasharray="4 3"\/><text[^>]*><\/text>/.test(s), s)
  }
  const upper = sanitizeSvg(`<svg viewBox="0 0 10 10"><image href="IMAGE:W0123456789ABCDEF01234567" width="5" height="5"/></svg>`)
  check('scene: image:<id> is read in lower case, like list items (the picture route is lower case)', upper.ok && upper.scene.icons.join() === 'image:w0123456789abcdef01234567', upper)
  const placed = parseVisual('{"type":"scene","svg":"<svg viewBox=\'0 0 50 50\'><rect width=\'5\' height=\'5\'/></svg>","icons":[{"icon":"image:w0123456789abcdef01234567","x":1,"y":2,"size":20}]}')
  check('scene: an "icons" entry may be image:<id>', placed.ok && placed.visuals[0].type === 'scene' && placed.visuals[0].scene.icons.includes('image:w0123456789abcdef01234567'), placed)
  const evilIcon = out(`<svg viewBox="0 0 10 10"><image href="icon:x" width="5" height="5"/></svg>`, new Map([['x', 'data:image/svg+xml,<svg onload=alert(1)>']]))
  check('scene: an icon URL that is not a data: picture is not used', !evilIcon.includes('data:image/svg') && !/onload/.test(evilIcon), evilIcon)
  const saved = sanitizeSvg('<svg viewBox="5 5 20 10"><circle r="2"/></svg>')
  check('scene: a saved drawing has the background first', saved.ok && serializeSvg(saved.scene, { colours, background: colours.bg }).includes('font-size="14"><rect x="5" y="5" width="20" height="10" fill="rgb(4, 4, 4)"/><circle'), saved)
  const bare = sanitizeSvg('<rect width="10" height="10"/>')
  check('scene: shapes without an <svg> around them draw at 640 × 400', bare.ok && bare.scene.viewBox.join() === '0,0,640,400' && bare.warnings.length === 1, bare)
  const sized = sanitizeSvg('<svg width="300" height="120"><rect width="10" height="10"/></svg>')
  check('scene: width and height make the viewBox', sized.ok && sized.scene.viewBox.join() === '0,0,300,120', sized)
  const unsafeOnly = sanitizeSvg('<svg viewBox="0 0 10 10"><script>alert(1)</script><foreignObject/></svg>')
  check('scene: a drawing with only unsafe parts is an error that says what was left out', !unsafeOnly.ok && /Nothing safe to draw/.test(unsafeOnly.message) && /script/.test(unsafeOnly.message), unsafeOnly)
  check('scene: an empty drawing is an error', !sanitizeSvg('<svg viewBox="0 0 10 10"><defs><rect id="a" width="1" height="1"/></defs></svg>').ok)
  check('scene: too long is an error', !sanitizeSvg(`<svg>${'<rect/>'.repeat(SCENE_LIMITS.chars / 6 + 1)}</svg>`).ok)
  const many = sanitizeSvg(`<svg viewBox="0 0 10 10">${'<rect width="1" height="1"/>'.repeat(SCENE_LIMITS.elements + 10)}</svg>`)
  check('scene: past the element limit the rest is left out, with a warning', many.ok && many.scene.children.length === SCENE_LIMITS.elements && many.warnings.some((w) => /first/.test(w)), many.ok ? many.warnings : many)
  const deep = sanitizeSvg(`<svg viewBox="0 0 10 10">${'<g>'.repeat(200)}<rect width="1" height="1"/>${'</g>'.repeat(200)}<rect width="2" height="2"/></svg>`)
  check('scene: deep nesting is cut, not a stack overflow', deep.ok, deep)
  const t0 = performance.now()
  sanitizeSvg(`<svg viewBox="0 0 10 10">${'<path d="M0 0 L10 10 C 1 2 3 4 5 6" stroke="accent" fill="none"/>'.repeat(1500)}</svg>`)
  const ms = performance.now() - t0
  check('scene: a big drawing is sanitized in under 150 ms', ms < 150, `${Math.round(ms)} ms`)

  // The spec around it.
  const create = `{"type":"scene","title":"Spout over a belt","caption":"The threshold switch stops the belt.","svg":"<svg viewBox='0 0 300 120'><rect x='10' y='10' width='40' height='50' fill='panel' stroke='border'/><text x='30' y='80' text-anchor='middle'>Tank</text><path d='M50 30 H120' stroke='accent' stroke-dasharray='6 4'/><text x='200' y='80'>Belt</text></svg>","icons":[{"icon":"cog","x":250,"y":10,"size":24},{"icon":"Bad Slug!"}]}`
  const [s] = good('scene', create)
  if (s?.type === 'scene') {
    check('scene: title, caption, viewBox', s.title === 'Spout over a belt' && s.caption === 'The threshold switch stops the belt.' && s.scene.viewBox.join() === '0,0,300,120', s)
    check('scene: the icons list adds icon pictures', s.scene.icons.includes('cog'), s.scene.icons)
  }
  const r = parseVisual(create)
  check('scene: a bad icon is a warning', r.ok && r.warnings.some((w) => w.path === 'icons[1]'), r.ok ? r.warnings : r)
  check('scene: text version is the title, caption and labels', JSON.stringify(visualBlockText(create)) === JSON.stringify(['Spout over a belt', 'The threshold switch stops the belt.', '(drawing: Tank · Belt)']), visualBlockText(create))
  check('scene: no labels is "(drawing)"', visualBlockText(`{"type":"scene","svg":"<rect width='4' height='4'/>"}`)?.at(-1) === '(drawing)')
  check('scene: svg as a list of lines, type guessed', good('scene lines', `{"svg":["<svg viewBox='0 0 10 10'>","<circle r='4' cx='5' cy='5'/>","</svg>"]}`)[0]?.type === 'scene')
  check('scene: a backtick string with new lines', good('scene backticks', '{type: "drawing", svg: `<svg viewBox="0 0 10 10">\n  <circle r="4" cx="5" cy="5"/>\n</svg>`}')[0]?.type === 'scene')
  bad('scene without svg', '{"type":"scene","title":"x"}', 'svg', /Missing/)
  bad('scene with only a script', `{"type":"scene","svg":"<script>alert(1)</script>"}`, 'svg', /Nothing safe/)
  bad('scene svg not a string', '{"type":"scene","svg":42}', 'svg')
}

// --- status boards -------------------------------------------------------------------------
{
  const [s] = good('status', JSON.stringify({ type: 'status', title: 'Home lab', items: [
    { label: 'Backups', state: 'ok', note: 'Last run 03:00', icon: '💾' },
    { label: 'Disk', state: 'warn', note: '82% full' },
    { label: 'VPN', state: 'down', note: 'No handshake since 14:20' },
  ] }))
  if (s?.type === 'status') {
    check('status: title, rows, states and notes', s.title === 'Home lab' && s.items.length === 3 && s.items[0].state === 'ok' && s.items[1].state === 'warn' && s.items[2].state === 'down' && s.items[0].note === 'Last run 03:00', s)
    check('status: an emoji icon on a row', s.items[0].emoji === '💾' && s.items[0].label === 'Backups', s.items[0])
  }
  const [syn] = good('status synonyms', JSON.stringify({ type: 'status', items: [
    { label: 'a', status: 'up' }, { label: 'b', status: 'green' }, { label: 'c', status: 'healthy' }, { label: 'd', status: 'pass' }, { label: 'e', status: 'passed' }, { label: 'f', status: 'done' }, { label: 'g', status: '✓' }, { label: 'h', status: 'true' },
    { label: 'i', status: 'warning' }, { label: 'j', status: 'yellow' }, { label: 'k', status: 'degraded' }, { label: 'l', status: 'slow' },
    { label: 'm', status: 'fail' }, { label: 'n', status: 'failed' }, { label: 'o', status: 'error' }, { label: 'p', status: 'red' }, { label: 'q', status: 'critical' }, { label: 'r', status: 'false' }, { label: 's', status: '✗' },
    { label: 't', status: 'blue' }, { label: 'u', status: 'warn' }, { label: 'v', status: 'pending' }, { label: 'w', status: 'unknown' }, { label: 'x', status: 'off' },
  ] }))
  if (syn?.type === 'status') {
    const got = syn.items.map((i) => i.state).join(',')
    check('status: state synonyms', got === 'ok,ok,ok,ok,ok,ok,ok,ok,warn,warn,warn,warn,down,down,down,down,down,down,down,info,warn,pending,off,off', got)
  }
  const [notes] = good('status note aliases', JSON.stringify({ type: 'status', items: [
    { label: 'a', state: 'ok', detail: 'one' }, { label: 'b', state: 'ok', text: 'two' }, { label: 'c', state: 'ok', message: 'three' },
  ] }))
  if (notes?.type === 'status') check('status: detail, text and message are notes, not labels', notes.items.map((i) => `${i.label}=${i.note}`).join() === 'a=one,b=two,c=three', notes.items)
  const [map] = good('status object map', '{"type":"status","items":{"Backups":"ok","Disk":"warn","VPN":{"state":"down","note":"No handshake"}}}')
  if (map?.type === 'status') check('status: items as an object map, object values', map.items.length === 3 && map.items[0].label === 'Backups' && map.items[0].state === 'ok' && map.items[2].state === 'down' && map.items[2].note === 'No handshake', map.items)
  const [bare] = good('status bare map', '{"type":"status","Backups":"ok","Disk":"warn"}')
  check('status: a bare object map works', bare?.type === 'status' && bare.items.length === 2 && bare.items[1].state === 'warn', bare)
  for (const key of ['health', 'statuses', 'services', 'monitor', 'uptime', 'state', 'checks']) {
    const [r] = good(`status list alias ${key}`, JSON.stringify({ type: 'status', [key]: [{ label: 'x', state: 'ok' }] }))
    check(`status: "${key}" is the item list`, r?.type === 'status' && r.items[0]?.label === 'x', r)
  }
  const [alias] = good('status type alias', '{"type":"health","services":[{"label":"Web","state":"up"}]}')
  check('status: type alias health, guessed from services', alias?.type === 'status' && alias.items[0].state === 'ok', alias)
  const guessed = good('status guessed from items', '{"items":[{"label":"Disk","state":"warn"}]}')
  check('status: guessed from items with states', guessed[0]?.type === 'status', guessed)
  const [grouped] = good('status groups', JSON.stringify({ type: 'status', items: [
    { label: 'Web', state: 'ok', group: 'web' }, { label: 'DB', state: 'warn', group: 'web' }, { label: 'Backups', state: 'down', group: 'jobs' },
  ], groups: [{ id: 'web', label: 'Web' }, { id: 'jobs', label: 'Nightly jobs' }] }))
  if (grouped?.type === 'status') check('status: groups label the sections, rows keep their group', grouped.groups.length === 2 && grouped.groups[1].label === 'Nightly jobs' && grouped.items[2].group === 'jobs', grouped)
  const [sections] = good('status sections', JSON.stringify({ type: 'status', groups: [{ label: 'Servers', items: [{ label: 'VPN', state: 'down' }, '✓ SSH'] }, { label: 'Jobs', items: { Backups: 'ok' } }] }))
  if (sections?.type === 'status') check('status: groups as sections with rows, including a state map and a "✓ Name" string', sections.items.length === 3 && sections.items[0].group === 'Servers' && sections.items[1].state === 'ok' && sections.items[2].group === 'Jobs', sections)
  const [gmap] = good('status groups map', '{"type":"status","groups":{"Web":[{"label":"Site","state":"ok"}],"Jobs":{"Backups":"ok"}}}')
  if (gmap?.type === 'status') check('status: groups as an object map', gmap.items.length === 2 && gmap.groups.map((g) => g.label).join() === 'Web,Jobs', gmap)
  const warnUnknown = parseVisual('{"type":"status","items":[{"label":"x","state":"purple"}]}')
  check('status: an unknown state warns and reads as unknown, not an error', warnUnknown.ok && warnUnknown.visuals[0].type === 'status' && warnUnknown.visuals[0].items[0].state === 'off' && warnUnknown.warnings.some((w) => w.path === 'items[0].state'), warnUnknown)
  const [noState] = good('status without states', '{"type":"status","items":[{"label":"Mystery"},{"label":"Known","ok":false}]}')
  if (noState?.type === 'status') check('status: missing state is off; ok:false is down', noState.items[0].state === 'off' && noState.items[1].state === 'down', noState.items)
  bad('status without items', '{"type":"status"}', 'items')
  const text = visualBlockText(JSON.stringify({ type: 'status', title: 'Home lab', items: [
    { label: 'Backups', state: 'ok', note: 'Last run 03:00' }, { label: 'Disk', state: 'warn', note: '82% full' }, { label: 'VPN', state: 'down' },
  ] }))
  check('status: text version with glyphs', JSON.stringify(text) === JSON.stringify(['Home lab', '✓ Backups — Last run 03:00', '! Disk — 82% full', '✗ VPN']), text)
  const capped = validateVisual({ type: 'status', items: Array.from({ length: 120 }, (_, i) => ({ label: `s${i}`, state: 'ok' })) })
  check('status: past the item limit the rest is cut, with a warning', capped.ok && capped.visuals[0].type === 'status' && capped.visuals[0].items.length === 100 && capped.warnings.length > 0, capped.ok ? capped.warnings : capped.errors)
}

// --- calendar ------------------------------------------------------------------------------------
{
  const [c] = good('calendar', '{"type":"calendar","title":"December","month":"2026-12","weekStart":"monday","unit":"€","days":{"2026-12-03":{"value":42.5,"label":"Groceries"},"2026-12-15":{"mark":"✓"},"2026-12-24":{"label":"Rent due","color":"red"}}}')
  if (c?.type === 'calendar') {
    check('calendar: one month, December 2026', c.months.length === 1 && c.months[0].year === 2026 && c.months[0].month === 11, c.months)
    const days = c.months[0].days
    check('calendar: days sorted, value/label/mark/color kept', days.length === 3 && days[0].date === '2026-12-03' && days[0].value === 42.5 && days[0].label === 'Groceries' && days[1].mark === '✓' && days[2].color === 'red' && days[2].label === 'Rent due', days)
    check('calendar: weekStart monday and unit', c.weekStart === 1 && c.unit === '€' && c.title === 'December')
  }
  const [d] = good('calendar day numbers', '{"type":"calendar","month":"December 2026","days":{"3":"42.5","15":true,"24":"Rent due"}}')
  if (d?.type === 'calendar') {
    const days = d.months[0].days
    check('calendar: "December 2026" and bare day keys', d.months[0].month === 11 && days[0].date === '2026-12-03' && days[0].value === 42.5 && days[1].mark === '✓' && days[2].label === 'Rent due', days)
  }
  const [a] = good('calendar days list', '{"type":"calendar","month":"2026-12","days":[{"date":"2026-12-03","value":42.5,"label":"Groceries"},{"date":"2026-12-15","mark":"✓"}]}')
  if (a?.type === 'calendar') check('calendar: days as a list of objects', a.months[0].days.length === 2 && a.months[0].days[1].mark === '✓')
  const [h] = good('calendar dates list', '{"type":"habits","month":"2026-12","dates":["2026-12-01","15"]}')
  if (h?.type === 'calendar') check('calendar: "habits" alias, a plain list of dates all ✓', h.type === 'calendar' && h.months[0].days.length === 2 && h.months[0].days.every((x) => x.mark === '✓'), h.months[0].days)
  const [i] = good('calendar inferred month', '{"type":"heatcalendar","days":{"2026-11-07":{"value":3},"2026-11-08":{"value":5}}}')
  if (i?.type === 'calendar') check('calendar: month inferred from the dates', i.months.length === 1 && i.months[0].month === 10 && i.months[0].days.length === 2)
  const [m] = good('calendar months', '{"type":"calendar","months":["2026-11",{"month":"2026-12","title":"Spending","days":{"1":{"value":5},"2":{"mark":"✓"}}}],"days":{"2026-11-30":{"value":1}}}')
  if (m?.type === 'calendar') {
    check('calendar: several months, the named one keeps its title', m.months.length === 2 && m.months[0].month === 10 && m.months[0].days[0].date === '2026-11-30' && m.months[1].month === 11 && m.months[1].title === 'Spending', m.months)
  }
  const [s] = good('calendar sunday', '{"type":"calendar","month":"2026-12","weekStart":"sunday","days":["2026-12-01"]}')
  if (s?.type === 'calendar') check('calendar: weekStart sunday', s.weekStart === 0)
  const [warned] = good('calendar unknown colour', '{"type":"calendar","month":"2026-12","days":{"1":{"value":1,"color":"chartreuse"}}}')
  const wr = parseVisual('{"type":"calendar","month":"2026-12","days":{"1":{"value":1,"color":"chartreuse"}}}')
  check('calendar: an unknown colour warns and falls back to accent', warned?.type === 'calendar' && warned.months[0].days[0].color === undefined && wr.warnings.some((w) => /color/.test(w.path)), wr.ok ? wr.warnings : wr)
  const ct = visualBlockText('{"type":"calendar","month":"2026-12","unit":"€","days":{"2026-12-03":{"value":42.5,"label":"Groceries"},"2026-12-15":{"mark":"✓"},"2026-12-24":{"label":"Rent due"}}}')
  check('calendar: text version lists the marked days', JSON.stringify(ct) === JSON.stringify(['2026-12-03  Groceries · €42.50', '2026-12-15  ✓', '2026-12-24  Rent due']), ct)
  bad('calendar without days', '{"type":"calendar","month":"2026-12"}', 'days', /marked days/)
  const p = parseVisual('{"type":"calendar","month":"2026-12","days":{"1":{"value":1},"99":{"value":2}}}')
  check('calendar: an impossible day is a warning, not an error', p.ok && p.warnings.some((w) => /not a date/.test(w.message)), p.ok ? p.warnings : p.errors)
  const t2 = parseVisual('{"type":"calendar","month":"2026-12","days":{"1":{"value":1},"2":{"value":2}},"months":5}')
  check('calendar: bad months is a warning when days still read', t2.ok, t2.ok ? t2.warnings : t2.errors)
}

// --- matrix (decision matrix) --------------------------------------------------------------------
{
  const src = JSON.stringify({
    type: 'matrix',
    title: 'Which laptop',
    options: ['Framework 13', 'ThinkPad X1', 'MacBook Air'],
    criteria: [{ label: 'Price', weight: 2 }, { label: 'Battery' }, { label: 'Linux' }],
    scores: [[4, 3, 2], [3, 4, 5], [5, 3, 2]],
    best: 'Framework 13',
    notes: { 'Framework 13': 'Repairable' },
  })
  const [m] = good('matrix', src)
  if (m?.type === 'matrix') {
    check('matrix: three options and criteria, weight 2', m.options.length === 3 && m.criteria.length === 3 && m.criteria[0].weight === 2 && m.criteria[1].weight === 1, m)
    check('matrix: scores are [criterion][option]', m.scores[0][0]?.kind === 'num' && m.scores[0][0].value === 4 && m.scores[1][2]?.kind === 'num' && m.scores[1][2].value === 5 && m.scores[2][1]?.kind === 'num' && m.scores[2][1].value === 3, m.scores)
    check('matrix: weighted totals', m.totals?.join() === '16,13,11', m.totals)
    check('matrix: best is the named option, notes kept', m.best === 0 && m.options[0].note === 'Repairable', m)
  }
  const [win] = good('matrix highest total', '{"type":"matrix","options":["A","B"],"criteria":["Fast","Cheap"],"scores":[[1,5],[2,4]]}')
  if (win?.type === 'matrix') check('matrix: winner from the highest total when best is missing', win.best === 1 && win.totals?.join() === '3,9', win)
  const [pick] = good('matrix best overrides', '{"type":"matrix","options":["A","B"],"criteria":["Fast"],"scores":[[5,1]],"best":"B"}')
  if (pick?.type === 'matrix') check('matrix: "best" is used even when another has the higher total', pick.best === 1, pick)
  const [t] = good('matrix transposed', '{"type":"matrix","options":["A","B","C"],"criteria":["X","Y"],"scores":[[4,1],[2,5],[3,3]]}')
  if (t?.type === 'matrix') check('matrix: rows that match the options are transposed', t.scores[0][0]?.kind === 'num' && t.scores[0][0].value === 4 && t.scores[1][0]?.kind === 'num' && t.scores[1][0].value === 1 && t.totals?.join() === '5,7,6', t)
  const [o] = good('matrix object scores', '{"type":"matrix","options":["A","B"],"criteria":["Price","Battery"],"scores":{"A":{"Price":4,"Battery":3},"B":{"Price":3,"Battery":5}}}')
  if (o?.type === 'matrix') check('matrix: object scores read per option and criterion', o.scores[0][0]?.kind === 'num' && o.scores[0][0].value === 4 && o.scores[1][1]?.kind === 'num' && o.scores[1][1].value === 5, o)
  const [inf] = good('matrix object infers options', '{"type":"matrix","criteria":["Price","Battery"],"scores":{"A":{"Price":4,"Battery":3},"B":{"Price":3,"Battery":5}}}')
  if (inf?.type === 'matrix') check('matrix: object keys add the options', inf.options.map((x) => x.label).join() === 'A,B' && inf.totals?.join() === '7,8', inf)
  const [cells] = good('matrix cells', '{"type":"matrix","options":["A","B"],"criteria":["Good","Size","Notes"],"scores":[["yes",false],["✓","✗"],[10,"small"]]}')
  if (cells?.type === 'matrix') {
    check('matrix: yes/no and ✓/✗ are booleans', cells.scores[0][0]?.kind === 'bool' && cells.scores[0][0].value === true && cells.scores[0][1]?.kind === 'bool' && cells.scores[0][1].value === false && cells.scores[1][0]?.kind === 'bool' && cells.scores[1][1]?.kind === 'bool', cells.scores)
    check('matrix: numbers and short text', cells.scores[2][0]?.kind === 'num' && cells.scores[2][0].value === 10 && cells.scores[2][1]?.kind === 'text' && cells.scores[2][1].text === 'small', cells.scores)
    check('matrix: mixed cells skip the numeric total', cells.totals === undefined, cells.totals)
  }
  const [pc] = good('matrix pros cons', '{"type":"matrix","options":["A","B"],"criteria":["Fast"],"scores":[[4,2]],"pros":{"A":["Cheap"]},"cons":{"A":["Plastic"],"B":["Heavy"]}}')
  if (pc?.type === 'matrix') check('matrix: pros and cons attach to their option', pc.options[0].pros[0] === 'Cheap' && pc.options[0].cons[0] === 'Plastic' && pc.options[1].cons[0] === 'Heavy' && !pc.options[1].pros.length, pc.options)
  const [alone] = good('proscons card', '{"type":"proscons","title":"A bike","pros":["Fast","Cheap"],"cons":["No roof"]}')
  if (alone?.type === 'matrix') check('proscons: no options, pros and cons kept', !alone.options.length && alone.pros?.join() === 'Fast,Cheap' && alone.cons?.join() === 'No roof', alone)
  check('proscons: guessed from pros and cons without a type', good('proscons guessed', '{"pros":["a"],"cons":["b"]}')[0]?.type === 'matrix')
  check('matrix: aliases decision_matrix and comparison_table', good('decision_matrix', '{"type":"decision_matrix","options":["A","B"],"criteria":["X"],"scores":[[1,2]]}')[0]?.type === 'matrix' && good('comparison_table', '{"type":"comparison_table","options":["A"],"criteria":["X"],"scores":[[1]]}')[0]?.type === 'matrix')
  const unmatched = parseVisual('{"type":"matrix","options":["A","B"],"criteria":["X"],"scores":[[1,5]],"best":"C"}')
  check('matrix: an unknown best is a warning, the highest total is used', unmatched.ok && unmatched.visuals[0].type === 'matrix' && unmatched.visuals[0].best === 1 && unmatched.warnings.some((w) => w.path === 'best'), unmatched.ok ? unmatched.warnings : unmatched.errors)
  bad('matrix without options', '{"type":"matrix","criteria":["X"]}', 'options')
  bad('matrix without criteria', '{"type":"matrix","options":["A","B"]}', 'criteria')
  const text = visualBlockText(src)
  check('matrix: text version is a table plus Best pick', text?.join('\n') === ['Which laptop', ' | Framework 13 | ThinkPad X1 | MacBook Air', 'Price ×2 | 4 | 3 | 2', 'Battery | 3 | 4 | 5', 'Linux | 5 | 3 | 2', 'Total | 16 | 13 | 11', 'Best pick: Framework 13', 'Framework 13: Repairable'].join('\n'), text)
  const pcText = visualBlockText('{"type":"matrix","options":["A","B"],"criteria":["X"],"scores":[[1,2]],"pros":{"A":["Cheap"]},"cons":{"B":["Heavy"]}}')
  check('matrix: pros/cons text version', pcText?.slice(-2).join('\n') === 'A pros: Cheap\nB cons: Heavy', pcText)
  check('proscons: text version', visualBlockText('{"type":"proscons","pros":["Fast"],"cons":["No roof"]}')?.join('\n') === 'Pros:\n• Fast\nCons:\n• No roof')
  check('prompt: has a matrix example', VISUAL_PROMPT.includes('"type":"matrix"'))
}

// --- compare with several periods, a row's own direction and results -----------------------------
{
  const spec = JSON.stringify({ type: 'compare', unit: '€', columns: ['Oct', 'Nov', 'Dec'], items: [
    { label: 'Income', values: [2900, 2900, 3100], good: 'up' },
    { label: 'Bills', values: [900, null, 940], good: 'down' },
    { label: 'Food', values: [310.1, 420.2, 380.3], good: 'down' },
    { label: 'Left', values: [1689.9, 0, 1779.7], good: 'up', total: true },
  ] })
  const r = parseVisual(spec)
  const v = r.ok ? r.visuals[0] : undefined
  check('columns: read without warnings, nulls included', r.ok && !r.warnings.length, r)
  if (v?.type === 'compare') {
    check('columns: names and values in order, a and b the last two', v.columns?.join() === 'Oct,Nov,Dec' && v.items[1].values?.join() === '900,,940' && v.items[1].a === null && v.items[1].b === 940, v)
    check('columns: good per row, total marked', v.items[0].good === 'up' && v.items[1].good === 'down' && v.items[3].total === true && !v.items[0].total, v.items)
  } else check('columns: is a compare', false, r)
  const text = visualBlockText(spec)
  check('columns: text version is a table with the last change', JSON.stringify(text) === JSON.stringify([' | Oct | Nov | Dec | Change', 'Income | €2,900 | €2,900 | €3,100 | +€200, +6.9%', 'Bills | €900 | – | €940 | –', 'Food | €310.10 | €420.20 | €380.30 | -€39.90, -9.5%', 'Left | €1,689.90 | €0 | €1,779.70 | +€1,779.70']), text)
  const steps = [compareStep({ label: 'x', a: 420, b: 380, good: 'down' }, '€', 'up'), compareStep({ label: 'x', a: null, b: 3 }, '€', 'up'), compareStep({ label: 'x', a: 3, b: 3 }, '€', 'up')]
  check('columns: a row direction wins over the global one, null and equal are neutral', steps.map((x) => x.tone).join() === 'good,neutral,neutral', steps)
  check('compare: a row direction wins with two sides too, "none" switches colour off', compareChange({ label: 'x', a: 1, b: 2, good: 'down' }, '€', 'up').tone === 'bad' && compareChange({ label: 'x', a: 1, b: 2, good: 'none' }, '€', 'up').tone === 'neutral')
  const [two] = good('two columns', '{"type":"compare","unit":"€","columns":["Nov","Dec"],"items":[{"label":"Bills","values":[900,950]}]}')
  check('columns: two of them are the two sides', two?.type === 'compare' && !two.columns && two.a === 'Nov' && two.b === 'Dec' && two.items[0].a === 900 && two.items[0].b === 950 && !two.items[0].values, two)
  const [named] = good('columns by name', '{"type":"compare","columns":["Category","Q1","Q2","Q3"],"items":[{"label":"Sales","Q1":1,"Q2":"2","Q3":3}]}')
  check('columns: a head over the labels is not a period, values may go by name', named?.type === 'compare' && named.columns?.join() === 'Q1,Q2,Q3' && named.items[0].values?.join() === '1,2,3', named)
  const [periods] = good('periods as names', '{"type":"compare","periods":["A","B","C"],"rows":[["x",1,2,3]]}')
  check('columns: labels/names/periods extend to more than two', periods?.type === 'compare' && periods.columns?.join() === 'A,B,C' && periods.items[0].values?.join() === '1,2,3', periods)
  const old = parseVisual('{"type":"compare","labels":["A","B","C"],"items":[{"label":"x","a":1,"b":2}]}')
  check('columns: old a/b rows with an extra name stay two sides', old.ok && !old.warnings.length && old.visuals[0].type === 'compare' && !old.visuals[0].columns && old.visuals[0].b === 'B', old)
  const short = parseVisual('{"type":"compare","columns":["A","B","C"],"items":[{"label":"x","values":[1,2]},{"label":"y","values":[1,"lots",3]}]}')
  check('columns: a short row and a word warn and stay empty', short.ok && short.visuals[0].type === 'compare' && short.visuals[0].items[0].values?.join() === '1,2,' && short.warnings.some((w) => w.path === 'items[0].values') && short.warnings.some((w) => w.path === 'items[1].values[1]'), short)
  const nameless = parseVisual('{"type":"compare","items":[{"label":"x","values":[1,2,3]}]}')
  check('columns: missing names warn', nameless.ok && nameless.warnings.some((w) => w.path === 'columns' && !w.kind), nameless)
  const many = parseVisual(JSON.stringify({ type: 'compare', columns: Array.from({ length: 12 }, (_, i) => `M${i + 1}`), items: [{ label: 'x', values: Array.from({ length: 12 }, (_, i) => i + 1) }] }))
  check('columns: past the limit the newest are kept', many.ok && many.visuals[0].type === 'compare' && many.visuals[0].columns?.join() === 'M5,M6,M7,M8,M9,M10,M11,M12' && many.visuals[0].items[0].b === 12 && many.warnings.every((w) => w.kind === 'info'), many)
}

// --- waterfall -----------------------------------------------------------------------------------
{
  const spec = '{"type":"waterfall","title":"November","unit":"€","start":{"label":"Start","value":400.1},"items":[{"label":"Salary","value":3000.2},{"label":"Bills","value":-1600.3},{"label":"After bills","subtotal":true},{"label":"Savings","value":-200}],"end":{"label":"End","value":1600}}'
  const r = parseVisual(spec)
  const v = r.ok ? r.visuals[0] : undefined
  check('waterfall: reads without warnings', r.ok && !r.warnings.length, r)
  if (v?.type === 'waterfall') {
    check('waterfall: running balances without float dust', v.rows.map((x) => x.balance).join() === '400.1,3400.3,1800,1800,1600,1600', v.rows)
    check('waterfall: kinds in order, no gap', v.rows.map((x) => x.kind).join() === 'start,change,change,subtotal,change,end', v.rows)
  }
  const text = visualBlockText(spec)
  check('waterfall: text version', JSON.stringify(text) === JSON.stringify(['November', 'Start: €400.10', 'Salary: +€3,000.20 → €3,400.30', 'Bills: -€1,600.30 → €1,800', 'After bills: €1,800', 'Savings: -€200 → €1,600', 'End: €1,600']), text)
  const bare = parseVisual('{"type":"waterfall","start":400,"items":[{"label":"In","value":10}],"end":410}')
  check('waterfall: bare numbers for start and end', bare.ok && !bare.warnings.length && bare.visuals[0].type === 'waterfall' && bare.visuals[0].rows[0].label === 'Start' && bare.visuals[0].rows.at(-1)?.label === 'End', bare)
  const none = parseVisual('{"type":"waterfall","items":[["Fees","€120"],"Costs: -€45.50",{"label":"Tax","amount":"−€20"},{"label":"Refund","in":5},{"label":"Post","out":4}]}')
  check('waterfall: no start is 0 without a row, the end is worked out, amounts read in many forms', none.ok && !none.warnings.length && none.visuals[0].type === 'waterfall' && none.visuals[0].rows.map((x) => `${x.kind}:${x.value}`).join() === 'change:120,change:-45.5,change:-20,change:5,change:-4,end:55.5' && none.visuals[0].rows.every((x) => x.count === undefined), none)
  const off = parseVisual('{"type":"waterfall","unit":"€","start":400,"items":[{"label":"Salary","value":3000},{"label":"Bills","value":-1600}],"end":1750}')
  const gap = off.ok && off.visuals[0].type === 'waterfall' ? off.visuals[0].rows.find((x) => x.kind === 'gap') : undefined
  check('waterfall: an end that does not add up gets an Unaccounted row', gap?.label === 'Unaccounted' && gap.value === -50 && gap.balance === 1750, off)
  check('waterfall: and a warning naming both sums', off.ok && off.warnings.some((w) => w.path === 'end' && !w.kind && w.message.includes('€1,800') && w.message.includes('€1,750')), off)
  const cent = parseVisual('{"type":"waterfall","start":0.1,"items":[{"label":"a","value":0.2}],"end":0.31}')
  check('waterfall: a cent of rounding is no gap', cent.ok && !cent.warnings.length && cent.visuals[0].type === 'waterfall' && !cent.visuals[0].rows.some((x) => x.kind === 'gap'), cent)
  const below = parseVisual('{"type":"waterfall","start":100,"items":[{"label":"Rent","value":-250},{"label":"Pay","value":80}]}')
  check('waterfall: a balance may go below zero', below.ok && !below.warnings.length && below.visuals[0].type === 'waterfall' && below.visuals[0].rows.map((x) => x.balance).join() === '100,-150,-70,-70', below)
  const sub = parseVisual('{"type":"waterfall","items":[{"label":"a","value":10},{"label":"So far","subtotal":true,"value":12}]}')
  check('waterfall: a wrong subtotal warns and shows the real one', sub.ok && sub.warnings.some((w) => w.path === 'items[1]') && sub.visuals[0].type === 'waterfall' && sub.visuals[0].rows[1].value === 10, sub)
  const long = parseVisual(JSON.stringify({ type: 'waterfall', items: Array.from({ length: 70 }, (_, i) => ({ label: `r${i}`, value: 1 })), end: 70 }))
  check('waterfall: past the limit the others are added together, so it still adds up', long.ok && long.warnings.every((w) => w.kind === 'info') && long.visuals[0].type === 'waterfall' && long.visuals[0].rows.length === 62 && long.visuals[0].rows[60].value === 10, long.ok ? long.warnings : long)
  check('waterfall: type aliases', ['cashflow', 'cash_flow', 'cash flow', 'bridge', 'balance'].every((t) => good(`waterfall alias ${t}`, JSON.stringify({ type: t, items: [{ label: 'x', value: 1 }] }))[0]?.type === 'waterfall'))
  bad('waterfall without items', '{"type":"waterfall","start":3}', 'items')
  bad('waterfall without numbers', '{"type":"waterfall","items":[{"label":"x"}]}', 'items', /no items/)
}

// --- breakdown -----------------------------------------------------------------------------------
{
  const spec = '{"type":"breakdown","title":"Where it goes","unit":"€","total":3000,"items":[{"label":"Rent","value":900},{"label":"Food","value":450.5},{"label":"Coffee","value":4}]}'
  const r = parseVisual(spec)
  const v = r.ok ? r.visuals[0] : undefined
  check('breakdown: reads without warnings, the rest is Left', r.ok && !r.warnings.length && v?.type === 'breakdown' && v.rest?.label === 'Left' && v.rest.value === 1645.5 && !v.over, r)
  const text = visualBlockText(spec)
  check('breakdown: text version', JSON.stringify(text) === JSON.stringify(['Where it goes', 'Rent   ███        €900 (30%)', 'Food   ██         €450.50 (15%)', 'Coffee            €4 (<1%)', 'Left   █████      €1,645.50 (55%)', 'Total: €3,000']), text)
  const sum = parseVisual('{"type":"breakdown","items":[{"label":"a","amount":0.1},{"label":"b","value":0.2}]}')
  check('breakdown: the total is the sum when left out, without dust', sum.ok && !sum.warnings.length && sum.visuals[0].type === 'breakdown' && sum.visuals[0].total === 0.3 && !sum.visuals[0].rest && sum.visuals[0].items[0].count === undefined, sum)
  const [named] = good('breakdown rest label', '{"type":"breakdown","total":100,"rest":"Free","items":[{"label":"Used","value":60}]}')
  check('breakdown: rest names what is left', named?.type === 'breakdown' && named.rest?.label === 'Free' && named.rest.value === 40, named)
  const over = parseVisual('{"type":"breakdown","unit":"€","total":1000,"items":[{"label":"a","value":700},{"label":"b","value":450}]}')
  check('breakdown: parts past the total say how much, with no rest', over.ok && over.visuals[0].type === 'breakdown' && over.visuals[0].over === 150 && over.visuals[0].sum === 1150 && !over.visuals[0].rest, over)
  check('breakdown: past the total in the text version', !!visualBlockText('{"type":"breakdown","unit":"€","total":1000,"items":[{"label":"a","value":700},{"label":"b","value":450}]}')?.includes('€1,150 of €1,000 · €150 over'))
  const neg = parseVisual('{"type":"breakdown","total":0,"items":[{"label":"a","value":7},{"label":"b","value":-4}]}')
  check('breakdown: a part below zero and a total of zero warn', neg.ok && neg.warnings.some((w) => w.path === 'items[1]') && neg.warnings.some((w) => w.path === 'total') && neg.visuals[0].type === 'breakdown' && neg.visuals[0].total === 7, neg)
  const many = parseVisual(JSON.stringify({ type: 'breakdown', total: 60, items: Array.from({ length: 50 }, (_, i) => ({ label: `p${i}`, value: 1 })) }))
  check('breakdown: past the limit the others are added together', many.ok && many.visuals[0].type === 'breakdown' && many.visuals[0].items.length === 41 && many.visuals[0].items[40].value === 10 && many.visuals[0].rest?.value === 10, many)
  check('breakdown: type aliases', ['split', 'share', 'allocation', 'composition'].every((t) => good(`breakdown alias ${t}`, JSON.stringify({ type: t, items: [{ label: 'x', value: 1 }] }))[0]?.type === 'breakdown'))
  check('breakdown: more parts than hues still differ', new Set(Array.from({ length: HUES.length * 3 }, (_, i) => hueAt(i))).size === HUES.length * 3)
  bad('breakdown without parts', '{"type":"breakdown","total":5}', 'items')
  bad('breakdown of nothing', '{"type":"breakdown","items":[{"label":"x","value":0}]}', 'items', /above zero/)
}

// --- progress: goals and limits, and when a total means something ---------------------------------
{
  const read = (src: string) => {
    const [v] = good('progress goals', src)
    return v?.type === 'progress' ? v : undefined
  }
  const same = read('{"type":"progress","unit":"€","items":[{"label":"a","value":10,"max":100},{"label":"b","value":20,"max":100}]}')
  check('progress: no total when every row has the same max', same?.total === false, same)
  check('progress: total:true still wins', read('{"type":"progress","unit":"€","total":true,"items":[{"label":"a","value":10,"max":100},{"label":"b","value":20,"max":100}]}')?.total === true)
  const goalRows = (extra: string, key: string) => read(`{"type":"${extra}","unit":"€","items":[{"label":"a","value":100,"${key}":100},{"label":"b","value":20,"${key}":90}]}`)?.items.map((it) => !!it.goal).join()
  check('progress: goal and target are something to reach, max and limit are not', goalRows('progress', 'goal') === 'true,true' && goalRows('progress', 'target') === 'true,true' && goalRows('progress', 'max') === 'false,false' && goalRows('progress', 'limit') === 'false,false' && goalRows('budgets', 'budget') === 'false,false')
  check('progress: the goal(s) type alias and good:"up" imply goals, good:"down" does not', goalRows('goals', 'max') === 'true,true' && goalRows('progress","good":"up', 'max') === 'true,true' && goalRows('goals","good":"down', 'goal') === 'false,false')
  const states = [progressState(100, 100, '€', true), progressState(80, 100, '€', true), progressState(120, 100, '€', true), progressState(100, 100, '€'), progressState(120, 100, '€'), progressState(3.3, 1.1 + 2.2, '€')]
  check('progress: a goal is to go and then reached, a limit left and then over', states.map((x) => `${x.tone}: ${x.detail}`).join(' | ') === 'reached: reached | going: €20 to go | reached: reached, €20 extra | near: €0 left | over: €20 over | near: €0 left', states)
  const text = visualBlockText('{"type":"goals","unit":"€","items":[{"label":"Bike","value":500,"max":500},{"label":"Trip","value":0.3,"max":1.1}]}')
  check('progress: goals in the text version, total without dust', !!text && text[0].endsWith('€500 / €500 · reached') && text[1].endsWith('€0.80 to go') && text[2].endsWith('€500.30 / €501.10 · €0.80 to go'), text)
}

// --- tables: number cells and a result row ---------------------------------------------------------
{
  const yes = ['€380', '-€45.50', '−5', '+12%', '€1,325.00', '$ 12', '12 GB', '1,200', '38%', '12 €', 'EUR 40', '–', '~€390', '+€68']
  const no = ['€240 (only €10 covered)', 'Rent', '2026-12-03', 'R2D2', '3 bedrooms', '', 'icon', '€']
  check('table: currency, signs and percents are number cells', yes.every(isNumberCell), yes.filter((x) => !isNumberCell(x)))
  check('table: words, dates and explained amounts are not', !no.some(isNumberCell), no.filter(isNumberCell))
  const totals = ['Total', 'total:', 'Grand total', 'Net', 'Net result', 'Sum', 'Total spent', 'Total per month']
  const rows = ['Netflix', 'Network', 'Total War', 'Summer', 'Groceries', 'Nettles']
  check('table: a result row by its first cell', totals.every(isTotalLabel) && !rows.some(isTotalLabel), [totals.filter((x) => !isTotalLabel(x)), rows.filter(isTotalLabel)])
}

// --- hints for the model: drew fine, chose poorly --------------------------------------------------
{
  const hintsOf = (src: string) => {
    const r = parseVisual(src)
    return r.ok ? r.warnings.filter((w) => w.kind === 'hint').map((w) => w.suggest).join() : 'error'
  }
  const rows = (...values: number[]) => values.map((value, i) => ({ label: `r${i}`, value, max: 3000 }))
  const cards = (texts: string[]) => JSON.stringify({ type: 'cards', cards: texts.map((text, i) => ({ label: `Month ${i}`, text })) })
  check('hint: compare without names', hintsOf('{"type":"compare","unit":"€","items":[{"label":"x","a":1,"b":2}]}') === 'compare')
  check('hint: progress against one shared amount', hintsOf(JSON.stringify({ type: 'progress', unit: '€', items: rows(900, 400, 100) })) === 'breakdown')
  check('hint: and with the income itself as a row, money in and out', hintsOf(JSON.stringify({ type: 'progress', unit: '€', items: rows(3000, 900, 400) })) === 'waterfall')
  check('hint: amounts in card text', hintsOf(cards(['In €3,000 · bills €900 · food €310.50', 'In €3,100, bills €950, food €400'])) === 'compare')
  const fine: [string, string][] = [
    ['named compare', '{"type":"compare","a":"Nov","b":"Dec","unit":"€","items":[{"label":"x","a":1,"b":2}]}'],
    ['compare with columns', '{"type":"compare","columns":["Oct","Nov","Dec"],"items":[{"label":"x","values":[1,2,3]}]}'],
    ['budgets with their own limits', '{"type":"progress","unit":"€","items":[{"label":"a","value":1,"max":100},{"label":"b","value":1,"max":100},{"label":"c","value":1,"max":50}]}'],
    ['two rows with the same max', JSON.stringify({ type: 'progress', unit: '€', items: rows(1, 2) })],
    ['the same max without money', JSON.stringify({ type: 'progress', unit: 'h', items: rows(1, 2, 3) })],
    ['the same savings goal', '{"type":"goals","unit":"€","items":[{"label":"a","value":1,"max":100},{"label":"b","value":2,"max":100},{"label":"c","value":3,"max":100}]}'],
    ['cards with one price each', cards(['A small one, €900', 'A big one, €1,200', '8 GB, 512 GB, 14 inch, €700'])],
    ['one card with amounts', cards(['€1, €2 and €3', 'Nothing'])],
    ['a waterfall below zero', '{"type":"waterfall","start":1,"items":[{"label":"x","value":-5}]}'],
    ['a breakdown', '{"type":"breakdown","total":10,"items":[{"label":"x","value":5}]}'],
  ]
  for (const [name, src] of fine) check(`no hint: ${name}`, hintsOf(src) === '', hintsOf(src))
}

// --- numbers with units (progress, compare, heatmap, calendar) ---------------------------------
check('units: currency keeps cents unless whole', withUnit(125.5, '€') === '€125.50' && withUnit(125, '€') === '€125' && withUnit(1234.5, '$') === '$1,234.50' && withUnit(-3.1, '£') === '-£3.10', [withUnit(125.5, '€'), withUnit(125, '€'), withUnit(1234.5, '$'), withUnit(-3.1, '£')])
{
  const [m] = good('stats money', '{"type":"stats","stats":[{"label":"Left","value":1128.5,"prefix":"€"},{"label":"Spent","value":192,"unit":"$"}]}')
  check('units: stats tiles with a currency keep cents unless whole', m?.type === 'stats' && m.stats[0].value === '€1,128.50' && m.stats[1].value === '$192', m)
}
check('units: percent, words and no unit', withUnit(12.345, '%') === '12.35%' && withUnit(12, 'GB') === '12 GB' && withUnit(2.5) === '2.5', [withUnit(12.345, '%'), withUnit(12, 'GB'), withUnit(2.5)])

// --- type guessing without "type": new types and near-misses ------------------------------------
{
  const typeOf = (src: string) => {
    const r = parseVisual(src)
    return r.ok ? r.visuals[0]?.type : undefined
  }
  const cases: [string, string, string | undefined][] = [
    ['calendar from ISO day keys', '{"days":{"2026-12-03":{"value":4},"2026-12-05":{"mark":"✓"}}}', 'calendar'],
    ['calendar from day numbers with a month', '{"month":"2026-12","days":{"3":{"value":1},"24":{"label":"Rent"}}}', 'calendar'],
    ['calendar from months', '{"months":["2026-11","2026-12"],"days":{"2026-12-01":{"value":1}}}', 'calendar'],
    ['day numbers without a month are not a calendar', '{"days":{"1":"Arrive","2":"Museum"}}', undefined],
    ['status from state words', '{"items":[{"label":"VPN","status":"down"},{"label":"Web","status":"ok"}]}', 'status'],
    ['status from a state field', '{"items":[{"label":"Disk","state":"warn"}]}', 'status'],
    ['task status words stay a list', '{"items":[{"title":"Buy milk","status":"done"},{"title":"Call mum","status":"todo"}]}', 'list'],
    ['progress from value and max', '{"items":[{"label":"Food","value":82,"max":125}]}', 'progress'],
    ['a text budget stays a list', '{"items":[{"title":"Gift for Sam","budget":"To decide"}]}', 'list'],
    ['stats from stats', '{"stats":[{"label":"Spent","value":"€192"}]}', 'stats'],
    ['compare from numbers before and after', '{"items":[{"label":"Food","before":312,"after":380}]}', 'compare'],
    ['from/to text rows are not a compare', '{"items":[{"title":"Flight","from":"AMS","to":"NRT"}]}', 'list'],
    ['heatmap from a grid of values', '{"rows":["A","B"],"columns":["Mon","Tue"],"values":[[1,2],[3,4]]}', 'heatmap'],
    ['a flat list of values stays a chart', '{"labels":["Mon","Tue"],"values":[1,2]}', 'chart'],
    ['matrix from options, criteria and scores', '{"options":["A","B"],"criteria":["Price"],"scores":[[1,2]]}', 'matrix'],
    ['plain items stay a list', '{"items":[{"title":"Bread"},{"title":"Milk"}]}', 'list'],
    ['grouped items stay a list', '{"groups":[{"title":"Clothes","items":["Socks"]}]}', 'list'],
    ['compare from columns and values', '{"columns":["Oct","Nov"],"items":[{"label":"Food","values":[1,2]}]}', 'compare'],
    ['waterfall from amounts between a start and an end', '{"start":400,"items":[{"label":"Pay","value":10},{"label":"Rent","value":-5}],"end":405}', 'waterfall'],
    ['breakdown from amounts and their total', '{"total":3000,"items":[{"label":"Rent","value":900},{"label":"Food","value":300}]}', 'breakdown'],
    ['a trip with a start and end date stays a list', '{"start":"2026-12-01","end":"2026-12-05","items":[{"title":"Museum"},{"title":"Dinner"}]}', 'list'],
    ['a shopping list with a total stays a list', '{"total":12,"items":[{"title":"Bread","value":"€2"},{"title":"Milk","value":"€1"}]}', 'list'],
    ['columns and rows stay a table', '{"columns":["A","B"],"rows":[["1","2"]]}', 'table'],
    ['events stay a timeline', '{"events":[{"when":"1969","label":"Moon landing"}]}', 'timeline'],
  ]
  for (const [name, src, want] of cases) check(`guess: ${name}`, typeOf(src) === want, typeOf(src))
  const trip = parseVisual('{"days":[{"title":"Day 1","items":["Museum","Dinner"]},{"title":"Day 2","items":["Hike"]}]}')
  check('guess: a days itinerary without type is not a calendar', !(trip.ok && trip.visuals.some((v) => v.type === 'calendar')), trip.ok ? trip.visuals.map((v) => v.type) : trip.errors)
}

// --- text version --------------------------------------------------------------------------------
{
  const flow = visualBlockText('{"type":"flow","title":"Bread","nodes":[{"id":"m","label":"Mix"},{"id":"b","label":"Bake"},{"id":"x","label":"Alone"}],"edges":[{"from":"m","to":"b","label":"1 h"}]}')
  check('text: flow is "a → b" lines', !!flow && flow[0] === 'Bread' && flow[1] === 'Mix → Bake  (1 h)' && flow.includes('Alone'), flow)
  const grid = visualBlockText('{"type":"grid","pattern":["PP","PP"],"key":{"P":"icon:oak_planks Oak planks"},"via":"Craft","result":"4x Crafting table"}')
  check('text: grid rows of [slots] with the result', !!grid && grid.length === 2 && grid[0].startsWith('[Oak planks] [Oak planks]') && grid[0].includes('─ Craft ─▶ 4× Crafting table'), grid)
  const tree = visualBlockText('{"type":"tree","root":{"label":"A","children":[{"label":"B","children":["C"]},"D"]}}')
  check('text: tree with branches', !!tree && tree.join('\n') === 'A\n├─ B\n│  └─ C\n└─ D', tree)
  const chart = visualBlockText('{"type":"chart","data":{"a":1,"b":2},"unit":"kg"}')
  check('text: a bar chart as bars', !!chart && chart[1].includes('█'.repeat(20)) && chart[1].endsWith('2 kg'), chart)
  const pie = visualBlockText('{"type":"chart","chart":"pie","data":{"a":1,"b":3}}')
  check('text: a pie with percentages', !!pie && pie[1] === 'b: 3 (75%)', pie)
  check('text: an invalid block has none', visualBlockText('{"type":"nope"}') === null)
}

// --- layout -------------------------------------------------------------------------------------
{
  const nodes = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, w: 60 + (i % 3) * 20, h: 36 }))
  const edges = [
    ...Array.from({ length: 11 }, (_, i) => ({ from: `n${Math.floor(i / 2)}`, to: `n${i + 1}` })),
    { from: 'n11', to: 'n0' }, // a cycle
    { from: 'n0', to: 'n11' }, // skips ranks
    { from: 'n3', to: 'n3' }, // a self loop
  ]
  for (const dir of ['down', 'right', 'up', 'left'] as const) {
    const l = layered(nodes, edges, dir)
    const boxes = [...l.nodes.values()]
    check(`layout ${dir}: every node placed, finite`, boxes.length === 12 && boxes.every((b) => Number.isFinite(b.x) && Number.isFinite(b.y)))
    let overlap = 0
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]
        const b = boxes[j]
        if (Math.abs(a.x - b.x) < (a.w + b.w) / 2 - 0.5 && Math.abs(a.y - b.y) < (a.h + b.h) / 2 - 0.5) overlap++
      }
    check(`layout ${dir}: no nodes overlap`, overlap === 0, overlap)
    check(`layout ${dir}: inside its size`, boxes.every((b) => b.x - b.w / 2 >= -0.5 && b.y - b.h / 2 >= -0.5 && b.x + b.w / 2 <= l.width + 0.5 && b.y + b.h / 2 <= l.height + 0.5), { w: l.width, h: l.height })
    check(`layout ${dir}: one route per edge, the self loop marked`, l.edges.length === edges.length && l.edges[edges.length - 1].self)
  }
  const down = layered(nodes, edges, 'down')
  const first = down.edges[0].points
  check('layout: edges start at the bottom of their node going down', Math.abs(first[0].y - (down.nodes.get('n0')!.y + 18)) < 0.01, first)
  const skip = down.edges[12].points
  check('layout: an edge across ranks runs through dummy points', skip.length > 2, skip.length)
  const t0 = performance.now()
  const big = Array.from({ length: 150 }, (_, i) => ({ id: `b${i}`, w: 100, h: 36 }))
  layered(big, Array.from({ length: 300 }, (_, i) => ({ from: `b${i % 150}`, to: `b${(i * 7 + 3) % 150}` })), 'down')
  const ms = performance.now() - t0
  check('layout: 150 nodes and 300 edges in under 400 ms', ms < 400, `${Math.round(ms)} ms`)
}

// --- Markdown and the prompt -----------------------------------------------------------------------
{
  const open = parseMarkdown('Here:\n\n```visual\n{"type": "fl')
  const closed = parseMarkdown('```visual\n{}\n```\n')
  const b = open[1]
  check('markdown: an unclosed fence is open', b?.type === 'code' && b.lang === 'visual' && b.open === true, open)
  check('markdown: a closed fence is not', closed[0]?.type === 'code' && !closed[0].open, closed)
  // Every {"type": ...} object in the prompt is a valid spec on its own.
  const examples: string[] = []
  for (let i = VISUAL_PROMPT.indexOf('{"type"'); i >= 0; i = VISUAL_PROMPT.indexOf('{"type"', i + 1)) {
    let depth = 0
    let j = i
    let inStr = false
    for (; j < VISUAL_PROMPT.length; j++) {
      const ch = VISUAL_PROMPT[j]
      if (inStr) {
        if (ch === '\\') j++
        else if (ch === '"') inStr = false
      } else if (ch === '"') inStr = true
      else if (ch === '{') depth++
      else if (ch === '}' && !--depth) break
    }
    examples.push(VISUAL_PROMPT.slice(i, j + 1))
  }
  check('prompt: has examples of every type', ['flow', 'grid', 'tree', 'timeline', 'chart', 'cards', 'list', 'table', 'scene', 'status', 'progress', 'calendar', 'compare', 'heatmap', 'stats', 'matrix', 'waterfall', 'breakdown'].every((t) => examples.some((e) => e.includes(`"type":"${t}"`))), examples.length)
  for (const e of examples) {
    const r = parseVisual(e)
    check(`prompt example is valid: ${e.slice(0, 50)}…`, r.ok && !r.warnings.length, r.ok ? r.warnings : r.errors)
  }
  // The list example is the shopping-list shape (its image id is a placeholder, so no picture): a quantity field and a checkbox that starts unticked.
  const listExample = examples.map((e) => parseVisual(e)).find((r) => r.ok && r.visuals[0]?.type === 'list')
  const listVisual = listExample?.ok ? listExample.visuals[0] : undefined
  const firstItem = listVisual?.type === 'list' ? listVisual.items[0] : undefined
  check('prompt: list example has quantity field and checked:false', !!firstItem?.fields.find(([k]) => k === 'Quantity') && firstItem.checked === false, firstItem)
  check('prompt: short (under 5750 characters)', VISUAL_PROMPT.length < 5750, VISUAL_PROMPT.length)
}

console.log(`${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
