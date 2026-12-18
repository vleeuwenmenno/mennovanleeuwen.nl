// Dictation's vocabulary logic (src/data/vocabulary.ts): ranking and decay, the prompt's token
// budget, correcting transcripts (variants, sound-alikes, capitals and punctuation), a corpus of
// ordinary Dutch, English and Japanese sentences that must come back unchanged, near misses that
// must be fixed, and what is offered for learning after an edit.
//
//   node scripts/dictation-vocab.ts      (pnpm check:dictation-vocab)
//
// Exits 1 on any failure.

import { buildPrompt, correctTranscript, estimateTokens, HALF_LIFE_MS, looksLikeName, nameOfServer, namesIn, phoneticKey, rankTerms, similarity, suggestTerms, termScore, variantProblem, whisperLanguage, type Term } from '../src/data/vocabulary.ts'

let failed = 0
let passed = 0
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++
  else {
    failed++
    console.error(`FAIL ${name}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}`)
  }
}

const NOW = Date.UTC(2026, 11, 1)
const DAY = 24 * 3600_000
let nextId = 1
const T = (term: string, variants: string[] = [], o: Partial<Term> = {}): Term => ({ id: nextId++, term, variants, source: 'manual', origin: null, createdAt: NOW - 10 * DAY, lastUsedAt: null, useCount: 0, ...o })

// A realistic vocabulary: self-hosting, products, names, a Dutch place, Japanese.
const VOCAB: Term[] = [
  T('Savuvo', ['savufo', 'safe vuvo']),
  T('NetBird', ['net bird', 'netbirt']),
  T('Hetzner'),
  T('Kubernetes'),
  T('Grafana'),
  T('Tailscale'),
  T('MvL OS', ['m v l os', 'emvee el os']),
  T('Speaches'),
  T('Ollama'),
  T('Seafile'),
  T('Jellyfin'),
  T('Proxmox'),
  T('Forgejo'),
  T('Omarchy'),
  T('Hyprland'),
  T('Syncthing'),
  T('Vaultwarden'),
  T('Immich'),
  T('Traefik'),
  T('Nextcloud'),
  T('Fastmail'),
  T('Annelies'),
  T('Joost'),
  T('Wageningen'),
  T('Scheveningen'),
  T('PostgreSQL', ['postgres q l']),
  T('Zigbee2MQTT'),
  T('ねこカフェ', ['猫カフェ']),
  T('東京タワー', ['とうきょうタワー']),
]

// ---------------------------------------------------------------------------------------------
// Ranking and decay

{
  const fresh = T('A', [], { useCount: 4, lastUsedAt: NOW })
  const old = T('B', [], { useCount: 4, lastUsedAt: NOW - HALF_LIFE_MS })
  const never = T('C', [], { useCount: 0, createdAt: NOW })
  check('score: a use counts half after one half-life', Math.abs(termScore(old, NOW) - termScore(fresh, NOW) / 2) < 1e-9)
  check('score: an unused term is scored from when it was made', Math.abs(termScore(never, NOW) - 1) < 1e-9)
  check('score: a term used long ago falls below a new unused one', termScore(T('D', [], { useCount: 4, lastUsedAt: NOW - 5 * HALF_LIFE_MS }), NOW) < termScore(never, NOW))
  const ranked = rankTerms([old, never, fresh], NOW).map((t) => t.term)
  check('ranking: most used recently first', ranked.join() === 'A,B,C', ranked)
  check('ranking: stable for ties (newer first, then by name)', rankTerms([T('b'), T('a')], NOW).map((t) => t.term).join() === 'a,b')
}

// ---------------------------------------------------------------------------------------------
// Prompt and its token budget

