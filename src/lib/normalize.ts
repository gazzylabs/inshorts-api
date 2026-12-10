import type { Article, Lang, RawNewsObj } from './types.js'

const nonEmpty = (s?: string | null) => (s && s.trim() ? s.trim() : null)

/** Remove Inshorts' utm_* referral params so links are clean to share. */
export function cleanUrl(url?: string | null): string | null {
  if (!url) return null
  try {
    const u = new URL(url)
    for (const k of [...u.searchParams.keys()]) if (k.startsWith('utm_')) u.searchParams.delete(k)
    return u.toString()
  } catch {
    return url
  }
}

export function normalize(raw: RawNewsObj, lang: Lang): Article {
  const ts = typeof raw.created_at === 'number' ? raw.created_at : null
  const slug = nonEmpty(raw.old_hash_id)
  return {
    id: raw.hash_id,
    slug,
    title: (raw.title ?? '').trim(),
    // Inshorts' extra line under each card: "<bottom_text>: <bottom_headline>" (a follow-up fact, quote or related teaser).
    subtitle: nonEmpty([nonEmpty(raw.bottom_text?.replace(/^\s*(tap|click|swipe)\b.*$/i, '')), nonEmpty(raw.bottom_headline)].filter(Boolean).join(': ')),
    content: (raw.content ?? '').trim(),
    author: nonEmpty(raw.author_name),
    source: { name: nonEmpty(raw.source_name), url: cleanUrl(raw.source_url) },
    imageUrl: nonEmpty(raw.image_url),
    gallery: (raw.gallery_image_urls ?? []).filter(Boolean),
    shortUrl: nonEmpty(raw.shortened_url),
    inshortsUrl: slug ? `https://inshorts.com/${lang}/news/${slug}` : null,
    categories: [...new Set((raw.category_names ?? []).map((c) => c.toLowerCase()))],
    tags: [...new Set((raw.relevancy_tags ?? []).map((c) => c.toLowerCase()))],
    language: lang,
    country: nonEmpty(raw.country_code),
    important: !!raw.important,
    score: typeof raw.score === 'number' ? raw.score : null,
    publishedAt: ts ? new Date(ts).toISOString() : null,
    timestamp: ts,
  }
}

/** De-duplicate by id, keep first occurrence. */
export function uniq(articles: Article[]): Article[] {
  const seen = new Set<string>()
  return articles.filter((a) => (seen.has(a.id) ? false : (seen.add(a.id), true)))
}

export const byNewest = (a: Article, b: Article) => (b.timestamp ?? 0) - (a.timestamp ?? 0)
