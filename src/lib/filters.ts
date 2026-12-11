import type { Article } from './types.js'

/** Post-fetch filters shared by every list endpoint (and the Telegram poster). */
export interface Filters {
  /** Drop articles in any of these categories/tags (e.g. politics, entertainment). */
  exclude?: string[]
  /** Keep only articles having at least one of these categories/tags. */
  tags?: string[]
  /** Keep only articles whose title/summary mention at least one of these words or phrases. */
  keywords?: string[]
  /**
   * With `keywords`: minimum relevance = 3 × distinct keywords in the headline + distinct keywords in the summary.
   * 3 means "a keyword in the headline, or three different ones in the summary".
   */
  minRelevance?: number
  /** Drop articles whose title/summary mention any of these words or phrases. */
  excludeKeywords?: string[]
  /** Keep only these publishers (case-insensitive, partial match: "mint" matches "Livemint"). */
  sources?: string[]
  /** Drop these publishers. */
  excludeSources?: string[]
  /** Unix ms. Only articles published after / before. */
  since?: number
  until?: number
  important?: boolean
  hasImage?: boolean
  /** Collapse near-identical stories reported by several publishers. */
  dedupe?: boolean
}

export type Sort = 'newest' | 'oldest' | 'popular'

/** "Personal  Finance" / "personal__finance" / "PERSONAL-FINANCE" → "personal_finance" */
export const normTag = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '')

const TAG_ALIASES: Record<string, string[]> = {
  health: ['health_fitness'],
  india: ['national'],
  international: ['world'],
  tech: ['technology'],
  startups: ['startup'],
  bollywood: ['entertainment'],
  offbeat: ['hatke'],
  personal_finance: ['personal_finance'],
}
const expandTags = (list: string[]) => list.flatMap((t) => [normTag(t), ...(TAG_ALIASES[normTag(t)] ?? [])])

/**
 * Whole-word matcher for keywords and phrases, Unicode aware (works for Hindi too).
 *   "stock"  → stock, stocks          (simple plurals -s / -es are allowed)
 *   "tax"    → tax, taxes             but not "taxi"
 *   "repo"   → repo, repos            but not "reported"
 *   "invest*" → invest, investor, investment, investigated…   (trailing * = prefix match)
 *   "mutual fund" → phrases work, any whitespace between words
 */
export function keywordRegex(words: string[]): RegExp | null {
  const parts = words
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean)
    .map((w) => {
      const prefix = w.endsWith('*')
      const body = (prefix ? w.slice(0, -1) : w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
      return prefix ? body : `${body}(?:s|es)?(?![\\p{L}\\p{N}])`
    })
  if (!parts.length) return null
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${parts.join('|')})`, 'iu')
}

const articleTags = (a: Article) => new Set([...a.categories, ...a.tags].map(normTag))
const text = (a: Article) => `${a.title}\n${a.subtitle ?? ''}\n${a.content}`

/** Distinct keyword matches: headline counts 3×, subtitle + summary 1×. */
export function keywordScore(a: Pick<Article, 'title' | 'content'> & { subtitle?: string | null }, re: RegExp | null): number {
  if (!re) return 0
  const g = new RegExp(re.source, 'giu')
  const hits = (s: string) => new Set([...s.matchAll(g)].map((m) => m[0].toLowerCase().replace(/\s+/g, ' '))).size
  return hits(a.title) * 3 + hits(`${a.subtitle ?? ''}\n${a.content}`)
}

export function hasNarrowingFilters(f: Filters): boolean {
  return !!(
    f.exclude?.length ||
    f.tags?.length ||
    f.keywords?.length ||
    f.minRelevance ||
    f.excludeKeywords?.length ||
    f.sources?.length ||
    f.excludeSources?.length ||
    f.since ||
    f.until ||
    f.important ||
    f.hasImage ||
    f.dedupe
  )
}

export function applyFilters(list: Article[], f: Filters): Article[] {
  const exclude = f.exclude?.length ? new Set(expandTags(f.exclude)) : null
  const tags = f.tags?.length ? new Set(expandTags(f.tags)) : null
  const include = keywordRegex(f.keywords ?? [])
  const excludeKw = keywordRegex(f.excludeKeywords ?? [])
  const srcIn = (f.sources ?? []).map((s) => s.toLowerCase().trim()).filter(Boolean)
  const srcOut = (f.excludeSources ?? []).map((s) => s.toLowerCase().trim()).filter(Boolean)
  const srcMatch = (name: string | null, list: string[]) => {
    const n = (name ?? '').toLowerCase()
    return !!n && list.some((s) => n === s || n.includes(s))
  }

  let out = list.filter((a) => {
    const ts = a.timestamp ?? 0
    if (f.since && ts <= f.since) return false
    if (f.until && ts >= f.until) return false
    if (f.important && !a.important) return false
    if (f.hasImage && !a.imageUrl) return false
    if (exclude || tags) {
      const at = articleTags(a)
      if (exclude && [...at].some((t) => exclude.has(t))) return false
      if (tags && ![...at].some((t) => tags.has(t))) return false
    }
    if (include || excludeKw) {
      const t = text(a)
      if (include && !include.test(t)) return false
      if (include && f.minRelevance && keywordScore(a, include) < f.minRelevance) return false
      if (excludeKw && excludeKw.test(t)) return false
    }
    if (srcIn.length && !srcMatch(a.source.name, srcIn)) return false
    if (srcOut.length && srcMatch(a.source.name, srcOut)) return false
    return true
  })
  if (f.dedupe) out = dedupeSimilar(out)
  return out
}

const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'is', 'as', 'at', 'by', 'with', 'from', 'after', 'over', 'its', 'his', 'her', 'be', 'has', 'have', 'says', 'said'])
const titleTokens = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 1 && !STOP.has(w)),
  )

/** Keeps the first of any pair of stories whose titles overlap ≥ 60% (Jaccard). */
export function dedupeSimilar(list: Article[], threshold = 0.6): Article[] {
  const kept: { a: Article; t: Set<string> }[] = []
  for (const a of list) {
    const t = titleTokens(a.title)
    const dup = kept.some((k) => {
      let inter = 0
      for (const w of t) if (k.t.has(w)) inter++
      const union = t.size + k.t.size - inter
      return union > 0 && inter / union >= threshold
    })
    if (!dup) kept.push({ a, t })
  }
  return kept.map((k) => k.a)
}

export function sortArticles(list: Article[], sort: Sort): Article[] {
  const s = [...list]
  if (sort === 'oldest') return s.sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0))
  if (sort === 'popular')
    return s.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || (b.timestamp ?? 0) - (a.timestamp ?? 0))
  return s.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
}

export const ARTICLE_FIELDS = [
  'id', 'slug', 'title', 'subtitle', 'content', 'author', 'source', 'imageUrl', 'gallery', 'shortUrl',
  'inshortsUrl', 'categories', 'tags', 'language', 'country', 'important', 'score', 'publishedAt', 'timestamp',
] as const

/** Sparse fieldsets: ?fields=title,content,imageUrl */
export function project(list: Article[], fields?: string[]): Partial<Article>[] {
  if (!fields?.length) return list
  const keep = fields.filter((f) => (ARTICLE_FIELDS as readonly string[]).includes(f)) as (keyof Article)[]
  if (!keep.length) return list
  return list.map((a) => Object.fromEntries(keep.map((k) => [k, a[k]])) as Partial<Article>)
}