{
  check('tokens: Latin is about 3 characters a token', estimateTokens('abcdef') === 2 && estimateTokens('abcdefg') === 3)
  check('tokens: CJK is a token a character', estimateTokens('東京タワー') === 5)
  check('tokens: mixed', estimateTokens('ねこ cafe') === 2 + 2)
  const many = Array.from({ length: 300 }, (_, i) => T(`Productname${i}`, [], { useCount: 300 - i, lastUsedAt: NOW }))
  const p = buildPrompt(many, NOW)
  check('prompt: within the 200-token budget', estimateTokens(p.prompt) <= 200, estimateTokens(p.prompt))
  check('prompt: fills most of the budget', estimateTokens(p.prompt) > 170, estimateTokens(p.prompt))
  check('prompt: the best term is last (kept if Whisper cuts the start)', p.prompt.endsWith('Productname0.'), p.prompt.slice(-40))
  check('prompt: a glossary, comma separated, ending in a full stop', /^Productname\d+(, Productname\d+)+\.$/.test(p.prompt))
  check('prompt: no hotwords unless asked', p.hotwords === '')
  const cjk = Array.from({ length: 100 }, (_, i) => T(`東京タワー${'ア'.repeat(i % 5)}${i}`, [], { useCount: 100 - i, lastUsedAt: NOW }))
  const pc = buildPrompt(cjk, NOW)
  check('prompt: CJK terms within the budget too', estimateTokens(pc.prompt) <= 200 && pc.used.length > 5 && pc.used.length < 60, { tokens: estimateTokens(pc.prompt), n: pc.used.length })
  const h = buildPrompt(many, NOW, { hotwords: true })
  check('hotwords: prompt and hotwords share the budget', estimateTokens(h.prompt) + estimateTokens(h.hotwords) <= 201, { p: estimateTokens(h.prompt), h: estimateTokens(h.hotwords) })
  check('hotwords: the top terms', h.hotwords.endsWith('Productname0') && h.hotwords.includes('Productname1'))
  check('prompt: empty vocabulary, empty prompt', buildPrompt([], NOW).prompt === '')
  check('prompt: unused terms still go (newest first)', buildPrompt([T('Zed', [], { createdAt: NOW - DAY }), T('Ann', [], { createdAt: NOW })], NOW).prompt === 'Zed, Ann.')
}

// ---------------------------------------------------------------------------------------------
// Correction

const fix = (s: string) => correctTranscript(s, VOCAB)
const fixes = (input: string, want: string) => {
  const r = fix(input)
  check(`fix: “${input}”`, r.text === want, { got: r.text, want })
  return r
}

{
  const r = fixes('Open savufo now', 'Open Savuvo now')
  check('fix: reports the correction', r.corrections.length === 1 && r.corrections[0].from === 'savufo' && r.corrections[0].to === 'Savuvo' && r.corrections[0].kind === 'variant')
  fixes('Ik heb safe vuvo gebruikt.', 'Ik heb Savuvo gebruikt.')
  fixes('Is SAFE VUVO up?', 'Is Savuvo up?')
  fixes('"Savufo," she said.', '"Savuvo," she said.')
  fixes('I use net bird at home', 'I use NetBird at home')
  fixes('connect via netbirt.', 'connect via NetBird.')
  fixes('open emvee el os please', 'open MvL OS please')
  fixes('netbird is down', 'NetBird is down')
  fixes('the hetzner box', 'the Hetzner box')
  fixes('昨日猫カフェに行った', '昨日ねこカフェに行った')
  fixes('とうきょうタワーは高い', '東京タワーは高い')
  // Punctuation around a phrase stays; a phrase never crosses punctuation.
  fixes('(safe vuvo)!', '(Savuvo)!')
  fixes('It is safe. Vuvo is a name.', 'It is safe. Vuvo is a name.')
  // Addresses, code and numbers are never touched.
  fixes('see https://netbirt.io/docs and savufo.example.com', 'see https://netbirt.io/docs and savufo.example.com')
  fixes('run `savufo_start` then call savufo()', 'run `savufo_start` then call savufo()')
  fixes('mail savufo@example.com', 'mail savufo@example.com')
  fixes('version savufo2 and 12 netbirt3', 'version savufo2 and 12 netbirt3')
  check('variant: an everyday word is refused as a variant', !!variantProblem('safe') && !!variantProblem('the house') && !variantProblem('safe vuvo') && !variantProblem('猫'))
}

// Near misses: sound-alike and spelled-alike, so fixed.
const NEAR: [string, string][] = [
  ['I deployed it on Hetsner yesterday.', 'I deployed it on Hetzner yesterday.'],
  ['The Kubernetis cluster is slow', 'The Kubernetes cluster is slow'],
  ['Grafanna dashboards look good', 'Grafana dashboards look good'],
  ['Did you set up Tailskale?', 'Did you set up Tailscale?'],
  ['Ik draai het op Proxmoxx', 'Ik draai het op Proxmox'],
  ['Push it to Forgejoo', 'Push it to Forgejo'],
  ['Jellyfinn streams my movies', 'Jellyfin streams my movies'],
  ['Fault warden keeps my passwords', 'Vaultwarden keeps my passwords'],
  ['Waageningen is een stad', 'Wageningen is een stad'],
  ['We gaan naar Scheeveningen', 'We gaan naar Scheveningen'],
  ['Next cloud is syncing', 'Nextcloud is syncing'],
  ['use Synkthing for that', 'use Syncthing for that'],
  ['restart traefick please', 'restart Traefik please'],
]
for (const [a, b] of NEAR) fixes(a, b)
check('fix: a sound-alike counts as fuzzy', fix('Grafanna').corrections[0]?.kind === 'fuzzy')
check('phonetic: Dutch and English spellings meet', phoneticKey('Hetsner') === phoneticKey('Hetzner') && phoneticKey('netbirt') === phoneticKey('NetBird') && phoneticKey('Proxmocks') === phoneticKey('Proxmox') && phoneticKey('Fault warden') === phoneticKey('Vaultwarden'))
check('similarity: ranges', similarity('abc', 'abc') === 1 && similarity('ab', 'ba') === 0.5 && similarity('', '') === 1)

