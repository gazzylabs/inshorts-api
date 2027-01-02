import { aiFromEnv, withTakeaway, type AiConfig } from './ai.js'
import { renderArticleCard } from './card.js'
import { hasContextLine, telegramPayload, type TelegramOptions } from './formats.js'
import { fingerprint, keywordRegex, keywordScore, sameStory, type Filters } from './filters.js'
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
  /**
   * Max posts per local day (0 = unlimited). Spread evenly over the posting hours: by any moment the
   * channel may have posted ⌈maxPerDay × share of the day elapsed⌉ (+1), so the budget lasts until evening.
   */
  maxPerDay: number
  /** Theme → keywords (from the preset). Each story belongs to the theme it mentions most. */
  themes?: Record<string, string[]>
  /** Max posts per theme per local day (0 = no cap). Themes with fewer posts today are also preferred. */
  maxPerTheme: number
  /** Optional AI takeaway for stories without a real 💡 line (TELEGRAM_AI_KEY). */
  ai?: AiConfig
  /** [startHour, endHour) in format.timeZone (or UTC) during which nothing is posted, e.g. [23, 8]. */
  quietHours?: [number, number]
  /** Same filters as the HTTP API (exclude, keywords, sources, …). */
  filters: Filters
  /** Post style: default = photo + HTML caption + button; card = captionless Inshorts-style PNG card. */
  style?: 'default' | 'card'
  /** Optional pill label on card-style posts (e.g. "Timeless Enclave"). */
  cardBrand?: string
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

/** Local calendar day ("2026-12-11") and minutes since local midnight in `timeZone`. */
export function localClock(timeZone: string | undefined, now = new Date()): { day: string; minutes: number } {
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now)
  } catch {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now)
  }
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? '0'
  return { day: `${g('year')}-${g('month')}-${g('day')}`, minutes: Number(g('hour')) * 60 + Number(g('minute')) }
}

/**
 * How many posts the day's budget allows by now: spread evenly over the posting hours (outside quiet hours),
 * rounded up, +1 so the first slot opens at the start of the day. Without quiet hours the whole day counts.
 */
export function dailyAllowance(maxPerDay: number, quiet: [number, number] | undefined, minutesNow: number): number {
  if (!maxPerDay) return Infinity
  const start = quiet ? quiet[1] * 60 : 0
  const end = quiet ? quiet[0] * 60 : 24 * 60
  const span = (end - start + 24 * 60) % (24 * 60) || 24 * 60
  const elapsed = (minutesNow - start + 24 * 60) % (24 * 60)
  const share = Math.min(1, elapsed / span)
  return Math.min(maxPerDay, Math.floor(maxPerDay * share) + 1)
}

/** The theme a story mentions most (headline hits count 5×); "other" when none match. */
export function themeOf(a: Pick<Article, 'title' | 'content'>, themes: Record<string, RegExp | null>): string {
  let best = 'other'
  let top = 0
  for (const [name, re] of Object.entries(themes)) {
    // headline decides: its hits count 5×, summary hits 1×
    const s = (keywordScore({ title: a.title, content: '' }, re) / 3) * 5 + keywordScore({ title: '', content: a.content }, re)
    if (s > top) (best = name), (top = s)
  }
  return best
}

export const themeRegexes = (themes: Record<string, string[]> | undefined) =>
  Object.fromEntries(Object.entries(themes ?? {}).map(([k, v]) => [k, keywordRegex(v)])) as Record<string, RegExp | null>

/**
 * Picks up to `n` stories for the open slots: relevance × freshness, divided by (1 + posts in that theme today),
 * never exceeding `maxPerTheme` per theme. Returns them in chronological order.
 */
