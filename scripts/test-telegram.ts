/**
 * Offline test of the Telegram poster logic with a mocked Bot API (real Inshorts data).
 *   npm run test:telegram
 */
import { memoryStore } from '../src/lib/store.js'
import { publishedLabel, toTelegramHtml } from '../src/lib/formats.js'
import { fingerprint, sameStory } from '../src/lib/filters.js'
import { cleanTakeaway, withTakeaway } from '../src/lib/ai.js'
import { PRESETS } from '../src/lib/presets.js'
import { configFromEnv, dailyAllowance, inQuietHours, parseQuiet, pickBalanced, pickBest, runPoster, themeOf, themeRegexes } from '../src/lib/telegram.js'

let failures = 0
const ok = (c: unknown, m: string) => (console.log(`${c ? '✔' : '✘'} ${m}`), c || failures++)

const realFetch = globalThis.fetch
const calls: { method: string; body: any }[] = []
let mode: 'ok' | 'photo-fails' | 'rate-limit-once' = 'ok'
let rateLimited = false

globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input instanceof Request ? input.url : input)
  if (!url.startsWith('https://api.telegram.org/')) return realFetch(input, init)
  const method = url.split('/').pop()!
  const body = JSON.parse(init.body)
  calls.push({ method, body })
  const json = (status: number, obj: object) => new Response(JSON.stringify(obj), { status })
  if (mode === 'rate-limit-once' && !rateLimited) {
    rateLimited = true
    return json(429, { ok: false, description: 'Too Many Requests: retry after 1', parameters: { retry_after: 1 } })
  }
  if (mode === 'photo-fails' && method === 'sendPhoto') return json(400, { ok: false, description: 'Bad Request: wrong file identifier' })
  return json(200, { ok: true, result: { message_id: calls.length } })
}) as typeof fetch

const cfg = configFromEnv({ TELEGRAM_BOT_TOKEN: '123:TEST', TELEGRAM_CHAT_ID: '@test', TELEGRAM_CATEGORIES: 'all', TELEGRAM_MAX_PER_RUN: '3', TELEGRAM_MAX_AGE_MIN: '1440' })
const store = memoryStore()
;(store as any).persistent = true // pretend persistent for the test

// 1. first run seeds, sends nothing
let r = await runPoster(cfg, store, { dryRun: false })
ok(r.seeded && r.posted.length === 0 && calls.length === 0 && r.skipped > 0, `first run seeds ${r.skipped} existing stories, posts nothing`)

// 2. second run: nothing new
r = await runPoster(cfg, store, { dryRun: false })
ok(!r.seeded && r.posted.length === 0 && calls.length === 0, 'second run: nothing new → nothing sent')

// 3. backfill on a fresh store posts the newest N, oldest-first, with photo + buttons
const store2 = memoryStore()
;(store2 as any).persistent = true
r = await runPoster({ ...cfg, backfill: 2 }, store2, { dryRun: false })
ok(r.posted.length === 2 && calls.every((c) => c.method === 'sendPhoto'), `backfill=2 posts 2 photos`)
ok(calls[0]?.body.parse_mode === 'HTML' && calls[0]?.body.reply_markup?.inline_keyboard?.[0]?.length >= 1, 'HTML caption + inline buttons')
ok(calls.every((c) => c.body.caption.length <= 1024), 'captions ≤ 1024')
r = await runPoster({ ...cfg, backfill: 2 }, store2, { dryRun: false })
ok(r.posted.length === 0, 'already-posted stories are not re-sent')

// 4. photo failure → text fallback
calls.length = 0
mode = 'photo-fails'
const store3 = memoryStore()
;(store3 as any).persistent = true
r = await runPoster({ ...cfg, backfill: 1 }, store3, { dryRun: false })
ok(r.posted.length === 1 && calls.map((c) => c.method).join() === 'sendPhoto,sendMessage', 'photo rejected → falls back to sendMessage')