// ---------------------------------------------------------------------------------------------
// The false-fix corpus: ordinary sentences with the vocabulary loaded must come back unchanged.

const CORPUS = `
I need to buy milk and bread on the way home.
Can you send me the report before the meeting tomorrow?
The weather is nice today, so let's go for a walk.
She said the train was late again this morning.
We should book the hotel for next weekend.
My computer is really slow since the last update.
Please remind me to call my mother tonight.
The kids are playing in the garden.
I think the meeting is at three o'clock.
How long does it take to drive to the airport?
Let me know if you need anything else.
The dog keeps barking at the neighbours.
I forgot my keys at the office again.
Could you check whether the door is locked?
That movie was much better than I expected.
We had dinner at a small restaurant near the river.
The price of coffee went up again.
He is working from home this week.
I can't find the file you sent me.
Turn the heating up a little, it's cold in here.
The shop closes at six on Saturdays.
Write down the address so we don't forget it.
I'll pick you up from the station at seven.
The project is almost finished, just a few small things left.
They moved to a bigger house last year.
Is it safe to leave the window open?
The bird sat on the net all afternoon.
I want to save some money for the holidays.
Make sure the backup runs every night.
Do you have time for a quick call later?
The children went to school by bike.
It rained all day, so we stayed inside.
My phone battery is almost empty.
The server crashed during the night.
We need more chairs for the party.
Please answer the email from the client.
The cat is sleeping on the sofa again.
I'd like a cup of tea with some honey.
The bus was full, so I walked.
Our team won the game last night.
Let's meet at the usual place.
I lost my glasses somewhere in the house.
The letter arrived two days late.
He fixed the bike in ten minutes.
Can you turn off the lights when you leave?
The garden needs water every evening.
She is learning to play the piano.
We watched the sunset from the beach.
The new version has a lot of small fixes.
I'm going to the gym after work.
Ik moet nog boodschappen doen voor het avondeten.
Kun je me straks even bellen?
Het weer is vandaag erg mooi.
We gaan dit weekend naar mijn ouders.
De trein had weer vertraging vanochtend.
Ik heb de sleutels op tafel laten liggen.
Wil je koffie of thee?
De kinderen spelen buiten in de tuin.
Morgen heb ik een afspraak bij de tandarts.
Hij werkt deze week thuis.
Ik kan het bestand niet vinden.
Zullen we vanavond pizza eten?
De winkel gaat om zes uur dicht.
Ik heb het bericht gisteren gestuurd.
Het is koud buiten, trek je jas aan.
We moeten nog een cadeau kopen voor haar verjaardag.
De vergadering begint om tien uur.
Mijn telefoon is bijna leeg.
Kun je de deur dichtdoen?
Ik ben vergeten de planten water te geven.
De hond wil weer naar buiten.
Het project is bijna klaar.
Ze fietst elke dag naar school.
We hebben een nieuwe bank gekocht.
Hoe laat vertrekt de bus?
Ik heb vannacht slecht geslapen.
Het regent al de hele dag.
Mag ik even je pen lenen?
De soep is nog te heet.
Ik zie je morgen op het werk.
Er staat een fiets voor de deur.
Hij heeft de auto naar de garage gebracht.
Wat wil je eten vanavond?
We gaan in de zomer naar Frankrijk.
De computer is weer traag.
Ik stuur je straks de foto's.
Zij heeft een nieuwe baan gevonden.
De vogel zat op het net.
Het is veilig om hier te zwemmen.
Ik heb de back-up van vannacht gecontroleerd.
Kun je het licht uitdoen?
Volgende week ben ik op vakantie.
Ik lees een boek over de geschiedenis van Nederland.
We wachten nog op het antwoord van de klant.
De server is vannacht opnieuw gestart.
Ik heb honger, laten we iets eten.
Mijn broer woont in een klein dorp.
Het concert was echt geweldig.
Ze heeft het rapport al af.
Doe de groeten aan je moeder.
今日はとても暑いですね。
明日の会議は十時からです。
駅まで歩いて十分くらいです。
猫が窓の外を見ている。
コーヒーをもう一杯ください。
週末は友達と映画を見に行きます。
東京は人が多いです。
この本はとても面白かった。
`.trim().split('\n')

