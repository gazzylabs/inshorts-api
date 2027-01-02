import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import { listCategories } from './lib/categories.js'
import { applyFilters, project, type Filters, type Sort } from './lib/filters.js'
import { telegramPayload, toCsv, toJsonFeed, toRss } from './lib/formats.js'
import { getArticle, getDigest, MAX_CATEGORIES, MAX_SCAN, queryNews, search } from './lib/news.js'
import { listPresets, PRESETS } from './lib/presets.js'
import { memoryStore, storeFromEnv } from './lib/store.js'
import { configFromEnv, localClock, runPoster } from './lib/telegram.js'
import { LANGS, type Article, type Lang } from './lib/types.js'
import { fetchFeed, fetchTrendingTopics, UpstreamError } from './lib/upstream.js'
import { docsHtml, openapi } from './openapi.js'

export const VERSION = '1.1.0'

const app = new Hono()

// ---------- helpers ----------

const envOf = (c: Context): Record<string, string | undefined> => ({
  ...((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {}),
  ...((c.env as Record<string, string | undefined>) ?? {}),
})

const bad = (message: string) => new HTTPException(400, { message })

function lang(c: Context): Lang {
  const l = (c.req.query('lang') ?? 'en').toLowerCase()
  if (!LANGS.includes(l as Lang)) throw bad(`lang must be one of: ${LANGS.join(', ')}`)
  return l as Lang
}

function int(c: Context, name: string, def: number, min: number, max: number): number {
  const v = c.req.query(name)
  if (v == null || v === '') return def
  const n = Number(v)
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name} must be an integer between ${min} and ${max}`)
  return n
}

function time(c: Context, name: string): number | undefined {
  const v = c.req.query(name)
  if (!v) return undefined
  const n = /^\d+$/.test(v) ? Number(v) * (v.length <= 10 ? 1000 : 1) : Date.parse(v)
  if (!Number.isFinite(n)) throw bad(`${name} must be a unix timestamp or ISO date`)
  return n
}

/** Comma-separated list param; repeated params are merged too (?tags=a&tags=b). */
function list(c: Context, ...names: string[]): string[] | undefined {
  const vals = names.flatMap((n) => c.req.queries(n) ?? [])
  if (!vals.length) return undefined
  const out = vals.flatMap((v) => v.split(',')).map((s) => s.trim()).filter(Boolean)
  return out.length ? out : undefined
}

const truthy = (v?: string) => !!v && /^(1|true|yes|on)$/i.test(v)
const flag = (c: Context, name: string) => (c.req.query(name) == null ? undefined : truthy(c.req.query(name)))

/** Constant-time string comparison (runtime-agnostic, no node:crypto needed). */
function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a)
  const eb = new TextEncoder().encode(b)
  let diff = ea.length ^ eb.length
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0)
  return diff === 0
}

function cache(c: Context, seconds: number) {
  // With API keys on, never let a shared CDN cache serve a keyed response to keyless callers.
  if (envOf(c).API_KEYS?.trim()) {
    c.header('Cache-Control', `private, max-age=${Math.min(seconds, 60)}`)
    c.header('Vary', 'x-api-key')
    return
  }
  c.header('Cache-Control', `public, max-age=${Math.min(seconds, 60)}, s-maxage=${seconds}, stale-while-revalidate=${seconds * 5}`)
}

const FORMATS = ['json', 'rss', 'jsonfeed', 'csv', 'telegram'] as const
type Format = (typeof FORMATS)[number]
function format(c: Context, def: Format = 'json'): Format {
  const f = (c.req.query('format') ?? def).toLowerCase()
  if (!(FORMATS as readonly string[]).includes(f)) throw bad(`format must be one of: ${FORMATS.join(', ')}`)
  return f as Format
}

function sortParam(c: Context, def: Sort = 'newest'): Sort {
  const s = (c.req.query('sort') ?? def).toLowerCase()
  if (!['newest', 'oldest', 'popular'].includes(s)) throw bad('sort must be newest, oldest or popular')
  return s as Sort
}

/** Reads preset + every filter param. Explicit params override the preset. */
function readQuery(c: Context) {
  const presetName = c.req.query('preset')
  const preset = presetName ? PRESETS[presetName.toLowerCase()] : undefined
  if (presetName && !preset) throw bad(`Unknown preset "${presetName}". Available: ${Object.keys(PRESETS).join(', ')}`)

  const hours = c.req.query('hours') ? int(c, 'hours', 24, 1, 24 * 30) : undefined
  const since = time(c, 'since') ?? (hours ? Date.now() - hours * 3600_000 : undefined)
  const pf = preset?.filters ?? {}
  const filters: Filters = {
    exclude: list(c, 'exclude', 'exclude_categories') ?? pf.exclude,
    tags: list(c, 'tags') ?? pf.tags,
    keywords: list(c, 'keywords') ?? pf.keywords,
    minRelevance: c.req.query('min_relevance') ? int(c, 'min_relevance', 0, 0, 50) : pf.minRelevance,
    excludeKeywords: list(c, 'exclude_keywords') ?? pf.excludeKeywords,
    sources: list(c, 'sources') ?? pf.sources,
    excludeSources: list(c, 'exclude_sources') ?? pf.excludeSources,
    since,
    until: time(c, 'until'),
    important: flag(c, 'important') ?? pf.important,
    hasImage: flag(c, 'has_image') ?? pf.hasImage,
    dedupe: flag(c, 'dedupe') ?? pf.dedupe,
  }
  return { preset: presetName?.toLowerCase(), presetCategories: preset?.categories, filters }
}

function render(c: Context, f: Format, title: string, articles: Article[], json: Record<string, unknown>) {
  const selfUrl = c.req.url
  if (f === 'rss')
    return c.body(toRss({ title, selfUrl, description: `${title} — short news in 60 words`, articles }), 200, {
      'Content-Type': 'application/rss+xml; charset=utf-8',
    })
  if (f === 'jsonfeed') return c.json(toJsonFeed({ title, selfUrl, articles }))
  if (f === 'csv')
    return c.body(toCsv(articles), 200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'inline; filename="news.csv"' })
  if (f === 'telegram') {
    const opts = { hashtags: c.req.query('hashtags') !== 'false', footer: c.req.query('footer') || undefined, subtitle: c.req.query('subtitle') !== 'false' }
    return c.json({ success: true, data: { messages: articles.map((a) => ({ id: a.id, ...telegramPayload(a, opts) })) } })
  }
  const fields = list(c, 'fields')
  const data = json.data as Record<string, unknown> | undefined
  if (fields && data?.articles) data.articles = project(data.articles as Article[], fields)
  return c.json({ success: true, ...json })
}

// ---------- middleware ----------

app.use('*', cors({ origin: '*', allowMethods: ['GET', 'POST', 'OPTIONS'], maxAge: 86400 }))

app.use('/v1/*', async (c, next) => {
  const keys = envOf(c).API_KEYS?.split(',').map((k) => k.trim()).filter(Boolean)
  if (keys?.length && !c.req.path.startsWith('/v1/telegram/run')) {
    const key = c.req.header('x-api-key') ?? c.req.query('key')
    if (!key || !keys.some((k) => safeEqual(k, key))) throw new HTTPException(401, { message: 'Missing or invalid API key (x-api-key header or ?key=)' })
  }
  await next()
  c.header('X-Powered-By', `inshorts-api/${VERSION}`)
})

// ---------- meta ----------

app.get('/', (c) => {
  const base = new URL(c.req.url).origin
  cache(c, 3600)
  return c.json({
    name: 'Inshorts News API',
    version: VERSION,
    description: 'Free, fast, universal news API: Inshorts 60-word news by category, topic, preset and filters — as JSON, RSS, JSON Feed, CSV or chat-ready messages.',
    docs: `${base}/docs`,
    openapi: `${base}/openapi.json`,
    examples: {
      latest: `${base}/v1/news`,
      top: `${base}/v1/news/top`,
      trending: `${base}/v1/news/trending`,
      category: `${base}/v1/news/technology?limit=10`,
      multiCategory: `${base}/v1/news?category=business,startup&exclude=politics`,
      preset: `${base}/v1/news?preset=wealth&limit=20`,
      keywords: `${base}/v1/news?category=business&keywords=ipo,sensex,nifty&hours=24`,
      sources: `${base}/v1/news?category=finance&sources=Reuters,Moneycontrol`,
      hindi: `${base}/v1/news/sports?lang=hi`,
      search: `${base}/v1/search?q=gold+price`,
      article: `${base}/v1/articles/{id-or-slug-or-url}`,
      digest: `${base}/v1/digest?categories=national,business,technology&per=3`,
      rss: `${base}/v1/rss/technology`,
      csv: `${base}/v1/news?preset=markets&format=csv`,
      presets: `${base}/v1/presets`,
      categories: `${base}/v1/categories`,
      topics: `${base}/v1/topics`,
      health: `${base}/health`,
    },
    disclaimer: 'Unofficial. Content belongs to Inshorts and the original publishers; every article links its source.',
  })
})

app.get('/openapi.json', (c) => {
  cache(c, 3600)
  return c.json(openapi(new URL(c.req.url).origin))
})
app.get('/docs', (c) => c.html(docsHtml('/openapi.json')))
app.get('/favicon.ico', (c) => c.body(null, 204))

app.get('/health', async (c) => {
  const t0 = Date.now()
  c.header('Cache-Control', 'no-store')
  try {
    const { items } = await fetchFeed('en', 'all_news', 5)
    return c.json(
      {
        success: true,
        status: items.length ? 'ok' : 'degraded',
        upstream: { reachable: true, articles: items.length, latencyMs: Date.now() - t0, newest: items[0]?.created_at ? new Date(items[0].created_at).toISOString() : null },
        version: VERSION,
      },
      items.length ? 200 : 503,
    )
  } catch (e) {
    return c.json({ success: false, status: 'down', upstream: { reachable: false, error: (e as Error).message }, version: VERSION }, 503)
  }
})

// ---------- v1 ----------

app.get('/v1/categories', (c) => {
  cache(c, 86400)
  const l = lang(c)
  return c.json({ success: true, data: { lang: l, categories: listCategories(l) } })
})

app.get('/v1/presets', (c) => {
  cache(c, 86400)
  return c.json({ success: true, data: { presets: listPresets() } })
})

app.get('/v1/topics', async (c) => {
  const l = lang(c)
  const topics = await fetchTrendingTopics(l)
  cache(c, 1800)
  return c.json({
    success: true,
    data: {
      lang: l,
      topics: topics.map((t) => ({
        tag: t.tag,
        label: t.label,
        type: t.type === 'NEWS_CATEGORY' ? 'category' : 'topic',
        imageUrl: t.image_url ?? null,
        url: `/v1/news/${encodeURIComponent(t.tag)}${l === 'en' ? '' : `?lang=${l}`}`,
      })),
    },
  })
})

async function newsHandler(c: Context, pathCategory?: string, defaultFormat: Format = 'json', defaultLimit = 10) {
  const l = lang(c)
  const f = format(c, defaultFormat)
  const { preset, presetCategories, filters } = readQuery(c)
  const categories = pathCategory ? pathCategory.split(',') : (list(c, 'category', 'categories') ?? presetCategories ?? ['all'])
  if (categories.length > MAX_CATEGORIES) throw bad(`at most ${MAX_CATEGORIES} categories per request`)

  const result = await queryNews({
    lang: l,
    categories,
    limit: int(c, 'limit', defaultLimit, 1, 100),
    page: int(c, 'page', 1, 1, 1000),
    cursor: c.req.query('cursor') || undefined,
    filters,
    sort: sortParam(c),
    scan: c.req.query('scan') ? int(c, 'scan', 100, 10, MAX_SCAN) : undefined,
  })
  cache(c, 60)
  const label = preset ? PRESETS[preset].label : result.categories.map((x) => x.label).join(' + ') || categories.join(', ')
  return render(c, f, `Inshorts — ${label}`, result.articles, {
    data: {
      lang: l,
      preset: preset ?? null,
      category: result.categories.length === 1 ? result.categories[0] : null,
      categories: result.categories,
      count: result.articles.length,
      articles: result.articles,
    },
    pagination: result.pagination,
    meta: { mode: result.meta.mode, scanned: result.meta.scanned, ...(result.meta.errors.length ? { warnings: result.meta.errors } : {}) },
  })
}

app.get('/v1/news', (c) => newsHandler(c))
app.get('/v1/news/:category', (c) => newsHandler(c, c.req.param('category')))
app.get('/v1/rss/:category', (c) => newsHandler(c, c.req.param('category').replace(/\.(xml|rss)$/, ''), 'rss', 25))
app.get('/v1/rss', (c) => newsHandler(c, undefined, 'rss', 25))

app.get('/v1/search', async (c) => {
  const q = (c.req.query('q') ?? '').trim()
  if (q.length < 2) throw bad('q must be at least 2 characters')
  const l = lang(c)
  const f = format(c)
  const limit = int(c, 'limit', 20, 1, 50)
  const { filters } = readQuery(c)
  const r = await search(l, q, 50)
  const articles = applyFilters(r.articles, filters).slice(0, limit)
  cache(c, 180)
  return render(c, f, `Inshorts — search: ${q}`, articles, {
    data: { lang: l, query: q, count: articles.length, articles },
    meta: { scannedRecentArticles: r.scanned, topicMatched: r.topicMatched, note: 'Searches the ~300 most recent/trending stories plus any matching Inshorts topic tag.' },
  })
})

app.get('/v1/digest', async (c) => {
  const l = lang(c)
  const { presetCategories, filters } = readQuery(c)
  const cats = (list(c, 'categories', 'category') ?? presetCategories ?? ['national', 'world', 'business', 'sports', 'technology', 'entertainment']).slice(0, 12)
  const per = int(c, 'per', 3, 1, 10)
  const sections = await getDigest(l, cats, per, filters, sortParam(c))
  cache(c, 120)
  const f = format(c)
  if (f === 'telegram') {
    const lines = sections.flatMap((s) =>
      s.articles.length
        ? [`\n<b>${esc(s.category.label.toUpperCase())}</b>`, ...s.articles.map((a) => `• ${a.source.url ? `<a href="${a.source.url.replace(/"/g, '&quot;')}">${esc(a.title)}</a>` : esc(a.title)}`)]
        : [],
    )
    return c.json({ success: true, data: { text: `🗞 <b>News digest</b>${lines.join('\n')}`.slice(0, 4096), parse_mode: 'HTML' } })
  }
  if (f !== 'json') {
    const all = sections.flatMap((s) => s.articles)
    return render(c, f, 'Inshorts — digest', all, {})
  }
  return c.json({ success: true, data: { lang: l, generatedAt: new Date().toISOString(), sections } })
})
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

app.get('/v1/articles/:id', async (c) => {
  const a = await getArticle(lang(c), c.req.param('id'))
  if (!a) throw new HTTPException(404, { message: 'Article not found' })
  cache(c, 3600)
  return c.json({ success: true, data: a })
})

// ---------- Telegram (optional integration) ----------

/** Maps a prefixed channel env (e.g. HEALTH_TELEGRAM_*) onto standard TELEGRAM_* keys for configFromEnv. */
function channelEnv(env: Record<string, string | undefined>, prefix: string, defaults: Record<string, string>, shareAi = true) {
  const out: Record<string, string | undefined> = { ...defaults }
  for (const [key, val] of Object.entries(env)) {
    if (key.startsWith(prefix) && val != null && val !== '') {
      out[`TELEGRAM_${key.slice(prefix.length)}`] = val
    }
  }
  // Never inherit TELEGRAM_AI_* for human-only channels so no AI-generated lines are ever injected.
  const sharedKeys = shareAi
    ? ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_AI_KEY', 'TELEGRAM_AI_URL', 'TELEGRAM_AI_MODEL', 'TELEGRAM_TIMEZONE']
    : ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_TIMEZONE']
  for (const shared of sharedKeys) {
    if (!out[shared] && env[shared]) out[shared] = env[shared]
  }
  return out
}

const HEALTH_DEFAULTS: Record<string, string> = {
  TELEGRAM_PRESET: 'health-wellness',
  TELEGRAM_PICK: 'stream',
  TELEGRAM_MAX_PER_RUN: '3',
  TELEGRAM_MAX_AGE_MIN: '10080',
  TELEGRAM_MAX_PER_THEME: '1',
  TELEGRAM_REQUIRE_IMAGE: 'true',
  TELEGRAM_DEDUPE: 'true',
  TELEGRAM_STYLE: 'card',
  TELEGRAM_TIMEZONE: 'Asia/Kolkata',
}

/** Picks 3 distinct random minutes uniformly across 07:01–07:14 (never exact :00 or :15, never fixed buckets). */
function pickMorningSlots(rand = Math.random): [number, number, number] {
  const pool = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[pool[i], pool[j]] = [pool[j], pool[i]]
  }
  return [pool[0], pool[1], pool[2]].sort((a, b) => a - b) as [number, number, number]
}

/** Preview what the configured poster would send (nothing is sent). */
app.get('/v1/telegram/preview', async (c) => {
  // Public route: never call the (quota-limited) AI takeaway here; only the authenticated /run uses it.
  const cfg = { ...configFromEnv(envOf(c)), ai: undefined }
  const { preset, presetCategories, filters } = readQuery(c)
  const cats = list(c, 'category', 'categories')
  if (preset || cats) {
    cfg.categories = cats ?? presetCategories ?? cfg.categories
    cfg.filters = { ...filters, since: undefined }
  }
  if (c.req.query('lang')) cfg.lang = lang(c)
  cfg.maxPerRun = int(c, 'limit', cfg.maxPerRun, 1, 20)
  const report = await runPoster(cfg, memoryStore(), { dryRun: true })
  return c.json({ success: true, data: report })
})

/** Public preview for the morning health & wellness channel (nothing is sent). */
app.get('/v1/telegram/preview-health', async (c) => {
  const cfg = { ...configFromEnv(channelEnv(envOf(c), 'HEALTH_TELEGRAM_', HEALTH_DEFAULTS, false)), ai: undefined }
  cfg.maxPerRun = int(c, 'limit', cfg.maxPerRun, 1, 20)
  const report = await runPoster(cfg, memoryStore(), { dryRun: true })
  return c.json({ success: true, data: report })
})

/** Renders the top morning health & wellness card as a PNG image (nothing is sent). */
app.get('/v1/telegram/preview-health-card', async (c) => {
  const { renderArticleCard } = await import('./lib/card.js')
  const cfg = configFromEnv(channelEnv(envOf(c), 'HEALTH_TELEGRAM_', HEALTH_DEFAULTS, false))
  const res = await queryNews({
    lang: cfg.lang,
    categories: cfg.categories,
    limit: 10,
    page: 1,
    filters: { ...cfg.filters, since: Date.now() - cfg.maxAgeMinutes * 60_000 },
    sort: 'newest',
    scan: 40,
  })
  const idx = int(c, 'index', 0, 0, Math.max(0, res.articles.length - 1))
  const article = res.articles[idx]
  if (!article) throw new HTTPException(404, { message: 'No matching health article found in window' })
  const png = await renderArticleCard(article, { brand: cfg.cardBrand, timeZone: cfg.format.timeZone })
  c.header('Cache-Control', 'no-store')
  return c.body(new Uint8Array(png), 200, { 'Content-Type': 'image/png' })
})

/** Cron target: posts new stories to the configured channel. Auth: Bearer CRON_SECRET. */
const makeRunHandler = (getCfg: (env: Record<string, string | undefined>) => ReturnType<typeof configFromEnv>, nsPrefix: string) => async (c: Context) => {
  const env = envOf(c)
  const secret = env.CRON_SECRET
  const auth = c.req.header('authorization') ?? ''
  if (!secret) throw new HTTPException(503, { message: 'CRON_SECRET is not configured on the server' })
  if (!safeEqual(auth, `Bearer ${secret}`)) throw new HTTPException(401, { message: 'Unauthorized' })

  const cfg = getCfg(env)
  const dryRun = truthy(c.req.query('dry'))
  const store = storeFromEnv(env, `${nsPrefix}:${cfg.chatId ?? 'none'}`) ?? memoryStore()
  const report = await runPoster(cfg, store, { dryRun })
  c.header('Cache-Control', 'no-store')
  return c.json({ success: report.failed.length === 0, data: report })
}

const runHandler = makeRunHandler(configFromEnv, 'inshorts')
/** Morning health runner: spreads up to 3 cards across 3 uniformly random minutes in 07:01–07:14 IST with zero AI text. */
const runHealthHandler = async (c: Context) => {
  const env = envOf(c)
  const validSecrets = [env.HEALTH_CRON_SECRET, env.CRON_SECRET].filter((s): s is string => !!s)
  const auth = c.req.header('authorization') ?? ''
  if (!validSecrets.length) throw new HTTPException(503, { message: 'HEALTH_CRON_SECRET / CRON_SECRET is not configured on the server' })
  if (!validSecrets.some((s) => safeEqual(auth, `Bearer ${s}`))) throw new HTTPException(401, { message: 'Unauthorized' })

  const cfg = { ...configFromEnv(channelEnv(env, 'HEALTH_TELEGRAM_', HEALTH_DEFAULTS, false)), ai: undefined }
  const dryRun = truthy(c.req.query('dry'))
  const force = truthy(c.req.query('force'))
  const store = storeFromEnv(env, `inshorts:health:${cfg.chatId ?? 'none'}`) ?? memoryStore()
  c.header('Cache-Control', 'no-store')

  const clock = localClock(cfg.format.timeZone || 'Asia/Kolkata')
  const seeded = await store.getFlag(`seeded:${cfg.chatId ?? 'dry'}`)
  const inWindow = clock.minutes >= 420 && clock.minutes <= 435 // 07:00–07:15 local

  if (!dryRun && !force && seeded && inWindow && store.persistent) {
    const minNow = clock.minutes - 420
    const initKey = `slot-init:${clock.day}`
    const k1 = `slot-m1:${clock.day}`, k2 = `slot-m2:${clock.day}`, k3 = `slot-m3:${clock.day}`
    let slots: number[]
    if (!(await store.getFlag(initKey))) {
      const gotLock = store.lock ? await store.lock(`slot-lock:${clock.day}`, 15) : true
      if (gotLock) {
        try {
          if (!(await store.getFlag(initKey))) {
            slots = pickMorningSlots()
            await store.addCount(k1, slots[0])
            await store.addCount(k2, slots[1])
            await store.addCount(k3, slots[2])
            await store.setFlag(initKey)
          } else {
            slots = [await store.getCount(k1), await store.getCount(k2), await store.getCount(k3)].filter((n) => n > 0).sort((a, b) => a - b)
          }
        } finally {
          await store.unlock?.(`slot-lock:${clock.day}`).catch(() => {})
        }
      } else {
        slots = [await store.getCount(k1), await store.getCount(k2), await store.getCount(k3)].filter((n) => n > 0).sort((a, b) => a - b)
        if (!slots.length) {
          return c.json({ success: true, data: { dryRun: false, store: store.kind, waiting: true, posted: [], skipped: 0, failed: [] } })
        }
      }
    } else {
      slots = [await store.getCount(k1), await store.getCount(k2), await store.getCount(k3)].filter((n) => n > 0).sort((a, b) => a - b)
      if (!slots.length) slots = pickMorningSlots()
    }
    const fmt = (m: number) => `07:${String(m).padStart(2, '0')} IST`
    const postedToday = await store.getCount(`health-posts:${clock.day}`)
    const dueCount = minNow >= 14 ? 3 : slots.filter((m) => minNow >= m).length
    const room = Math.max(0, Math.min(cfg.maxPerRun, dueCount - postedToday))
    if (room === 0) {
      const next = slots.find((m) => m > minNow)
      return c.json({
        success: true,
        data: { dryRun: false, store: store.kind, waiting: true, postedToday, slots: slots.map(fmt), nextSlot: next ? fmt(next) : null, posted: [], skipped: 0, failed: [] },
      })
    }
    const report = await runPoster({ ...cfg, maxPerRun: room, pick: 'stream' }, store, { dryRun: false })
    if (report.posted.length > 0) await store.addCount(`health-posts:${clock.day}`, report.posted.length)
    return c.json({ success: report.failed.length === 0, data: { ...report, slots: slots.map(fmt), postedToday: postedToday + report.posted.length } })
  }

  const report = await runPoster(cfg, store, { dryRun })
  return c.json({ success: report.failed.length === 0, data: report })
}
app.get('/v1/telegram/run', runHandler)
app.post('/v1/telegram/run', runHandler)
app.get('/v1/telegram/run-health', runHealthHandler)
app.post('/v1/telegram/run-health', runHealthHandler)

// ---------- errors ----------

app.notFound((c) => c.json({ success: false, error: { code: 404, message: `No route for ${c.req.method} ${c.req.path}. See /docs` } }, 404))

app.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ success: false, error: { code: err.status, message: err.message } }, err.status)
  if (err instanceof UpstreamError) {
    const status = err.status === 404 ? 404 : err.status === 400 ? 400 : 502
    return c.json({ success: false, error: { code: status, message: err.message } }, status)
  }
  console.error(err)
  return c.json({ success: false, error: { code: 500, message: (err as Error).message || 'Internal error' } }, 500)
})

export default app