// 5. 429 → waits retry_after and retries
calls.length = 0
mode = 'rate-limit-once'
const store4 = memoryStore()
;(store4 as any).persistent = true
r = await runPoster({ ...cfg, backfill: 1 }, store4, { dryRun: false })
ok(r.posted.length === 1 && calls.length === 2, '429 retry_after honoured, then succeeds')

// 6. refuses to post without persistent store
let threw = false
try {
  await runPoster(cfg, memoryStore(), { dryRun: false })
} catch {
  threw = true
}
ok(threw, 'refuses to post without a persistent store')

// 7. upstream down → loud failure, not a silent green run
let upstreamDown = true
const prevFetch = globalThis.fetch
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input instanceof Request ? input.url : input)
  if (upstreamDown && url.includes('inshorts.com')) return new Response('blocked', { status: 503 })
  return prevFetch(input, init)
}) as typeof fetch
let msg = ''
try {
  await runPoster({ ...cfg, categories: ['science'] }, store, { dryRun: true })
} catch (e) {
  msg = (e as Error).message
}
ok(msg.startsWith('Could not load any stories'), `upstream down → throws ("${msg.slice(0, 60)}…")`)
upstreamDown = false

// 8. typo'd topic → loud failure
msg = ''
try {
  await runPoster({ ...cfg, categories: ['zzqxnotatopic'] }, store, { dryRun: true })
} catch (e) {
  msg = (e as Error).message
}
ok(msg.includes('no stories found'), 'unknown topic → throws with a helpful message')

// 9. one bad category among good ones → posts, but reports it
r = await runPoster({ ...cfg, categories: ['all', 'zzqxnotatopic'] }, store, { dryRun: true })
ok(r.sourceErrors?.length === 1 && r.candidates > 0, 'partial failure is reported in sourceErrors')

// pick=best: most keyword-relevant story wins, regardless of recency; result stays chronological
{
  const mk = (id: string, title: string, content = '', score = 400) => ({ id, title, content, score }) as any
  const items = [mk('a', 'Sensex, Nifty rally as RBI cuts repo rate'), mk('b', 'Minister inaugurates bridge'), mk('c', 'Mutual fund SIP inflows hit record', 'investors'), mk('d', 'Actor launches café')]
  const best = pickBest(items, ['sensex', 'nifty', 'rbi', 'repo rate', 'mutual fund', 'sip', 'investor'], 2)
  ok(best.map((x: any) => x.id).join(',') === 'a,c', `pick=best → ${best.map((x: any) => x.id).join(',')} (expected a,c)`)
  ok(configFromEnv({ TELEGRAM_PICK: 'best' }).pick === 'best' && configFromEnv({}).pick === 'newest', 'TELEGRAM_PICK parsed, default newest')
}

// freshness: a 10-hour-old story with more keywords loses to a 1-hour-old one with fewer
{
  const now = Date.parse('2026-12-11T09:00:00Z')
  const kw = ['sensex', 'nifty', 'rupee', 'rbi', 'gold', 'etf']
  const old = { id: 'old', title: 'Sensex, Nifty fall; rupee weakens as RBI acts', content: '', score: 400, publishedAt: '2026-12-10T23:00:00Z' } as any
  const fresh = { id: 'new', title: 'Gold ETFs slide', content: '', score: 400, publishedAt: '2026-12-11T08:00:00Z' } as any
  const [w] = pickBest([old, fresh], kw, 1, now)
  ok(w.id === 'new', `fresher story wins over stale one → ${w.id}`)
  const lbl = publishedLabel('2026-12-11T06:27:50Z', 'Asia/Kolkata')
  ok(lbl === '11 Dec, 11:57 AM IST', `published label → "${lbl}"`)
  ok(publishedLabel('2026-12-11T06:27:50Z', undefined) === null && publishedLabel('2026-12-11T06:27:50Z', 'Not/AZone') === null, 'no label without a valid zone')
}

