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
const BODY_STOP = new Set(
  'the a an of to in on for and or is as at by with from after over its his her be has have says said this that will which their into than been were was are also more crore rs lakh billion million per cent percent year years india indian'.split(' '),
)
type Fingerprint = { t: Set<string>; b: Set<string>; n: Set<string>; tn: Set<string> }
/** "79pc", "79 per cent", "79 percent" → "79%"; "6,929" → "6929". */
const normNums = (s: string) =>
  s
    .replace(/(\d),(\d)/g, '$1$2')
    .replace(/(\d+(?:\.\d+)?)\s*(?:pc|per\s*cent|percent)\b/gi, '$1%')
const isNum = (w: string) => /\d{2,}/.test(w) && !/^20\d\d$/.test(w)
/** Tokens of a story for same-news detection: title words, summary words, and distinctive numbers (₹18,355 → 18355). */
export function fingerprint(a: { title: string; content?: string | null }): Fingerprint {
  const tok = (s: string) =>
    normNums(s)
      .toLowerCase()
      .split(/[^\p{L}\p{N}.%]+/u)
      .map((w) => w.replace(/^\.+|\.+$/g, ''))
      .filter((w) => w.length > 1 && !BODY_STOP.has(w) && !STOP.has(w))
  const title = new Set(tok(a.title))
  const b = new Set(
    normNums(`${a.title} ${a.content ?? ''}`)
      .toLowerCase()
      .split(/[^\p{L}\p{N}.%]+/u)
      .map((w) => w.replace(/^\.+|\.+$/g, ''))
      .filter((w) => w.length > 2 && !BODY_STOP.has(w)),
  )
  return { t: title, b, n: new Set([...b].filter(isNum)), tn: new Set([...title].filter(isNum)) }
}
const overlap = (x: Set<string>, y: Set<string>) => {
  let i = 0
  for (const w of x) if (y.has(w)) i++
  return i
}
/**
 * Same news from different publishers. Tuned on real feeds: summary-word Jaccard ≥ 0.3, or a weaker
 * overlap backed by shared distinctive numbers ("79%", "₹18,355 crore"), or near-identical titles.
 */
export function sameStory(x: Fingerprint, y: Fingerprint): boolean {
  const ti = overlap(x.t, y.t)
  const tu = x.t.size + y.t.size - ti
  if (tu > 0 && ti / tu >= 0.6) return true
  const bi = overlap(x.b, y.b)
  const j = bi / Math.max(1, x.b.size + y.b.size - bi)
  const ni = overlap(x.n, y.n)
  // Same headline figure ("79%", "₹596 cr") plus two more shared headline words.
  const tni = overlap(x.tn, y.tn)
  if (tni >= 1 && ti - tni >= 2) return true
  return j >= 0.3 || (ni >= 2 && j >= 0.1) || (ni >= 1 && j >= 0.22)
}

export function dedupeSimilar(list: Article[]): Article[] {
  const kept: { a: Article; f: Fingerprint }[] = []
  for (const a of list) {
    const f = fingerprint(a)
    if (!kept.some((k) => sameStory(k.f, f))) kept.push({ a, f })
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