check('corpus: at least 100 sentences', CORPUS.length >= 100, CORPUS.length)
for (const s of CORPUS) {
  const r = fix(s)
  check(`unchanged: “${s}”`, r.text === s && r.corrections.length === 0, r.corrections)
}

// ---------------------------------------------------------------------------------------------
// Learning: what is offered after an edit

{
  const s = (a: string, b: string) => suggestTerms(a, b, VOCAB)
  const one = s('call savufo please', 'call Savuvo please')
  check('suggest: a misheard name the user corrected', one.length === 1 && one[0].term === 'Savuvo' && one[0].variant === 'savufo', one)
  const camel = s('my new pick seal router', 'my new PicSeal router')
  check('suggest: CamelCase over two misheard words', camel.length === 1 && camel[0].term === 'PicSeal' && camel[0].variant === 'pick seal', camel)
  const mid = s('I talked to marieke about it', 'I talked to Marieke about it')
  check('suggest: capitalised mid-sentence (a case fix: no variant)', mid.length === 1 && mid[0].term === 'Marieke' && mid[0].variant === null, mid)
  const digits = s('flash the es pee 32 board', 'flash the ESP32 board')
  check('suggest: with digits', digits.some((x) => x.term === 'ESP32'), digits)
  check('suggest: an ordinary word swap is not offered', s('the house is big', 'the home is big').length === 0)
  check('suggest: Dutch ordinary swap is not offered', s('ik ga morgen naar huis', 'ik ga vandaag naar huis').length === 0)
  check('suggest: sentence-initial capitals are not offered', s('the house is big', 'The house is big').length === 0)
  check('suggest: rewriting a sentence is not offered', s('please send the report today', 'could you mail it tomorrow instead').length === 0)
  check('suggest: an unrelated name is not a mishearing', s('ask the doctor', 'ask Zebulon').length === 0)
  check('suggest: an addition alone is not offered', s('meet at the station', 'meet Savuvo at the station').length === 0)
  const misheardCommon = s('I said hello to seth', 'I said hello to Seth')
  check('suggest: a name kept, a common word never a variant', misheardCommon.every((x) => x.variant === null || x.variant === 'seth'), misheardCommon)
  const said = suggestTerms('then I said goodbye', 'then I Seth goodbye')
  check('suggest: a variant that is an everyday word is dropped', said.every((x) => x.variant === null), said)
}

// Names from MCP plugins
check('names: proper nouns and CamelCase are names', looksLikeName('Savuvo') && looksLikeName('NetBird') && looksLikeName('Zorblax Platform') && looksLikeName('東京タワー'))
check('names: slugs, sentences, addresses and everyday words are not', !looksLikeName('my-repo') && !looksLikeName('Fix the login bug today please') && !looksLikeName('https://x.io') && !looksLikeName('The House') && !looksLikeName('a@b.c') && !looksLikeName('ab'))
check('names: a server name without "mcp" and "server"', nameOfServer('Linear-MCP-Server') === 'Linear' && nameOfServer('github-mcp-server') === null && nameOfServer('savuvo') === null)
check('names: fields found at any depth, once each', namesIn({ a: [{ name: 'Quintavo', title: 'fix it now', x: { displayName: 'Zorblax' } }, { name: 'quintavo' }, { display_name: 'Hetzner Cloud' }] }).join() === 'Quintavo,Zorblax,Hetzner Cloud')
check('names: a limit', namesIn(Array.from({ length: 100 }, (_, i) => ({ name: `Name${i}` })), 5).length === 5)

check('language: Whisper codes only', whisperLanguage('nl') === 'nl' && whisperLanguage('ja') === 'ja' && whisperLanguage('xx') === '' && whisperLanguage('__proto__') === '' && whisperLanguage(3) === '')

if (failed) {
  console.error(`\n${failed} failed, ${passed} passed`)
  process.exit(1)
}
console.log(`ok: ${passed} checks (${CORPUS.length} corpus sentences, ${NEAR.length} near misses)`)