{
  const base = { id: 'x', title: 'T', content: 'Body', categories: [], tags: [], source: { name: null, url: null }, publishedAt: null } as any
  ok(!toTelegramHtml({ ...base, subtitle: 'at mint: Tap to know more' }).includes('💡'), 'promo subtitle dropped')
  ok(toTelegramHtml({ ...base, subtitle: 'Its monthly players tripled to 15 mn in 5 months' }).includes('💡'), 'real subtitle kept')
}

// stream mode: posts oldest-first N per run and leaves the rest for later runs (nothing dropped)
{
  mode = 'ok'
  const st = memoryStore()
  const scfg = { ...configFromEnv({ TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '@x', TELEGRAM_CATEGORIES: 'all', TELEGRAM_PICK: 'stream', TELEGRAM_MAX_PER_RUN: '2', TELEGRAM_MAX_AGE_MIN: '600' }) }
  const persistent = { ...st, persistent: true }
  await runPoster(scfg, persistent, { dryRun: false }) // seeds
  const seededIds = new Set<string>()
  // un-mark 5 stories so they look new
  const probe = await runPoster(scfg, persistent, { dryRun: true })
  ok(probe.posted.length === 0, 'stream: nothing new right after seeding')
  calls.length = 0
  const fresh = memoryStore()
  const p2 = { ...fresh, persistent: true }
  await p2.setFlag('seeded:@x')
  const r1 = await runPoster(scfg, p2, { dryRun: false })
  const r2 = await runPoster(scfg, p2, { dryRun: false })
  r1.posted.forEach((x) => seededIds.add(x.id))
  ok(r1.posted.length === 2 && r2.posted.length === 2 && r2.posted.every((x) => !seededIds.has(x.id)), `stream: run1 ${r1.posted.length}, run2 ${r2.posted.length} different stories`)
  r2.posted.forEach((x) => seededIds.add(x.id))
  const r3 = await runPoster(scfg, p2, { dryRun: false })
  ok(r1.skipped === 0 && r3.posted.length === 2 && r3.posted.every((x) => !seededIds.has(x.id)), `stream: leftovers kept → run3 posts ${r3.posted.length} more`)
  // lock: a second concurrent run is turned away
  let held = false
  const locking = { ...p2, lock: async () => (held ? false : (held = true)), unlock: async () => void (held = false) }
  held = true
  const busy = await runPoster(scfg, locking, { dryRun: false })
  ok(busy.busy === true && busy.posted.length === 0, 'locked run → busy, posts nothing')
  held = false
  const free = await runPoster(scfg, locking, { dryRun: false })
  ok(!free.busy && !held, 'lock released after a run')
}

// quiet hours 23-8 IST
{
  const q = parseQuiet('23-8')
  const at = (iso: string) => inQuietHours(q, 'Asia/Kolkata', new Date(iso))
  ok(at('2026-12-11T17:31:00Z') && at('2026-12-11T02:29:00Z') && !at('2026-12-11T02:30:00Z') && !at('2026-12-11T17:29:00Z'),
    'quiet 23-8 IST: 23:01 & 07:59 quiet, 08:00 & 22:59 open')
  ok(parseQuiet('nonsense') === undefined && parseQuiet('8-8') === undefined, 'bad quiet hours ignored')
}

// daily budget paced over 08:00-23:00
{
  const q: [number, number] = [23, 8]
  const at = (h: number, m = 0) => dailyAllowance(30, q, h * 60 + m)
  ok(at(8) === 1 && at(15, 30) === 16 && at(22, 59) === 30 && dailyAllowance(0, q, 600) === Infinity, `allowance 08:00=${at(8)} 15:30=${at(15, 30)} 22:59=${at(22, 59)}`)
  const pairs: [string, string, string, string, boolean][] = [
    ['Equity MF inflows fall 79% to Rs 6,929 crore', 'Equity mutual fund inflows fell 79% to ₹6,929 crore in November, AMFI data showed, while SIP flows stayed steady.',
     'SIPs stable, equity fund inflows drop in November', 'SIP flows stayed steady in November even as equity mutual fund inflows fell 79% to ₹6,929 crore, AMFI data showed.', true],
    ['CSB Bank revises FD rates', 'CSB Bank has revised interest rates on fixed deposits below ₹3 crore, offering up to 7.25% for a 1-year tenure.',
     'Federal Bank, IOB Raise Term Deposit Rates', 'Federal Bank and Indian Overseas Bank increased interest rates on term deposits, offering up to 7.15% for regular depositors.', false],
  ]
  for (const [t1, c1, t2, c2, want] of pairs)
    ok(sameStory(fingerprint({ title: t1, content: c1 }), fingerprint({ title: t2, content: c2 })) === want, `sameStory "${t1}" vs "${t2}" → ${want}`)
}

