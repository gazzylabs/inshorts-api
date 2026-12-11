import { telegramPayload, type TelegramOptions } from './formats.js'
import { keywordRegex, type Filters } from './filters.js'
import { queryNews } from './news.js'
import { PRESETS } from './presets.js'
import type { Store } from './store.js'
import type { Article, Lang } from './types.js'

export interface PosterConfig {
  token?: string
  chatId?: string
  lang: Lang
  categories: string[]
  maxPerRun: number
  maxAgeMinutes: number
  backfill: number
  /**
   * newest = latest N each run, older unposted ones are dropped (default);
   * best = most relevant (× freshness) N each run, the rest dropped;
   * stream = every new story, oldest first, N per run; leftovers wait for the next run (real-time feed).
   */
  pick: 'newest' | 'best' | 'stream'
  /** [startHour, endHour) in format.timeZone (or UTC) during which nothing is posted, e.g. [23, 8]. */
  quietHours?: [number, number]
  /** Same filters as the HTTP API (exclude, keywords, sources, …). */
  filters: Filters
  silent: boolean
  format: TelegramOptions
}

const bool = (v: string | undefined, d: boolean) => (v == null || v === '' ? d : /^(1|true|yes|on)$/i.test(v))
const int = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : d)

const csv = (v: string | undefined) =>
  v && v.trim()
    ? v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined

/** "23-8" → [23, 8]; anything else → undefined. */
export function parseQuiet(v: string | undefined): [number, number] | undefined {
  const m = v?.trim().match(/^(\d{1,2})\s*-\s*(\d{1,2})$/)
  if (!m) return undefined
  const a = Number(m[1]), b = Number(m[2])
  return a <= 23 && b <= 23 && a !== b ? [a, b] : undefined
}

/** True when `now` falls in [start, end) hours of `timeZone` (wrapping past midnight). */
export function inQuietHours(q: [number, number] | undefined, timeZone: string | undefined, now = new Date()): boolean {
  if (!q) return false
  let h: number
  try {
    h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: timeZone || 'UTC', hour: '2-digit', hourCycle: 'h23' }).format(now))
  } catch {
    h = now.getUTCHours()
  }
  const [a, b] = q
  return a < b ? h >= a && h < b : h >= a || h < b
}

export function configFromEnv(env: Record<string, string | undefined>): PosterConfig {
  const presetName = env.TELEGRAM_PRESET?.trim().toLowerCase()
  const preset = presetName ? PRESETS[presetName] : undefined
  if (presetName && !preset) throw new Error(`Unknown TELEGRAM_PRESET "${presetName}". Available: ${Object.keys(PRESETS).join(', ')}`)
  const pf = preset?.filters ?? {}
  return {
    token: env.TELEGRAM_BOT_TOKEN,
    chatId: env.TELEGRAM_CHAT_ID,
    lang: env.TELEGRAM_LANG === 'hi' ? 'hi' : 'en',
    categories: csv(env.TELEGRAM_CATEGORIES) ?? preset?.categories ?? ['all'],
    filters: {
      exclude: csv(env.TELEGRAM_EXCLUDE) ?? pf.exclude,
      tags: csv(env.TELEGRAM_TAGS) ?? pf.tags,
      keywords: csv(env.TELEGRAM_KEYWORDS) ?? pf.keywords,
      excludeKeywords: csv(env.TELEGRAM_EXCLUDE_KEYWORDS) ?? pf.excludeKeywords,
      sources: csv(env.TELEGRAM_SOURCES) ?? pf.sources,
      excludeSources: csv(env.TELEGRAM_EXCLUDE_SOURCES) ?? pf.excludeSources,
      important: bool(env.TELEGRAM_IMPORTANT_ONLY, pf.important ?? false),
      hasImage: bool(env.TELEGRAM_REQUIRE_IMAGE, pf.hasImage ?? false),
      dedupe: bool(env.TELEGRAM_DEDUPE, true),
    },
    maxPerRun: Math.min(20, Math.max(1, int(env.TELEGRAM_MAX_PER_RUN, 5))),
    maxAgeMinutes: Math.max(10, int(env.TELEGRAM_MAX_AGE_MIN, 180)),
    backfill: Math.max(0, int(env.TELEGRAM_BACKFILL, 0)),
    quietHours: parseQuiet(env.TELEGRAM_QUIET_HOURS),
    pick: (['best', 'stream'] as const).find((p) => p === env.TELEGRAM_PICK?.trim().toLowerCase()) ?? 'newest',
    silent: bool(env.TELEGRAM_SILENT, false),
    format: {
      hashtags: bool(env.TELEGRAM_HASHTAGS, true),
      subtitle: bool(env.TELEGRAM_SUBTITLE, true),
      timeZone: env.TELEGRAM_TIMEZONE?.trim() || undefined,
      footer: env.TELEGRAM_FOOTER || undefined,
    },
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type TgResult = { ok: boolean; description?: string; parameters?: { retry_after?: number } }

async function tg(token: string, method: string, body: unknown): Promise<TgResult & { status: number }> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  })
  const json = (await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }))) as TgResult
  return { ...json, status: res.status }
}

