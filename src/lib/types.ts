export type Lang = 'en' | 'hi'
export const LANGS: Lang[] = ['en', 'hi']

/** Shape of `news_obj` as returned by Inshorts (only the fields we use). */
export interface RawNewsObj {
  hash_id: string
  old_hash_id?: string
  author_name?: string
  content?: string
  source_url?: string
  source_name?: string
  title?: string
  bottom_headline?: string
  bottom_text?: string
  important?: boolean
  image_url?: string
  gallery_image_urls?: string[]
  shortened_url?: string
  created_at?: number
  score?: number
  category_names?: string[]
  relevancy_tags?: string[]
  tenant?: string
  country_code?: string
  impressive_score?: number
  video_url?: string
}

export interface Article {
  id: string
  slug: string | null
  title: string
  subtitle: string | null
  content: string
  author: string | null
  source: { name: string | null; url: string | null }
  imageUrl: string | null
  gallery: string[]
  shortUrl: string | null
  inshortsUrl: string | null
  categories: string[]
  tags: string[]
  language: Lang
  country: string | null
  important: boolean
  score: number | null
  publishedAt: string | null
  timestamp: number | null
}