export function pickBalanced(
  items: Article[],
  keywords: string[],
  n: number,
  opts: { themes: Record<string, RegExp | null>; counts: Record<string, number>; maxPerTheme: number; now?: number },
): { picked: Article[]; themeOf: Map<string, string> } {
  const re = keywordRegex(keywords)
  const now = opts.now ?? Date.now()
  const counts = { ...opts.counts }
  const th = new Map(items.map((a) => [a.id, themeOf(a, opts.themes)]))
  // Stories with a real 💡 context line from Inshorts get a small edge (they make more useful posts).
  const pool = items.map((a, i) => ({ a, i, base: relevance(a, re) * freshness(a.publishedAt, now) * (hasContextLine(a) ? 1.3 : 1) }))
  const picked: typeof pool = []
  while (picked.length < n) {
    let best: (typeof pool)[number] | undefined
    let bestScore = -1
    for (const p of pool) {
      if (picked.includes(p)) continue
      const t = th.get(p.a.id)!
      const c = counts[t] ?? 0
      if (opts.maxPerTheme && t !== 'other' && c >= opts.maxPerTheme) continue
      const s = p.base / (1 + c)
      if (s > bestScore || (s === bestScore && best && p.i > best.i)) (best = p), (bestScore = s)
    }
    if (!best) break
    picked.push(best)
    const t = th.get(best.a.id)!
    counts[t] = (counts[t] ?? 0) + 1
  }
  return { picked: picked.sort((x, y) => x.i - y.i).map((p) => p.a), themeOf: th }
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
      minRelevance: env.TELEGRAM_MIN_RELEVANCE ? Math.max(0, int(env.TELEGRAM_MIN_RELEVANCE, 0)) : pf.minRelevance,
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
    maxPerDay: Math.max(0, int(env.TELEGRAM_MAX_PER_DAY, 0)),
    themes: preset?.themes,
    maxPerTheme: Math.max(0, int(env.TELEGRAM_MAX_PER_THEME, 0)),
    ai: aiFromEnv(env),
    pick: (['best', 'stream'] as const).find((p) => p === env.TELEGRAM_PICK?.trim().toLowerCase()) ?? 'newest',
    style: env.TELEGRAM_STYLE?.trim().toLowerCase() === 'card' ? 'card' : 'default',
    cardBrand: env.TELEGRAM_CARD_BRAND?.trim() || undefined,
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

async function tgMultipart(token: string, method: string, form: FormData): Promise<TgResult & { status: number }> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(20_000),
  })
  const json = (await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }))) as TgResult
  return { ...json, status: res.status }
}

