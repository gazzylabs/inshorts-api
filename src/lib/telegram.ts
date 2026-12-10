import { telegramPayload, type TelegramOptions } from './formats.js'
import type { Filters } from './filters.js'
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
    silent: bool(env.TELEGRAM_SILENT, false),
    format: {
      hashtags: bool(env.TELEGRAM_HASHTAGS, true),
      subtitle: bool(env.TELEGRAM_SUBTITLE, false),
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
  sourceErrors?: { category: string; error: string }[]
}

export async function runPoster(cfg: PosterConfig, store: Store, opts: { dryRun: boolean }): Promise<RunReport> {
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
      if (opts.dryRun) report.preview = candidates.slice(-cfg.maxPerRun).map((a) => telegramPayload(a, cfg.format))
      return report
    }
  }

  const freshIds = new Set(await store.filterNew(candidates.map((a) => a.id)))
  const pending = candidates.filter((a) => freshIds.has(a.id))
  const batch = pending.slice(-cfg.maxPerRun) // newest N, still posted oldest → newest
  report.skipped += pending.length - batch.length
  // Anything older than this batch is now stale: mark it so we don't trickle old news later.
  if (!opts.dryRun && pending.length > batch.length)
    await store.markPosted(pending.slice(0, pending.length - batch.length).map((a) => a.id))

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
