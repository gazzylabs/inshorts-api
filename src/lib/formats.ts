import type { Article } from './types.js'

export const escapeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

/** Telegram HTML parse_mode only needs &, <, > escaped (and " inside attributes). */
export const escapeTg = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeTgAttr = (s: string) => escapeTg(s).replace(/"/g, '&quot;')

const link = (a: Article) => a.inshortsUrl ?? a.source.url ?? a.shortUrl ?? ''

export function toRss(opts: { title: string; selfUrl: string; description: string; articles: Article[] }) {
  const items = opts.articles
    .map((a) => {
      const cats = a.categories.map((c) => `<category>${escapeXml(c)}</category>`).join('')
      const img = a.imageUrl
        ? `<enclosure url="${escapeXml(a.imageUrl)}" type="image/jpeg" length="0"/><media:content url="${escapeXml(a.imageUrl)}" medium="image"/>`
        : ''
      const body = `${a.imageUrl ? `<p><img src="${escapeXml(a.imageUrl)}" alt=""/></p>` : ''}<p>${escapeXml(a.content)}</p>${
        a.source.url ? `<p>Source: <a href="${escapeXml(a.source.url)}">${escapeXml(a.source.name ?? 'Read more')}</a></p>` : ''
      }`
      return `<item><title>${escapeXml(a.title)}</title><link>${escapeXml(link(a))}</link><guid isPermaLink="false">${escapeXml(a.id)}</guid>${
        a.publishedAt ? `<pubDate>${new Date(a.publishedAt).toUTCString()}</pubDate>` : ''
      }${a.author ? `<dc:creator>${escapeXml(a.author)}</dc:creator>` : ''}${cats}<description>${escapeXml(a.content)}</description><content:encoded><![CDATA[${body.replace(/]]>/g, ']]&gt;')}]]></content:encoded>${img}</item>`
    })
    .join('')
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>${escapeXml(opts.title)}</title><link>https://inshorts.com</link><description>${escapeXml(opts.description)}</description><atom:link href="${escapeXml(opts.selfUrl)}" rel="self" type="application/rss+xml"/><lastBuildDate>${new Date().toUTCString()}</lastBuildDate><ttl>10</ttl>${items}</channel></rss>`
}

/** JSON Feed 1.1 (https://jsonfeed.org) */
export function toJsonFeed(opts: { title: string; selfUrl: string; articles: Article[] }) {
  return {
    version: 'https://jsonfeed.org/version/1.1',
    title: opts.title,
    home_page_url: 'https://inshorts.com',
    feed_url: opts.selfUrl,
    items: opts.articles.map((a) => ({
      id: a.id,
      url: link(a),
      external_url: a.source.url ?? undefined,
      title: a.title,
      content_text: a.content,
      image: a.imageUrl ?? undefined,
      date_published: a.publishedAt ?? undefined,
      authors: a.author ? [{ name: a.author }] : undefined,
      tags: [...a.categories, ...a.tags],
    })),
  }
}

export interface TelegramOptions {
  hashtags?: boolean
  footer?: string
  /** Include Inshorts' extra context line (default true). */
  subtitle?: boolean
  /** IANA zone for the "🕒 published" line, e.g. Asia/Kolkata. Omit to leave the line out. */
  timeZone?: string
}

/** "11 Dec, 11:57 AM IST" in the given zone; null when the time or zone is missing/invalid. */
export function publishedLabel(iso: string | null | undefined, timeZone?: string): string | null {
  if (!iso || !timeZone) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  try {
    const parts = new Intl.DateTimeFormat('en-IN', { timeZone, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZoneName: 'short' }).formatToParts(d)
    const get = (t: string) => parts.find((x) => x.type === t)?.value ?? ''
    let tz = get('timeZoneName')
    if (timeZone === 'Asia/Kolkata' || timeZone === 'Asia/Calcutta') tz = 'IST'
    return `${get('day')} ${get('month')}, ${get('hour')}:${get('minute')} ${get('dayPeriod').toUpperCase()} ${tz}`.trim()
  } catch {
    return null
  }
}

const hashtag = (s: string) => '#' + s.replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '')

