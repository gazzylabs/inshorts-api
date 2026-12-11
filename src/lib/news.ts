import { cached } from './cache.js'
import { resolveCategory, type Resolved } from './categories.js'
import { applyFilters, hasNarrowingFilters, sortArticles, type Filters, type Sort } from './filters.js'
import { byNewest, normalize, uniq } from './normalize.js'
import { fetchByHashIds, fetchFeed, fetchTag, UpstreamError } from './upstream.js'
import type { Article, Lang, RawNewsObj } from './types.js'

export interface NewsQuery {
  lang: Lang
  category: string
  limit: number
  page: number
  cursor?: string
}

export interface NewsResult {
  category: { key: string; label: string; kind: 'feed' | 'tag'; tag?: string }
  articles: Article[]
  pagination: {
    limit: number
    page: number | null
    nextPage: number | null
    nextCursor: string | null
    hasMore: boolean
    total: number | null
  }
}

const UPSTREAM_TAG_PAGE = 10
const MAX_WALK_ITEMS = 1000


async function cursorFeed(q: NewsQuery, r: Extract<Resolved, { kind: 'feed' }>): Promise<NewsResult> {
  const cat = { key: r.key, label: r.label, kind: 'feed' as const }

  // Trending is a single ~100 item list: paginate locally.
  if (r.feed === 'trending') {
    const { items } = await fetchFeed(q.lang, 'trending', 100)
    const all = uniq(items.map((i) => normalize(i, q.lang)))
    const start = (q.page - 1) * q.limit
    const slice = all.slice(start, start + q.limit)
    const hasMore = start + q.limit < all.length
    return {
      category: cat,
      articles: slice,
      pagination: {
        limit: q.limit,
        page: q.page,
        nextPage: hasMore ? q.page + 1 : null,
        nextCursor: null,
        hasMore,
        total: all.length,
      },
    }
  }

  // all_news / top_stories: cursor pagination.
  // Upstream paging by news_offset drops a few stories that a single bigger chunk includes, so our cursor
  // is "<chunk offset>~<position in chunk>": the next page re-reads the same (cached) chunk and continues
  // exactly where the last page ended. A bare hash id (older cursors) still works as a plain news_offset.
  // `page` without a cursor is supported by walking forward (cached, max 10 pages).
  let cursor: string | undefined = q.cursor
  let skip = q.cursor ? 0 : (q.page - 1) * q.limit
  const m = q.cursor?.match(/^(.*)~(\d{1,3})$/)
  if (m) {
    cursor = m[1] || undefined
    skip = Number(m[2])
  }
  if (skip + q.limit > MAX_WALK_ITEMS)
    throw new UpstreamError(`page too deep for page-based paging (max ${MAX_WALK_ITEMS} items); use cursor pagination`, 400)

  const out: Article[] = []
  const need = skip + q.limit
  let collected: Article[] = []
  let exhausted = false
  // Each chunk's stories as a re-read from its offset would list them (consecutive chunks can overlap).
  const chunks: { offset: string; ids: string[] }[] = []
  // Fixed chunk size: upstream returns slightly different sets for different max_limit values,
  // so a constant chunk keeps page 1 / page 2 / cursor pages consistent (and cache-friendly).
  const CHUNK = 50
  const maxCalls = Math.ceil(need / (CHUNK - 5)) + 2
  for (let i = 0; i < maxCalls && collected.length < need; i++) {
    const { items, minNewsId } = await fetchFeed(q.lang, r.feed, CHUNK, cursor)
    const fresh = items.map((x) => normalize(x, q.lang))
    chunks.push({ offset: cursor ?? '', ids: uniq(fresh).map((a) => a.id) })
    collected = uniq([...collected, ...fresh])
    const next = minNewsId ?? fresh.at(-1)?.id
    if (!fresh.length || !next || next === cursor) {
      exhausted = true
      break
    }
    cursor = next
  }
  out.push(...collected.slice(skip, skip + q.limit))
  const hasMore = !exhausted || collected.length > skip + q.limit
  const end = skip + q.limit
  // Point the cursor at the first story of the next page, inside the first chunk that contains it.
  // (Using merged positions would be off by the number of stories two chunks share.)
  const nextId = collected[end]?.id
  const at = nextId ? chunks.find((c) => c.ids.includes(nextId)) : undefined
  const nextCursor =
    !hasMore || !out.length ? null : end >= collected.length ? `${cursor ?? ''}~0` : at ? `${at.offset}~${at.ids.indexOf(nextId!)}` : null
  return {
    category: cat,
    articles: out,
    pagination: {
      limit: q.limit,
      page: q.cursor ? null : q.page,
      nextPage: !q.cursor && hasMore ? q.page + 1 : null,
      nextCursor,
      hasMore,
      total: null,
    },
  }
}