/** Sends one article: captionless rendered card (style="card"), or photo + caption with text fallback. */
export async function sendArticle(token: string, chatId: string, a: Article, cfg: Pick<PosterConfig, 'silent' | 'format' | 'style' | 'cardBrand'>) {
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

  if (cfg.style === 'card') {
    let png: Buffer
    try {
      png = await renderArticleCard(a, { brand: cfg.cardBrand, timeZone: cfg.format.timeZone })
    } catch (err) {
      return { ok: false, status: 500, description: `Card render failed: ${(err as Error).message}` }
    }
    return attempt(() => {
      const form = new FormData()
      form.append('chat_id', chatId)
      form.append('photo', new Blob([new Uint8Array(png)], { type: 'image/png' }), `${a.id}.png`)
      if (cfg.silent) form.append('disable_notification', 'true')
      return tgMultipart(token, 'sendPhoto', form)
    })
  }

  const p = telegramPayload(a, cfg.format)
  const common = { chat_id: chatId, parse_mode: p.parse_mode, reply_markup: p.reply_markup, disable_notification: cfg.silent }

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
  posted: { id: string; title: string; theme?: string }[]
  /** Posts per theme today (after this run), when the preset defines themes. */
  themes?: Record<string, number>
  skipped: number
  failed: { id: string; title: string; error: string }[]
  preview?: ReturnType<typeof telegramPayload>[]
  stoppedEarly?: string
  /** Problems with the optional AI takeaway (the posts still went out). */
  aiIssues?: string[]
  /** Stories skipped because the same news was already posted. */
  repeats?: number
  /** Daily budget state when TELEGRAM_MAX_PER_DAY is set. */
  budget?: { postedToday: number; allowedNow: number; maxPerDay: number }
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
      scan: cfg.maxAgeMinutes > 2880 ? 80 : 40,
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
  let pending = candidates.filter((a) => freshIds.has(a.id))

  // Same news already posted (another publisher's version, or a paraphrase): skip for good.
  const seen = (await store.recent()).map(fingerprint)
  const repeats: Article[] = []
  pending = pending.filter((a) => {
    const f = fingerprint(a)
    if (seen.some((s) => sameStory(s, f))) return repeats.push(a), false
    return true
  })
  if (repeats.length) {
    report.skipped += repeats.length
    report.repeats = repeats.length
    if (!opts.dryRun) await store.markPosted(repeats.map((a) => a.id))
  }

  // Daily budget, paced across the posting hours.
  const clock = localClock(cfg.format.timeZone)
  const dayKey = `posts:${clock.day}`
  let room = cfg.maxPerRun
  if (cfg.maxPerDay) {
    const postedToday = await store.getCount(dayKey)
    const allowed = dailyAllowance(cfg.maxPerDay, cfg.quietHours, clock.minutes)
    // Dry runs preview the next post even when the current slot is used up (they never post).
    if (!opts.dryRun) room = Math.max(0, Math.min(room, allowed - postedToday))
    report.budget = { postedToday, allowedNow: allowed, maxPerDay: cfg.maxPerDay }
  }

  const kw = cfg.filters.keywords ?? []
  // Theme balancing: per-theme daily counts, cap and preference for themes posted less today.
  const themeRes = themeRegexes(cfg.themes)
  const balanced = Object.keys(themeRes).length > 0 && (cfg.maxPerTheme > 0 || cfg.pick === 'stream' || cfg.pick === 'best')
  const themeCounts: Record<string, number> = {}
  if (balanced) for (const t of Object.keys(themeRes)) themeCounts[t] = await store.getCount(`theme:${clock.day}:${t}`)
  let themeMap = new Map<string, string>()
  const choose = (n: number) => {
    if (!balanced) return pickBest(pending, kw, n)
    const r = pickBalanced(pending, kw, n, { themes: themeRes, counts: themeCounts, maxPerTheme: cfg.maxPerTheme })
    themeMap = r.themeOf
    return r.picked
  }
  const batch =
    room === 0
      ? []
      : cfg.pick === 'best'
        ? choose(room)
        : cfg.pick === 'stream'
          ? balanced || pending.length > room
            ? choose(room) // the best waiting stories (balanced across themes) go first; the rest wait or age out
            : pending
          : pending.slice(-room) // newest N, still posted oldest → newest
  if (balanced) report.themes = { ...themeCounts }
  if (cfg.pick !== 'stream') report.skipped += pending.length - batch.length
  // Anything older than this batch is now stale: mark it so we don't trickle old news later.
  if (!opts.dryRun && cfg.pick !== 'stream' && pending.length > batch.length) {
    const chosen = new Set(batch.map((a) => a.id))
    await store.markPosted(pending.filter((a) => !chosen.has(a.id)).map((a) => a.id))
  }

  if (opts.dryRun) {
    const note = (m: string) => (report.aiIssues ??= []).push(m)
    report.preview = await Promise.all(batch.map(async (a) => telegramPayload(await withTakeaway(a, cfg.ai, fetch, note), cfg.format)))
    report.posted = batch.map((a) => ({ id: a.id, title: a.title }))
    return report
  }

  // Two same-news stories can arrive in one run: post only the first.
  const sent: ReturnType<typeof fingerprint>[] = []
  for (const a of batch) {
    const f = fingerprint(a)
    if (sent.some((s) => sameStory(s, f))) {
      await store.markPosted([a.id])
      report.skipped++
      continue
    }
    const r = await sendArticle(cfg.token!, cfg.chatId!, await withTakeaway(a, cfg.ai, fetch, (m) => (report.aiIssues ??= []).push(m)), cfg)
    if (r.ok) {
      sent.push(f)
      await store.markPosted([a.id])
      await store.remember([{ id: a.id, title: a.title, content: a.content }])
      if (cfg.maxPerDay) await store.addCount(dayKey, 1)
      const t = themeMap.get(a.id)
      if (t) {
        await store.addCount(`theme:${clock.day}:${t}`, 1)
        report.themes![t] = (report.themes![t] ?? 0) + 1
      }
      report.posted.push({ id: a.id, title: a.title, ...(t ? { theme: t } : {}) })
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
export const relevance = (a: Article, re: RegExp | null): number => keywordScore(a, re)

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