// budget + repeats end-to-end with the mocked bot
{
  mode = 'ok'
  const st = { ...memoryStore(), persistent: true }
  await st.setFlag('seeded:@x')
  const bcfg = configFromEnv({ TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '@x', TELEGRAM_CATEGORIES: 'all', TELEGRAM_PICK: 'stream', TELEGRAM_MAX_PER_RUN: '5', TELEGRAM_MAX_AGE_MIN: '600', TELEGRAM_MAX_PER_DAY: '2' })
  const r1 = await runPoster(bcfg, st, { dryRun: false })
  const r2 = await runPoster(bcfg, st, { dryRun: false })
  ok(r1.posted.length + r2.posted.length <= 2 && r2.budget?.maxPerDay === 2, `max_per_day=2 → posted ${r1.posted.length}+${r2.posted.length}, budget ${JSON.stringify(r2.budget)}`)
  // a story already remembered (posted earlier) blocks the same news on a later run
  const st2 = { ...memoryStore(), persistent: true }
  await st2.setFlag('seeded:@x')
  const first = await runPoster({ ...bcfg, maxPerDay: 0, maxPerRun: 1 }, st2, { dryRun: false })
  const a = first.posted[0]
  const st3 = { ...memoryStore(), persistent: true }
  await st3.setFlag('seeded:@x')
  const prev = (await st2.recent())[0]
  await st3.remember([prev]) // remembered, but its id is NOT marked posted in st3
  const again = await runPoster({ ...bcfg, maxPerDay: 0, maxPerRun: 20 }, st3, { dryRun: false })
  ok(!!a && (again.repeats ?? 0) >= 1 && !again.posted.some((x) => x.id === a.id), `same news not posted twice (repeats=${again.repeats})`)
}

// themes: classification + balanced picking with a per-theme cap
{
  const P = PRESETS['wealth-building']
  const th = themeRegexes(P.themes)
  const mk = (id: string, title: string, content = '') => ({ id, title, content, score: 400, publishedAt: '2026-12-11T08:00:00Z' }) as any
  const cases: [string, string][] = [
    ["Sell parents' land, never take money from Indian investors: Startup CEO on rejecting ₹3-cr offer", 'startups'],
    ['RD vs PPF: Rs 12,500 monthly investment', 'personal-finance'],
    ['Abakkus Mutual Fund launches dynamic asset allocation fund', 'investing'],
    ['RBI tightens NBFC ownership checks', 'india-finance'],
  ]
  for (const [title, want] of cases) ok(themeOf(mk('x', title), th) === want, `theme "${title.slice(0, 40)}…" → ${themeOf(mk('x', title), th)}`)
  const items = [mk('a', 'SIP mutual fund returns'), mk('b', 'Mutual fund SIP inflows'), mk('c', 'Startup raises funding'), mk('d', 'PPF vs FD savings')]
  const now = Date.parse('2026-12-11T08:10:00Z')
  const capped = pickBalanced(items, P.filters.keywords!, 4, { themes: th, counts: { investing: 6 }, maxPerTheme: 6, now })
  ok(!capped.picked.some((x) => x.id === 'a' || x.id === 'b'), `theme at cap (investing 6/6) → ${capped.picked.map((x) => x.id).join(',')}`)
  const mixed = pickBalanced(items, P.filters.keywords!, 2, { themes: th, counts: {}, maxPerTheme: 6, now })
  const ts = mixed.picked.map((x) => mixed.themeOf.get(x.id))
  ok(new Set(ts).size === 2, `2 slots → 2 different themes (${ts.join(',')})`)
}