async function tagFeed(q: NewsQuery, r: Extract<Resolved, { kind: 'tag' }>): Promise<NewsResult> {
  const start = (q.page - 1) * q.limit
  const firstPage = Math.floor(start / UPSTREAM_TAG_PAGE) + 1
  const lastPage = Math.floor((start + q.limit - 1) / UPSTREAM_TAG_PAGE) + 1
  const pages = Array.from({ length: lastPage - firstPage + 1 }, (_, i) => firstPage + i)

  let results = await Promise.all(pages.map((p) => fetchTag(q.lang, r.tag, r.type, p)))

  // Free-form tags are case-sensitive upstream ("FINANCE", "BANKS___FINANCIALS", "cricket").
  // If nothing matched, retry as NEWS_CATEGORY, then UPPERCASE.
  if (r.type === 'CUSTOM_CATEGORY' && results[0]?.totalCards === 0) {
    const attempts: [string, string][] = [[r.tag, 'NEWS_CATEGORY']]
    if (r.tag !== r.tag.toUpperCase()) attempts.push([r.tag.toUpperCase(), 'CUSTOM_CATEGORY'])
    for (const [tag, type] of attempts) {
      const alt = await Promise.all(pages.map((p) => fetchTag(q.lang, tag, type, p)))
      if (alt[0]?.totalCards) {
        results = alt
        break
      }
    }
  }

  const total = results[0]?.totalCards ?? 0
  const all = uniq(results.flatMap((x) => x.items).map((i) => normalize(i, q.lang)))
  const offsetInFirst = start - (firstPage - 1) * UPSTREAM_TAG_PAGE
  const slice = all.slice(offsetInFirst, offsetInFirst + q.limit)
  const hasMore = start + q.limit < total
  return {
    category: { key: r.key, label: r.label, kind: 'tag', tag: r.tag },
    // Upstream mixes a few older "editor picks" into page 1; present each page newest-first.
    articles: slice.sort(byNewest),
    pagination: {
      limit: q.limit,
      page: q.page,
      nextPage: hasMore ? q.page + 1 : null,
      nextCursor: null,
      hasMore,
      total,
    },
  }
}

export async function getNews(q: NewsQuery): Promise<NewsResult> {
  const r = await resolveCategory(q.lang, q.category)
  return r.kind === 'feed' ? cursorFeed(q, r) : tagFeed(q, r)
}

// ---------- Filtered / multi-category queries ----------

export interface Query {
  lang: Lang
  categories: string[]
  limit: number
  page: number
  cursor?: string
  filters: Filters
  sort: Sort
  /** How many recent stories per category to scan when filtering (window mode). */
  scan?: number
}

export interface QueryResult {
  categories: NewsResult['category'][]
  articles: Article[]
  pagination: NewsResult['pagination']
  meta: { mode: 'direct' | 'window'; scanned: number; errors: { category: string; error: string }[] }
}

export const MAX_CATEGORIES = 8
export const MAX_SCAN = 200

