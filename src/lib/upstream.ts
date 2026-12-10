/**
 * Thin client for the (unofficial) endpoints used by inshorts.com itself.
 * Verified Dec 2026:
 *   GET  https://inshorts.com/api/{lang}/news?category=all_news|top_stories|trending&max_limit=N&include_card_data=true[&news_offset=ID]
 *   GET  https://inshorts.com/api/{lang}/search/trending_topics
 *   GET  https://inshorts.com/api/{lang}/search/trending_topics/{tag}?page=N&type=NEWS_CATEGORY|CUSTOM_CATEGORY   (10 / page, newest first)
 *   POST https://read-api.newsinshorts.com/{lang}/v2/hash_id/search   { news_hash_ids: [...] }
 */
import { cached } from './cache.js'
import type { Lang, RawNewsObj } from './types.js'

const WEB = 'https://inshorts.com'
const READ_API = 'https://read-api.newsinshorts.com'
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const TIMEOUT_MS = 10_000

export class UpstreamError extends Error {
  constructor(
    message: string,
    public status = 502,
  ) {
    super(message)
  }
}

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  let lastErr: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        headers: {
          'User-Agent': UA,
          Accept: 'application/json',
          'X-REGION-ID': 'IN',
          ...(init.headers ?? {}),
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (res.status === 400 || res.status === 404) {
        const text = await res.text()
        throw new UpstreamError(`Upstream rejected request: ${text.slice(0, 120)}`, 404)
      }
      if (!res.ok) throw new UpstreamError(`Upstream HTTP ${res.status}`)
      return (await res.json()) as T
    } catch (err) {
      lastErr = err
      if (err instanceof UpstreamError && err.status === 404) throw err
    }
  }
  if (lastErr instanceof UpstreamError) throw lastErr
  throw new UpstreamError(`Upstream unreachable: ${(lastErr as Error)?.message ?? 'unknown error'}`)
}

type FeedItem = { hash_id: string; type?: string; news_type?: string; news_obj?: RawNewsObj }

export type FeedName = 'all_news' | 'top_stories' | 'trending'

export interface FeedPage {
  items: RawNewsObj[]
  minNewsId: string | null
}

const isNews = (i: FeedItem) => (i.type ?? i.news_type) === 'NEWS' && !!i.news_obj

/** Cursor-paginated feeds (latest / top / trending). */
export function fetchFeed(lang: Lang, feed: FeedName, limit: number, offset?: string): Promise<FeedPage> {
  const qs = new URLSearchParams({
    category: feed,
    max_limit: String(limit),
    include_card_data: 'true',
  })
  if (offset) qs.set('news_offset', offset)
  const url = `${WEB}/api/${lang}/news?${qs}`
  const ttl = feed === 'trending' ? 120_000 : 60_000
  return cached(`feed:${url}`, ttl, async () => {
    const json = await request<{ data: { news_list: FeedItem[]; min_news_id?: string } }>(url)
    const list = json.data?.news_list ?? []
    return {
      items: list.filter(isNews).map((i) => i.news_obj!),
      minNewsId: json.data?.min_news_id ?? null,
    }
  })
}

export interface TagPage {
  items: RawNewsObj[]
  totalPages: number
  totalCards: number
  page: number
}

/** Page-based category / topic feed (10 per page, newest first). */
export function fetchTag(lang: Lang, tag: string, type: string, page: number): Promise<TagPage> {
  const url = `${WEB}/api/${lang}/search/trending_topics/${encodeURIComponent(tag)}?page=${page}&type=${type}`
  return cached(`tag:${url}`, page === 1 ? 60_000 : 300_000, async () => {
    const json = await request<{
      data: { suggested_news?: FeedItem[]; total_page?: number; total_cards?: number; page_num?: number }
    }>(url)
    const d = json.data ?? {}
    return {
      items: (d.suggested_news ?? []).filter(isNews).map((i) => i.news_obj!),
      totalPages: d.total_page ?? 0,
      totalCards: d.total_cards ?? 0,
      page: d.page_num ?? page,
    }
  })
}

export interface RawTopic {
  label: string
  tag: string
  type: string
  priority?: number
  image_url?: string
  night_image_url?: string
}

export function fetchTrendingTopics(lang: Lang): Promise<RawTopic[]> {
  const url = `${WEB}/api/${lang}/search/trending_topics`
  return cached(`topics:${url}`, 30 * 60_000, async () => {
    const json = await request<{ data: { trending_tags?: RawTopic[] } }>(url)
    return json.data?.trending_tags ?? []
  })
}

/** Look up full articles by hash_id (e.g. "dyn5n2ht-1"). */
export function fetchByHashIds(lang: Lang, ids: string[]): Promise<RawNewsObj[]> {
  const key = `ids:${lang}:${[...ids].sort().join(',')}`
  return cached(key, 60 * 60_000, async () => {
    const json = await request<{ news_objs?: RawNewsObj[] }>(`${READ_API}/${lang}/v2/hash_id/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ news_hash_ids: ids }),
    })
    return json.news_objs ?? []
  })
}