/**
 * Builds a Telegram-ready HTML caption. Captions on photos are limited to 1024 chars,
 * so the body is trimmed to fit while keeping title, source and footer intact.
 */
/** Promo subtitles ("at mint: Tap to know more") carry no information. */
const PROMO = /\b(tap|click|swipe)\b.{0,20}\b(know|read|see)\s+more\b|^\s*(read|know)\s+more\b/i
/** True when the story has a real one-line context from Inshorts (shown as the 💡 line). */
export const hasContextLine = (a: { subtitle?: string | null }) => !!a.subtitle?.trim() && !PROMO.test(a.subtitle)

export function toTelegramHtml(a: Article, opts: TelegramOptions = {}, maxLen = 1024): string {
  const head = `<b>${escapeTg(a.title)}</b>`
  const extra = opts.subtitle !== false && hasContextLine(a) ? `💡 <i>${escapeTg(a.subtitle!)}</i>` : ''
  const tags =
    opts.hashtags !== false
      ? [...new Set([...a.categories, ...a.tags])].slice(0, 3).map(hashtag).filter((t) => t.length > 1).join(' ')
      : ''
  const src = a.source.url
    ? `📰 <a href="${escapeTgAttr(a.source.url)}">${escapeTg(a.source.name ?? 'Source')}</a>`
    : a.source.name
      ? `📰 ${escapeTg(a.source.name)}`
      : ''
  const when = publishedLabel(a.publishedAt, opts.timeZone)
  const tail = [when ? `🕒 ${when}` : '', src, tags, opts.footer ?? ''].filter(Boolean).join('\n')

  // Telegram counts visible characters, not markup; approximate by stripping tags.
  const visible = (s: string) => s.replace(/<[^>]+>/g, '').replace(/&(amp|lt|gt|quot);/g, '_').length
  const budget = maxLen - visible(head) - visible(extra) - visible(tail) - 8
  let body = a.content
  if (body.length > budget) body = body.slice(0, Math.max(0, budget - 1)).replace(/\s+\S*$/, '') + '…'
  return [head, escapeTg(body), extra, tail].filter(Boolean).join('\n\n')
}

export function telegramPayload(a: Article, opts: TelegramOptions = {}) {
  // One button: the original publisher's story, or the Inshorts page when there is no source link.
  const readUrl = a.source.url ?? a.inshortsUrl
  const buttons = readUrl ? [{ text: '📖 Read full story', url: readUrl }] : []
  return {
    photo: a.imageUrl,
    caption: toTelegramHtml(a, opts, 1024),
    text: toTelegramHtml(a, opts, 4096),
    parse_mode: 'HTML' as const,
    reply_markup: buttons.length ? { inline_keyboard: [buttons] } : undefined,
  }
}

/** CSV (RFC 4180). Works with Excel and Google Sheets: =IMPORTDATA("https://…/v1/news?format=csv") */
export function toCsv(articles: Article[]): string {
  const cols: [string, (a: Article) => unknown][] = [
    ['publishedAt', (a) => a.publishedAt],
    ['title', (a) => a.title],
    ['content', (a) => a.content],
    ['source', (a) => a.source.name],
    ['sourceUrl', (a) => a.source.url],
    ['imageUrl', (a) => a.imageUrl],
    ['categories', (a) => a.categories.join('|')],
    ['tags', (a) => a.tags.join('|')],
    ['author', (a) => a.author],
    ['important', (a) => a.important],
    ['inshortsUrl', (a) => a.inshortsUrl],
    ['id', (a) => a.id],
  ]
  const cell = (v: unknown) => {
    let s = v == null ? '' : String(v)
    // Guard against CSV/formula injection in spreadsheet apps.
    if (/^[=+\-@]/.test(s)) s = `'${s}`
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return [cols.map(([h]) => h).join(','), ...articles.map((a) => cols.map(([, f]) => cell(f(a))).join(','))].join('\r\n') + '\r\n'
}