// a story with a real 💡 line beats an equally relevant one without
{
  const P = PRESETS['wealth-building']
  const th = themeRegexes(P.themes)
  const base = { score: 400, publishedAt: '2026-12-11T08:00:00Z', content: 'SIP mutual fund' }
  const items = [{ ...base, id: 'promo', title: 'Mutual fund SIP inflows rise', subtitle: 'at mint: Tap to know more' }, { ...base, id: 'ctx', title: 'Mutual fund SIP inflows climb', subtitle: 'SIP flows hit a record ₹31,965 crore' }] as any
  const { picked } = pickBalanced(items, P.filters.keywords!, 1, { themes: th, counts: {}, maxPerTheme: 6, now: Date.parse('2026-12-11T08:10:00Z') })
  ok(picked[0]?.id === 'ctx', `real 💡 line preferred → ${picked[0]?.id}`)
}

// AI takeaway: fills missing 💡 lines, never invents numbers, never breaks posting
{
  const story = { id: 'fd', title: 'CSB Bank revises FD rates', content: 'CSB Bank revised FD rates, offering up to 7.25% for a 1-year tenure on deposits below ₹3 crore.', subtitle: 'at mint: Tap to know more' } as any
  const ai = { url: 'https://ai.test/v1/chat/completions', key: 'k', model: 'm', timeoutMs: 1000 }
  const reply = (text: string, status = 200) => (async () => new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status })) as any
  const good = await withTakeaway(story, ai, reply('Savers can lock in up to 7.25% for a year with this FD'))
  ok(good.subtitle === 'Savers can lock in up to 7.25% for a year with this FD.', `AI line used → "${good.subtitle}"`)
  ok((await withTakeaway(story, ai, reply('Rates jump to 9.5% next month'))).subtitle === story.subtitle, 'invented number (9.5) rejected')
  ok((await withTakeaway(story, ai, reply('x', 500))).subtitle === story.subtitle, 'AI error → post unchanged')
  ok((await withTakeaway(story, ai, (async () => { throw new Error('down') }) as any)).subtitle === story.subtitle, 'AI down → post unchanged')
  const real = { ...story, subtitle: 'Senior citizens get 0.5% more' }
  let called = false
  await withTakeaway(real, ai, (async () => ((called = true), new Response('{}'))) as any)
  ok(!called, 'real 💡 line kept, AI not called')
  ok(cleanTakeaway('"Takeaway: Good for savers"', story) === 'Good for savers.', 'quotes/labels stripped')
}

// AI model auto-pick and retry when the configured model is retired
{
  const story = { id: 'fd2', title: 'CSB Bank revises FD rates', content: 'CSB Bank revised FD rates, offering up to 7.25% for a 1-year tenure.', subtitle: null } as any
  const used: string[] = []
  const fake = (async (input: any, init?: any) => {
    const url = String(input)
    if (url.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'whisper-large-v3' }, { id: 'meta-llama/llama-guard-4-12b' }, { id: 'openai/gpt-oss-120b' }, { id: 'qwen/qwen3-32b' }] }))
    const model = JSON.parse(init.body).model
    used.push(model)
    if (model === 'retired-model') return new Response(JSON.stringify({ error: { code: 'model_not_found', message: 'does not exist' } }), { status: 404 })
    return new Response(JSON.stringify({ choices: [{ message: { content: 'FD savers get up to 7.25% for one year' } }] }))
  }) as any
  const auto = await withTakeaway(story, { url: 'https://ai2.test/v1/chat/completions', key: 'k', model: '', timeoutMs: 1000 }, fake)
  ok(used[0] === 'openai/gpt-oss-120b' && !!auto.subtitle, `auto-picked ${used[0]} (skipped whisper/guard)`)
  used.length = 0
  const retried = await withTakeaway(story, { url: 'https://ai3.test/v1/chat/completions', key: 'k', model: 'retired-model', timeoutMs: 1000 }, fake)
  ok(used.join('>') === 'retired-model>openai/gpt-oss-120b' && !!retried.subtitle, `retired model → retried with ${used[1]}`)
}

