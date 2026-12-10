import { fetchTrendingTopics, type FeedName } from './upstream.js'
import type { Lang } from './types.js'

/** Core Inshorts sections (NEWS_CATEGORY). Verified against inshorts.com, Dec 2026. */
export const CATEGORIES: { slug: string; tag: string; label: string; hindi: boolean }[] = [
  { slug: 'national', tag: 'national', label: 'India', hindi: true },
  { slug: 'business', tag: 'business', label: 'Business', hindi: true },
  { slug: 'politics', tag: 'politics', label: 'Politics', hindi: true },
  { slug: 'sports', tag: 'sports', label: 'Sports', hindi: true },
  { slug: 'technology', tag: 'technology', label: 'Technology', hindi: true },
  { slug: 'startup', tag: 'startup', label: 'Startups', hindi: false },
  { slug: 'entertainment', tag: 'entertainment', label: 'Entertainment', hindi: true },
  { slug: 'hatke', tag: 'hatke', label: 'Hatke (offbeat)', hindi: true },
  { slug: 'world', tag: 'world', label: 'International', hindi: true },
  { slug: 'automobile', tag: 'automobile', label: 'Automobile', hindi: false },
  { slug: 'science', tag: 'science', label: 'Science', hindi: false },
  { slug: 'travel', tag: 'travel', label: 'Travel', hindi: false },
  { slug: 'miscellaneous', tag: 'miscellaneous', label: 'Miscellaneous', hindi: true },
  { slug: 'fashion', tag: 'fashion', label: 'Fashion', hindi: false },
  { slug: 'education', tag: 'education', label: 'Education', hindi: false },
  { slug: 'health', tag: 'Health___Fitness', label: 'Health & Fitness', hindi: false },
]

/** Special cursor-paginated feeds. */
export const FEEDS: Record<string, { feed: FeedName; label: string }> = {
  all: { feed: 'all_news', label: 'All news (latest first)' },
  top: { feed: 'top_stories', label: 'Top stories' },
  trending: { feed: 'trending', label: 'Trending now' },
}

const ALIASES: Record<string, string> = {
  latest: 'all',
  all_news: 'all',
  news: 'all',
  top_stories: 'top',
  india: 'national',
  international: 'world',
  tech: 'technology',
  startups: 'startup',
  bollywood: 'entertainment',
  auto: 'automobile',
  cars: 'automobile',
  offbeat: 'hatke',
  misc: 'miscellaneous',
  health_fitness: 'health',
  health___fitness: 'health',
  fitness: 'health',
  finance: 'FINANCE',
  personal_finance: 'PERSONAL_FINANCE',
  personal__finance: 'PERSONAL_FINANCE',
  banking: 'BANKS___FINANCIALS',
  banks: 'BANKS___FINANCIALS',
  banks_financials: 'BANKS___FINANCIALS',
  banks___financials: 'BANKS___FINANCIALS',
  defence: 'DEFENCE',
  defense: 'DEFENCE',
  explainers: 'EXPLAINERS',
  lifestyle: 'Lifestyle',
}

export type Resolved =
  | { kind: 'feed'; key: string; feed: FeedName; label: string }
  | { kind: 'tag'; key: string; tag: string; type: 'NEWS_CATEGORY' | 'CUSTOM_CATEGORY'; label: string }

/** "BANKS___FINANCIALS" → "Banks & Financials", "personal_finance" → "Personal Finance" */
const prettyLabel = (tag: string) =>
  tag
    .replace(/___/g, ' & ')
    .replace(/_+/g, ' ')
    .toLowerCase()
    .replace(/(^|\s)\p{L}/gu, (m) => m.toUpperCase())

const norm = (s: string) => s.trim().toLowerCase().replace(/[\s&-]+/g, '_')

export async function resolveCategory(lang: Lang, input: string): Promise<Resolved> {
  const raw = input.trim()
  const n = norm(raw)
  const aliased = ALIASES[n] ?? n

  if (FEEDS[aliased]) return { kind: 'feed', key: aliased, ...FEEDS[aliased] }

  const core = CATEGORIES.find((c) => c.slug === aliased || c.tag.toLowerCase() === aliased)
  if (core) return { kind: 'tag', key: core.slug, tag: core.tag, type: 'NEWS_CATEGORY', label: core.label }

  // Live topics (e.g. FINANCE, Russia-Ukraine_Conflict, Hindi topics)
  try {
    const topics = await fetchTrendingTopics(lang)
    const target = ALIASES[n] ?? raw
    const t = topics.find(
      (x) => x.tag === target || norm(x.tag) === norm(target) || norm(x.label) === norm(target),
    )
    if (t)
      return {
        kind: 'tag',
        key: t.tag,
        tag: t.tag,
        type: t.type === 'NEWS_CATEGORY' ? 'NEWS_CATEGORY' : 'CUSTOM_CATEGORY',
        label: t.label,
      }
  } catch {
    /* topics list unavailable: fall through to free tag */
  }

  // Free-form topic tag such as "cricket", "bitcoin", "ipl"
  const tag = ALIASES[n] ?? raw.replace(/\s+/g, '_')
  return { kind: 'tag', key: tag, tag, type: 'CUSTOM_CATEGORY', label: prettyLabel(tag) }
}

export function listCategories(lang: Lang) {
  return [
    ...Object.entries(FEEDS).map(([slug, f]) => ({ slug, label: f.label, kind: 'feed' as const })),
    ...CATEGORIES.filter((c) => lang === 'en' || c.hindi).map((c) => ({
      slug: c.slug,
      label: c.label,
      kind: 'category' as const,
    })),
  ]
}