/**
 * The universal query. A single category with no filters goes straight to the upstream
 * (cursor pagination, deep paging). Anything else scans the most recent `scan` stories of
 * every requested category, merges them, filters, de-duplicates, sorts and paginates.
 */
export async function queryNews(q: Query): Promise<QueryResult> {
  const categories = [...new Set(q.categories.map((c) => c.trim()).filter(Boolean))].slice(0, MAX_CATEGORIES)
  if (!categories.length) categories.push('all')

  if (categories.length === 1 && !hasNarrowingFilters(q.filters) && q.sort === 'newest') {
    const r = await getNews({ lang: q.lang, category: categories[0], limit: q.limit, page: q.page, cursor: q.cursor })
    if (r.articles.length === 0 && r.category.kind === 'tag' && q.page === 1)
      return { categories: [r.category], articles: [], pagination: r.pagination, meta: { mode: 'direct', scanned: 0, errors: [{ category: categories[0], error: 'no stories found (check the category / topic name)' }] } }
    return { categories: [r.category], articles: r.articles, pagination: r.pagination, meta: { mode: 'direct', scanned: r.articles.length, errors: [] } }
  }

  const scan = Math.min(MAX_SCAN, Math.max(q.scan ?? Math.max(q.page * q.limit * 2, 60), q.limit))
  const settled = await Promise.allSettled(categories.map((category) => getNews({ lang: q.lang, category, limit: scan, page: 1 })))
  const errors: QueryResult['meta']['errors'] = []
  const infos: NewsResult['category'][] = []
  const pool: Article[] = []
  settled.forEach((s, i) => {
    if (s.status === 'rejected') errors.push({ category: categories[i], error: String((s.reason as Error)?.message ?? s.reason) })
    else {
      infos.push(s.value.category)
      if (!s.value.articles.length) errors.push({ category: categories[i], error: 'no stories found (check the category / topic name)' })
      pool.push(...s.value.articles)
    }
  })
  if (errors.length === categories.length && settled.every((s) => s.status === 'rejected'))
    throw (settled[0] as PromiseRejectedResult).reason

  const merged = uniq(pool)
  // Sort before filtering so de-duplication keeps the newest / most popular copy.
  const matched = applyFilters(sortArticles(merged, q.sort), q.filters)
  const start = (q.page - 1) * q.limit
  const articles = matched.slice(start, start + q.limit)
  const hasMore = start + q.limit < matched.length
  return {
    categories: infos,
    articles,
    pagination: { limit: q.limit, page: q.page, nextPage: hasMore ? q.page + 1 : null, nextCursor: null, hasMore, total: matched.length },
    meta: { mode: 'window', scanned: merged.length, errors },
  }
}

/** Latest N per category (each section filtered independently). Great for daily digests. */
export async function getDigest(lang: Lang, categories: string[], per: number, filters: Filters = {}, sort: Sort = 'newest') {
  const settled = await Promise.allSettled(
    categories.map((category) => queryNews({ lang, categories: [category], limit: per, page: 1, filters, sort })),
  )
  return settled.map((s, i) =>
    s.status === 'fulfilled'
      ? { category: s.value.categories[0] ?? { key: categories[i], label: categories[i], kind: 'tag' as const }, articles: s.value.articles }
      : { category: { key: categories[i], label: categories[i], kind: 'tag' as const }, articles: [], error: String((s.reason as Error)?.message ?? s.reason) },
  )
}

// ---------- Search ----------

/** Recent pool (≈250 latest + trending + top) used for free-text search. */
function searchPool(lang: Lang): Promise<Article[]> {
  return cached(`pool:${lang}`, 3 * 60_000, async () => {
    const [latest, trending, top] = await Promise.allSettled([
      getNews({ lang, category: 'all', limit: 250, page: 1 }),
      fetchFeed(lang, 'trending', 100),
      fetchFeed(lang, 'top_stories', 50),
    ])
    const list: Article[] = []
    if (latest.status === 'fulfilled') list.push(...latest.value.articles)
    if (trending.status === 'fulfilled') list.push(...trending.value.items.map((i) => normalize(i, lang)))
    if (top.status === 'fulfilled') list.push(...top.value.items.map((i) => normalize(i, lang)))
    if (!list.length) throw new UpstreamError('Search pool unavailable')
    return uniq(list)
  })
}