// health-wellness preset: keeps health/discovery/medtech, drops policy/insurance/unrelated noise, balances themes
{
  const P = PRESETS['health-wellness']
  ok(!!P && P.categories.includes('health') && P.categories.includes('science'), 'health-wellness preset defined')
  const th = themeRegexes(P.themes)
  const mk = (id: string, title: string, content = '', cats = ['health']) => ({ id, title, content, categories: cats, tags: cats, score: 400, imageUrl: 'https://img.test/a.jpg', publishedAt: '2026-12-27T08:00:00Z', timestamp: Date.parse('2026-12-27T08:00:00Z') }) as any
  const { applyFilters } = await import('../src/lib/filters.js')
  const pool = [
    mk('edible', 'Scientists create noodle-like battery that can be eaten', 'Edible battery powers medical devices implanted inside the body.', ['science', 'technology']),
    mk('death-ai', 'AI model predicts risk of death from one photo', 'Assesses facial features for heart disease and diabetes.', ['science', 'technology']),
    mk('joint', 'Why should you prioritise joint health before turning 40?', 'Muscle strengthening protects cartilage and lowers arthritis risk.', ['health']),
    mk('bill', 'Parent Care Leave Bill introduced in Rajya Sabha', 'Employees caring for parents aged 60 or older.', ['health']),
    mk('ins', 'Insurance claims, card rewards and airfares in focus in 2026', 'Rejected health insurance claim despite premiums.', ['health', 'business']),
    mk('fish', '49-year-old paddlefish recaptured 31 years after tagging', 'Missouri angler caught a 57-pound paddlefish.', ['science']),
    mk('sc', "Supreme Court's landmark judgments and interventions in 2026", 'Food warning labels and menstrual hygiene rights.', ['health']),
    mk('ha', 'New AI tool can spot heart attack risks in advance', 'Detects cardiovascular disease patterns years earlier.', ['health', 'technology']),
    mk('bear', 'Himalayan black bears get special winter diet at Dachigam centre', 'Zoo staff prepare seasonal fruit diet.', ['environment', 'science']),
    mk('cover', 'Delhi notifies ₹2 lakh health cover for construction workers', 'Government welfare scheme launched.', ['health']),
  ]
  const kept = applyFilters(pool, P.filters)
  ok(kept.map((x: any) => x.id).join(',') === 'edible,death-ai,joint,ha', `health-wellness filters cleanly → ${kept.map((x: any) => x.id).join(',')}`)
  const balanced = pickBalanced(kept, P.filters.keywords!, 3, { themes: th, counts: {}, maxPerTheme: 1, now: Date.parse('2026-12-27T08:10:00Z') })
  const themes = balanced.picked.map((x) => balanced.themeOf.get(x.id))
  ok(balanced.picked.length === 2 || new Set(themes).size === balanced.picked.length, `health-wellness themes distinct → ${themes.join(',')}`)
}

// card style config parsed properly
{
  const cardCfg = configFromEnv({ TELEGRAM_STYLE: 'card', TELEGRAM_CARD_BRAND: 'Timeless Enclave' })
  ok(cardCfg.style === 'card' && cardCfg.cardBrand === 'Timeless Enclave', 'TELEGRAM_STYLE=card and TELEGRAM_CARD_BRAND parsed')
  ok(configFromEnv({}).style === 'default', 'TELEGRAM_STYLE defaults to default')
}

console.log(failures ? `\n${failures} failed` : '\nAll telegram checks passed')
process.exit(failures ? 1 : 0)