/** Sends one article: photo + caption, falling back to a text message if the photo is rejected. */
export async function sendArticle(token: string, chatId: string, a: Article, cfg: Pick<PosterConfig, 'silent' | 'format'>) {
  const p = telegramPayload(a, cfg.format)
  const common = { chat_id: chatId, parse_mode: p.parse_mode, reply_markup: p.reply_markup, disable_notification: cfg.silent }

  const attempt = async (fn: () => Promise<TgResult & { status: number }>) => {
    let r = await fn()
    if (r.status === 429) {
      const wait = r.parameters?.retry_after ?? 5
      if (wait > 30) return r
      await sleep(wait * 1000 + 250)
      r = await fn()
    }
    return r
  }

  if (p.photo) {
    const r = await attempt(() => tg(token, 'sendPhoto', { ...common, photo: p.photo, caption: p.caption }))
    if (r.ok || r.status === 429 || r.status === 401 || r.status === 403) return r
  }
  return attempt(() =>
    tg(token, 'sendMessage', {
      ...common,
      text: p.text,
      link_preview_options: a.source.url ? { url: a.source.url, prefer_large_media: true } : { is_disabled: true },
    }),
  )
}

export interface RunReport {
  dryRun: boolean
  store: string
  seeded: boolean
  candidates: number
  posted: { id: string; title: string }[]
  skipped: number
  failed: { id: string; title: string; error: string }[]
  preview?: ReturnType<typeof telegramPayload>[]
  stoppedEarly?: string
  /** Inside TELEGRAM_QUIET_HOURS, so this run did nothing. */
  quiet?: boolean
  /** Another run held the lock, so this one did nothing. */
  busy?: boolean
  sourceErrors?: { category: string; error: string }[]
}

export async function runPoster(cfg: PosterConfig, store: Store, opts: { dryRun: boolean }): Promise<RunReport> {
  if (!opts.dryRun && inQuietHours(cfg.quietHours, cfg.format.timeZone))
    return { dryRun: false, store: store.kind, seeded: false, candidates: 0, posted: [], skipped: 0, failed: [], quiet: true }
  if (opts.dryRun || !store.lock) return runPosterUnlocked(cfg, store, opts)
  // Frequent schedules can overlap (e.g. platform jitter); only one run may post at a time.
  if (!(await store.lock('run', 120)))
    return { dryRun: false, store: store.kind, seeded: false, candidates: 0, posted: [], skipped: 0, failed: [], busy: true }
  try {
    return await runPosterUnlocked(cfg, store, opts)
  } finally {
    await store.unlock?.('run').catch(() => {})
  }
}