const tokenize = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 1)

function score(a: Article, q: string, tokens: string[]): number {
  const title = a.title.toLowerCase()
  const body = a.content.toLowerCase()
  const meta = [...a.tags, ...a.categories, a.source.name ?? ''].join(' ').toLowerCase()
  let s = 0
  if (title.includes(q)) s += 10
  else if (body.includes(q)) s += 5
  let matched = 0
  for (const t of tokens) {
    let hit = false
    if (title.includes(t)) (s += 3), (hit = true)
    if (meta.includes(t)) (s += 2), (hit = true)
    if (body.includes(t)) (s += 1), (hit = true)
    if (hit) matched++
  }
  // require every token to appear somewhere (AND semantics)
  return matched === tokens.length ? s : 0
}

export async function search(lang: Lang, query: string, limit: number) {
  const q = query.trim().toLowerCase()
  const tokens = tokenize(q)
  if (!tokens.length) return { articles: [] as Article[], scanned: 0, topicMatched: false }

  const tagName = query.trim().replace(/\s+/g, '_')
  const [pool, topic] = await Promise.all([
    searchPool(lang),
    getNews({ lang, category: tagName, limit: 20, page: 1 }).catch(() => null),
  ])

  const ranked = pool
    .map((a) => ({ a, s: score(a, q, tokens) }))
    .filter((x) => x.s > 0)
    .sort((x, y) => y.s - x.s || (y.a.timestamp ?? 0) - (x.a.timestamp ?? 0))
    .map((x) => x.a)

  const topicArticles = topic?.category.kind === 'tag' ? topic.articles : []
  const merged = uniq([...ranked, ...topicArticles.sort(byNewest)]).slice(0, limit)
  return { articles: merged, scanned: pool.length, topicMatched: topicArticles.length > 0 }
}

// ---------- Single article ----------

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36'

async function fetchBySlug(lang: Lang, slug: string): Promise<RawNewsObj | null> {
  return cached(`slug:${lang}:${slug}`, 60 * 60_000, async () => {
    const res = await fetch(`https://inshorts.com/${lang}/news/${encodeURIComponent(slug)}`, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return null
    const html = await res.text()
    const m = html.match(/window\.__STATE__\s*=\s*([\s\S]*?);?\s*<\/script>/)
    if (!m) return null
    try {
      const state = JSON.parse(m[1])
      const obj = state?.news_list?.list?.[0]?.news_obj as RawNewsObj | undefined
      // inshorts.com serves its home feed for unknown slugs, so verify we got the right story.
      return obj?.hash_id && (obj.old_hash_id === slug || obj.hash_id === slug) ? obj : null
    } catch {
      return null
    }
  })
}

/** Accepts a hash id ("dyn5n2ht-1") or an inshorts slug / URL. */
export async function getArticle(lang: Lang, idOrSlug: string): Promise<Article | null> {
  let id = idOrSlug.trim()
  const urlMatch = id.match(/inshorts\.com\/(en|hi)\/news\/([^/?#]+)/)
  if (urlMatch) {
    lang = urlMatch[1] as Lang
    id = urlMatch[2]
  }
  const looksLikeHash = /^[a-z0-9]{6,12}-\d+$/i.test(id)
  if (looksLikeHash) {
    const [raw] = await fetchByHashIds(lang, [id])
    if (raw?.hash_id && raw.title) return normalize(raw, lang)
  }
  const raw = await fetchBySlug(lang, id)
  return raw ? normalize(raw, lang) : null
}
