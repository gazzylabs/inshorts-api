/**
 * Live smoke test against the real Inshorts upstream (in-process, no server).
 *   npm run smoke
 * Asserts: every category resolves, pages don't overlap, results are newest-first.
 */
import app from '../src/app.js'
import { CATEGORIES } from '../src/lib/categories.js'

let failures = 0
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? '✔' : '✘'} ${msg}`)
  if (!cond) failures++
}

async function get(path: string, init?: RequestInit) {
  const res = await app.request(path, init)
  const type = res.headers.get('content-type') ?? ''
  return { status: res.status, type, body: type.includes('json') ? await res.json() : await res.text(), headers: res.headers }
}
type A = { id: string; timestamp: number; title: string }
const ids = (b: any): string[] => (b?.data?.articles ?? []).map((a: A) => a.id)
const sortedDesc = (b: any) => {
  const ts = (b?.data?.articles ?? []).map((a: A) => a.timestamp)
  return ts.every((t: number, i: number) => i === 0 || ts[i - 1] >= t)
}

// health
const h = await get('/health')
ok(h.status === 200 && h.body.upstream.articles > 0, `health ok (${h.body.upstream?.latencyMs}ms)`)

// latest with cursor pagination
const p1 = await get('/v1/news/all?limit=20')
ok(p1.status === 200 && ids(p1.body).length >= 15, `latest page1 → ${ids(p1.body).length} articles`)
ok(sortedDesc(p1.body), 'latest newest-first')
const p2 = await get(`/v1/news/all?limit=20&cursor=${p1.body.pagination.nextCursor}`)
const overlap = ids(p1.body).filter((x) => ids(p2.body).includes(x)).length
ok(ids(p2.body).length >= 15 && overlap === 0, `latest cursor page2 → ${ids(p2.body).length}, overlap ${overlap}`)
const pg2 = await get('/v1/news/all?limit=20&page=2')
ok(ids(pg2.body).filter((x) => ids(p1.body).includes(x)).length === 0 && ids(pg2.body).length >= 15, 'latest page=2 walking works, no overlap')
const big = await get('/v1/news/all?limit=100')
ok(ids(big.body).length >= 90 && new Set(ids(big.body)).size === ids(big.body).length, `limit=100 → ${ids(big.body).length} unique`)

// no gaps: 5 cursor pages of 20 == one limit=100 request
{
  const ref = ids((await get('/v1/news/all?limit=100')).body)
  let walked: string[] = []
  let cur = ''
  for (let i = 0; i < 5; i++) {
    const r = await get(`/v1/news/all?limit=20${cur ? `&cursor=${cur}` : ''}`)
    walked = walked.concat(ids(r.body))
    cur = r.body.pagination.nextCursor
  }
  const missing = ref.filter((x) => !walked.includes(x)).length
  ok(walked.length === 100 && new Set(walked).size === 100 && missing <= 2, `cursor walk 5×20: ${walked.length} unique, ${missing} gaps vs limit=100`)
}

// top + trending
const top = await get('/v1/news/top?limit=10')
ok(ids(top.body).length >= 8, `top → ${ids(top.body).length}`)
const tr1 = await get('/v1/news/trending?limit=10')
const tr2 = await get('/v1/news/trending?limit=10&page=2')
ok(ids(tr1.body).length === 10 && ids(tr2.body).filter((x) => ids(tr1.body).includes(x)).length === 0, 'trending page 1/2 distinct')

// every category, en
for (const c of CATEGORIES) {
  const r = await get(`/v1/news/${c.slug}?limit=15`)
  ok(r.status === 200 && ids(r.body).length >= 10 && sortedDesc(r.body), `en/${c.slug} → ${ids(r.body).length} articles, total ${r.body.pagination?.total}`)
}
// category paging
const t1 = await get('/v1/news/technology?limit=15&page=1')
const t2 = await get('/v1/news/technology?limit=15&page=2')
ok(ids(t2.body).length === 15 && ids(t2.body).filter((x) => ids(t1.body).includes(x)).length === 0, 'technology page1/page2 distinct')
// hindi categories
for (const c of CATEGORIES.filter((c) => c.hindi)) {
  const r = await get(`/v1/news/${c.slug}?lang=hi&limit=5`)
  ok(r.status === 200 && ids(r.body).length >= 3, `hi/${c.slug} → ${ids(r.body).length}`)
}
ok(ids((await get('/v1/news/all?lang=hi&limit=10')).body).length >= 8, 'hi latest')

// aliases & topics
ok(ids((await get('/v1/news/india?limit=5')).body).length === 5, 'alias india → national')
ok(ids((await get('/v1/news/finance?limit=5')).body).length === 5, 'topic finance → FINANCE')
ok(ids((await get('/v1/news/cricket?limit=5')).body).length === 5, 'free topic: cricket')
const topics = await get('/v1/topics')
ok(topics.body.data?.topics?.length > 5, `topics → ${topics.body.data?.topics?.length}`)

// search
const s = await get('/v1/search?q=india')
ok(s.status === 200 && s.body.data.count > 0, `search india → ${s.body.data?.count} (scanned ${s.body.meta?.scannedRecentArticles})`)
const none = await get('/v1/search?q=zzqxwvnonsense')
ok(none.status === 200 && none.body.data.count === 0, 'search nonsense → 0')

// article by id + slug
const first = p1.body.data.articles[0]
const byId = await get(`/v1/articles/${first.id}`)
ok(byId.status === 200 && byId.body.data.id === first.id, `article by id ${first.id}`)
const bySlug = await get(`/v1/articles/${encodeURIComponent(first.slug)}`)
ok(bySlug.status === 200 && bySlug.body.data.id === first.id, 'article by slug')
ok((await get('/v1/articles/doesnotexist-0')).status === 404, 'missing article → 404')
const byUrl = await get(`/v1/articles/${encodeURIComponent(first.inshortsUrl)}`)
ok(byUrl.status === 200 && byUrl.body.data.id === first.id, 'article by inshorts.com URL')
ok((await get('/v1/news/50%25?limit=1')).status < 500, 'odd path chars (%) do not 500')

// formats
const rss = await get('/v1/rss/sports?limit=5')
ok(rss.status === 200 && rss.type.includes('rss') && (rss.body as string).split('<item>').length === 6, 'rss sports 5 items')
const tg = await get('/v1/news/top?format=telegram&limit=3')
ok(tg.body.data?.messages?.length === 3 && tg.body.data.messages.every((m: any) => m.caption.length <= 1024), 'telegram payloads ≤1024 chars')
const jf = await get('/v1/news/world?format=jsonfeed&limit=3')
ok(jf.body.version?.includes('jsonfeed') && jf.body.items.length === 3, 'jsonfeed')
const dg = await get('/v1/digest?categories=national,sports,technology&per=2')
ok(dg.body.data?.sections?.length === 3 && dg.body.data.sections.every((x: any) => x.articles.length === 2), 'digest 3×2')

// telegram preview & auth
const prev = await get('/v1/telegram/preview?category=technology&limit=3')
ok(prev.status === 200 && prev.body.data.dryRun === true, `telegram preview → ${prev.body.data?.preview?.length ?? 0} previews`)
ok((await get('/v1/telegram/run', { method: 'POST' })).status >= 401, 'telegram run requires secret')

// ---------- filters ----------
const arts = (b: any) => (b?.data?.articles ?? []) as any[]
const norm = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '')
{
  const multi = await get('/v1/news?category=business,startup,technology&limit=30')
  const cats = new Set(arts(multi.body).flatMap((a) => a.categories))
  ok(multi.status === 200 && arts(multi.body).length === 30 && sortedDesc(multi.body) && multi.body.meta.mode === 'window', `multi-category merge (${[...cats].slice(0, 5).join(',')}…)`)

  const ex = await get('/v1/news?category=business&exclude=technology,politics&limit=30&scan=100')
  ok(arts(ex.body).length > 0 && arts(ex.body).every((a) => !a.categories.concat(a.tags).map(norm).some((t: string) => ['technology', 'politics'].includes(t))), `exclude=technology,politics → ${arts(ex.body).length}, none excluded`)

  const tg = await get('/v1/news?category=business,technology&tags=startup&limit=20&scan=100')
  ok(arts(tg.body).every((a) => a.categories.concat(a.tags).map(norm).includes('startup')), `tags=startup → ${arts(tg.body).length}, all tagged`)

  const kw = await get('/v1/news?category=business,finance&keywords=rbi,bank,market&limit=20&scan=100')
  ok(arts(kw.body).length > 0 && arts(kw.body).every((a) => /(?<![\p{L}\p{N}])(rbi|bank|market)/iu.test(`${a.title} ${a.subtitle ?? ''} ${a.content}`)), `keywords=rbi,bank,market → ${arts(kw.body).length}`)

  const exk = await get('/v1/news?category=business&exclude_keywords=crore,india&limit=30&scan=100')
  ok(arts(exk.body).every((a) => !/(?<![\p{L}\p{N}])(crore|india)(?![\p{L}\p{N}])/iu.test(`${a.title} ${a.subtitle ?? ''} ${a.content}`)), `exclude_keywords → ${arts(exk.body).length}, none mention them`)

  const src0 = arts((await get('/v1/news/business?limit=20')).body)[0]?.source?.name as string
  const src = await get(`/v1/news?category=business&sources=${encodeURIComponent(src0)}&limit=10&scan=100`)
  ok(arts(src.body).length > 0 && arts(src.body).every((a) => a.source.name === src0), `sources=${src0} → ${arts(src.body).length}`)
  const exsrc = await get(`/v1/news?category=business&exclude_sources=${encodeURIComponent(src0)}&limit=30&scan=100`)
  ok(arts(exsrc.body).every((a) => a.source.name !== src0), 'exclude_sources')

  const hrs = await get('/v1/news?category=business&hours=3&limit=50')
  ok(arts(hrs.body).every((a) => Date.now() - a.timestamp <= 3 * 3600_000 + 60_000), `hours=3 → ${arts(hrs.body).length}, all within 3h`)
  const until = Date.now() - 6 * 3600_000
  const unt = await get(`/v1/news?category=business&until=${until}&limit=10&scan=100`)
  ok(arts(unt.body).every((a) => a.timestamp < until), `until → ${arts(unt.body).length}, all older`)

  const img = await get('/v1/news?category=business&has_image=true&limit=20')
  ok(arts(img.body).every((a) => a.imageUrl), 'has_image=true')

  const pop = await get('/v1/news?category=business,world&sort=popular&limit=20')
  const sc = arts(pop.body).map((a) => a.score ?? 0)
  ok(sc.every((x, i) => i === 0 || sc[i - 1] >= x), 'sort=popular (score desc)')
  const old = await get('/v1/news?category=business&sort=oldest&limit=20&scan=60')
  const ot = arts(old.body).map((a) => a.timestamp)
  ok(ot.every((x, i) => i === 0 || ot[i - 1] <= x), 'sort=oldest')

  const fl = await get('/v1/news/top?fields=title,source&limit=3')
  ok(arts(fl.body).every((a) => Object.keys(a).sort().join() === 'source,title'), 'fields= sparse fieldset')

  const dd = await get('/v1/news?category=all,top,trending&dedupe=true&limit=100&scan=100')
  const titles = arts(dd.body).map((a) => a.title)
  ok(new Set(titles).size === titles.length, `dedupe → ${titles.length} unique titles`)

  const pg1 = await get('/v1/news?category=business,finance&keywords=bank&limit=5&page=1&scan=100')
  const pg2 = await get('/v1/news?category=business,finance&keywords=bank&limit=5&page=2&scan=100')
  ok(ids(pg2.body).every((x) => !ids(pg1.body).includes(x)), 'filtered paging page1/page2 distinct')

  const pr = await get('/v1/presets')
  ok(pr.body.data.presets.some((p: any) => p.slug === 'wealth'), `presets → ${pr.body.data.presets.map((p: any) => p.slug).join(',')}`)
  const w = await get('/v1/news?preset=wealth&limit=20')
  ok(w.status === 200 && arts(w.body).length >= 10 && w.body.data.preset === 'wealth', `preset=wealth → ${arts(w.body).length} (${w.body.data.categories.map((c: any) => c.key).join(',')})`)
  const bw = await get('/v1/news?preset=business-wealth&limit=40')
  ok(bw.status === 200 && arts(bw.body).length >= 10 && arts(bw.body).every((x: any) => !/\b(sensex|nifty|mutual funds?|sips?)\b/i.test(x.title + ' ' + x.content)), `preset=business-wealth → ${arts(bw.body).length}, no market ticks or fund flows`)
  const wb = await get('/v1/news?preset=wealth-building&hours=48&limit=60')
  const wbArts = arts(wb.body)
  ok(wb.status === 200 && wbArts.length >= 10 && wbArts.every((x: any) => !/\b(fraud|scam|arrest(ed)?|police|sensex|nifty)\b/i.test(x.title + ' ' + x.content)), `preset=wealth-building → ${wbArts.length}, no scams/crime/ticks`)
  const lo = await get('/v1/news?preset=wealth-building&hours=48&limit=60&min_relevance=0')
  ok(arts(lo.body).length >= wbArts.length, `min_relevance=0 widens (${arts(lo.body).length} ≥ ${wbArts.length})`)
  const idp = await get('/v1/news?preset=ideas&limit=40')
  const idArts = arts(idp.body)
  ok(idp.status === 200 && idArts.length >= 10 && idArts.every((x: any) => !/\b(sensex|nifty)\b/i.test(x.title + ' ' + x.content) && !x.categories.some((c: string) => ['politics', 'sports', 'entertainment', 'hatke'].includes(c))), `preset=ideas → ${idArts.length}, no market ticks or excluded sections`)
  const wo = await get('/v1/news?preset=wealth&keywords=gold,silver&limit=20&hours=72')
  ok(arts(wo.body).every((a) => /(?<![\p{L}\p{N}])(gold|silver)/iu.test(`${a.title} ${a.subtitle ?? ''} ${a.content}`)), `preset override keywords=gold,silver → ${arts(wo.body).length}`)
  ok((await get('/v1/news?preset=nope')).status === 400, 'unknown preset → 400')
  ok(ids((await get('/v1/news/banking?limit=5')).body).length === 5, 'alias banking → BANKS___FINANCIALS')
  ok(ids((await get('/v1/news/personal_finance?limit=5')).body).length >= 3, 'alias personal_finance → PERSONAL_FINANCE')

  const csv = await get('/v1/news?preset=markets&format=csv&limit=5')
  const rows = (csv.body as string).trim().split('\r\n')
  ok(csv.type.includes('text/csv') && rows[0].startsWith('publishedAt,title') && rows.length >= 2, `csv → ${rows.length - 1} rows`)
  const rssP = await get('/v1/rss?preset=wealth&limit=5')
  ok(rssP.type.includes('rss') && (rssP.body as string).includes('<item>'), 'rss?preset=wealth')
  const sf = await get('/v1/search?q=bank&sources=' + encodeURIComponent(src0))
  ok(sf.status === 200 && arts(sf.body).every((a) => a.source.name === src0), 'search + filters')
  const dgf = await get('/v1/digest?categories=business,technology&per=3&exclude=politics')
  ok(dgf.body.data.sections.length === 2, 'digest + filters')
  ok((await get('/v1/news?category=a,b,c,d,e,f,g,h,i')).status === 400, 'too many categories → 400')
}

// validation
ok((await get('/v1/news/all?limit=999')).status === 400, 'limit validation')
ok((await get('/v1/news/all?lang=fr')).status === 400, 'lang validation')
ok((await get('/v1/nope')).status === 404, '404 json')

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