async function runPosterUnlocked(cfg: PosterConfig, store: Store, opts: { dryRun: boolean }): Promise<RunReport> {
  if (!opts.dryRun && (!cfg.token || !cfg.chatId)) throw new Error('TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are required')
  if (!opts.dryRun && !store.persistent)
    throw new Error('A persistent store is required to avoid duplicate posts (configure Upstash/Vercel KV, or use the CLI file store)')

  const cutoff = Date.now() - cfg.maxAgeMinutes * 60_000
  let result
  try {
    result = await queryNews({
      lang: cfg.lang,
      categories: cfg.categories,
      limit: 100,
      page: 1,
      // window mode always (since is set), oldest first so the channel reads chronologically
      filters: { ...cfg.filters, since: cutoff },
      sort: 'oldest',
      scan: 40,
    })
  } catch (err) {
    throw new Error(`Could not load any stories: ${(err as Error).message}`)
  }
  // Surface upstream problems instead of silently "succeeding" with 0 stories.
  const sourceErrors = result.meta.errors
  if (sourceErrors.length >= new Set(cfg.categories).size)
    throw new Error(`Could not load any stories: ${sourceErrors.map((e) => `${e.category}: ${e.error}`).join('; ')}`)
  const candidates = result.articles

  const report: RunReport = {
    dryRun: opts.dryRun,
    store: store.kind,
    seeded: false,
    candidates: candidates.length,
    posted: [],
    skipped: 0,
    failed: [],
    ...(sourceErrors.length ? { sourceErrors } : {}),
  }

  const seedKey = `seeded:${cfg.chatId ?? 'dry'}`
  if (!(await store.getFlag(seedKey))) {
    // First run: don't flood the channel with the backlog. Keep only `backfill` newest.
    const keep = cfg.backfill > 0 ? candidates.slice(-cfg.backfill).map((a) => a.id) : []
    const toSeed = candidates.map((a) => a.id).filter((id) => !keep.includes(id))
    if (!opts.dryRun) {
      await store.markPosted(toSeed)
      await store.setFlag(seedKey)
    }
    report.seeded = true
    report.skipped += toSeed.length
    if (!keep.length) {
      if (opts.dryRun)
        report.preview = (cfg.pick === 'best' ? pickBest(candidates, cfg.filters.keywords ?? [], cfg.maxPerRun) : candidates.slice(-cfg.maxPerRun)).map((a) =>
          telegramPayload(a, cfg.format),
        )
      return report
    }
  }

  const freshIds = new Set(await store.filterNew(candidates.map((a) => a.id)))
  const pending = candidates.filter((a) => freshIds.has(a.id))
  const batch =
    cfg.pick === 'best'
      ? pickBest(pending, cfg.filters.keywords ?? [], cfg.maxPerRun)
      : cfg.pick === 'stream'
        ? pending.slice(0, cfg.maxPerRun) // oldest first; the rest are posted by the next runs
        : pending.slice(-cfg.maxPerRun) // newest N, still posted oldest → newest
  if (cfg.pick !== 'stream') report.skipped += pending.length - batch.length
  // Anything older than this batch is now stale: mark it so we don't trickle old news later.
  if (!opts.dryRun && cfg.pick !== 'stream' && pending.length > batch.length) {
    const chosen = new Set(batch.map((a) => a.id))
    await store.markPosted(pending.filter((a) => !chosen.has(a.id)).map((a) => a.id))
  }

  if (opts.dryRun) {
    report.preview = batch.map((a) => telegramPayload(a, cfg.format))
    report.posted = batch.map((a) => ({ id: a.id, title: a.title }))
    return report
  }

  for (const a of batch) {
    const r = await sendArticle(cfg.token!, cfg.chatId!, a, cfg)
    if (r.ok) {
      await store.markPosted([a.id])
      report.posted.push({ id: a.id, title: a.title })
    } else {
      report.failed.push({ id: a.id, title: a.title, error: r.description ?? `HTTP ${r.status}` })
      if (r.status === 401 || r.status === 403 || r.status === 429) {
        report.stoppedEarly = r.description ?? `HTTP ${r.status}`
        break
      }
    }
    await sleep(1100) // stay well under Telegram's ~20 msgs/min per channel
  }
  return report
}

/**
 * Relevance: distinct keywords in the headline count 3×, in the body 1×, weighted by freshness
 * (half-life 4h) so a slightly less relevant but newer story beats a stale one. Inshorts' score
 * breaks ties, then recency. Returns the top `n`, in chronological order.
 */
export function relevance(a: Article, re: RegExp | null): number {
  if (!re) return 0
  const g = new RegExp(re.source, 'giu')
  const hits = (text: string) => new Set([...text.matchAll(g)].map((m) => m[0].toLowerCase().replace(/\s+/g, ' '))).size
  return hits(a.title) * 3 + hits(a.content)
}

/** Freshness weight: a story loses half its weight every `halfLifeHours`. */
export const freshness = (publishedAt: string | null | undefined, now: number, halfLifeHours = 4) => {
  const t = publishedAt ? Date.parse(publishedAt) : NaN
  if (Number.isNaN(t)) return 0.5
  return 0.5 ** (Math.max(0, now - t) / 3_600_000 / halfLifeHours)
}

export function pickBest(items: Article[], keywords: string[], n: number, now = Date.now()): Article[] {
  const re = keywordRegex(keywords)
  const ranked = items
    .map((a, i) => ({ a, i, r: relevance(a, re) * freshness(a.publishedAt, now) }))
    .sort((x, y) => y.r - x.r || (y.a.score ?? 0) - (x.a.score ?? 0) || y.i - x.i)
    .slice(0, n)
  return ranked.sort((x, y) => x.i - y.i).map((x) => x.a)
}
