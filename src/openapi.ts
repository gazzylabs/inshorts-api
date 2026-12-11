import { PRESETS } from './lib/presets.js'

const langParam = { name: 'lang', in: 'query', schema: { type: 'string', enum: ['en', 'hi'], default: 'en' }, description: 'English or Hindi' }
const limit = (def: number, max: number) => ({ name: 'limit', in: 'query', schema: { type: 'integer', default: def, minimum: 1, maximum: max } })
const page = { name: 'page', in: 'query', schema: { type: 'integer', default: 1, minimum: 1 } }
const formatParam = {
  name: 'format',
  in: 'query',
  schema: { type: 'string', enum: ['json', 'rss', 'jsonfeed', 'csv', 'telegram'], default: 'json' },
  description: '`rss` / `jsonfeed` for feed readers & automation tools, `csv` for Excel / Google Sheets (`=IMPORTDATA(url)`), `telegram` for ready-to-send chat payloads (photo, HTML caption, buttons).',
}
const ok = (schema: object) => ({ 200: { description: 'OK', content: { 'application/json': { schema } } } })

const Article = {
  type: 'object',
  properties: {
    id: { type: 'string', example: 'dyn5n2ht-1' },
    slug: { type: 'string', nullable: true },
    title: { type: 'string' },
    subtitle: { type: 'string', nullable: true },
    content: { type: 'string', description: '~60 word summary' },
    author: { type: 'string', nullable: true },
    source: { type: 'object', properties: { name: { type: 'string' }, url: { type: 'string', format: 'uri' } } },
    imageUrl: { type: 'string', format: 'uri', nullable: true },
    gallery: { type: 'array', items: { type: 'string' } },
    shortUrl: { type: 'string', nullable: true },
    inshortsUrl: { type: 'string', nullable: true },
    categories: { type: 'array', items: { type: 'string' } },
    tags: { type: 'array', items: { type: 'string' } },
    language: { type: 'string', enum: ['en', 'hi'] },
    country: { type: 'string', nullable: true },
    important: { type: 'boolean' },
    score: { type: 'number', nullable: true },
    publishedAt: { type: 'string', format: 'date-time' },
    timestamp: { type: 'integer', description: 'Unix ms' },
  },
}

const NewsList = {
  type: 'object',
  properties: {
    success: { type: 'boolean' },
    data: {
      type: 'object',
      properties: {
        lang: { type: 'string' },
        category: { type: 'object', properties: { key: { type: 'string' }, label: { type: 'string' }, kind: { type: 'string' } } },
        count: { type: 'integer' },
        articles: { type: 'array', items: { $ref: '#/components/schemas/Article' } },
      },
    },
    pagination: {
      type: 'object',
      properties: {
        limit: { type: 'integer' },
        page: { type: 'integer', nullable: true },
        nextPage: { type: 'integer', nullable: true },
        nextCursor: { type: 'string', nullable: true },
        hasMore: { type: 'boolean' },
        total: { type: 'integer', nullable: true },
      },
    },
  },
}

const csvList = (name: string, description: string, example?: string) => ({
  name,
  in: 'query',
  schema: { type: 'string' },
  description: `${description} Comma-separated.`,
  ...(example ? { example } : {}),
})

/** Filters accepted by every list endpoint. */
const filterParams = [
  { name: 'preset', in: 'query', schema: { type: 'string', enum: Object.keys(PRESETS) }, description: 'Ready-made bundle of categories + filters (see `/v1/presets`). Any other parameter overrides it.' },
  csvList('exclude', 'Drop stories in any of these categories/tags.', 'politics,entertainment,sports'),
  csvList('tags', 'Keep only stories having at least one of these categories/tags.', 'finance,banks_financials'),
  csvList('keywords', 'Keep only stories whose title/summary mention one of these words or phrases. Whole-word match, simple plurals included (`stock` → stocks); end a word with `*` for prefix match (`invest*`).', 'sensex,nifty,ipo,mutual fund'),
  { name: 'min_relevance', in: 'query', schema: { type: 'integer', minimum: 0, maximum: 50 }, description: 'With `keywords`: minimum relevance (3 × distinct keywords in the headline + distinct keywords in the summary). `3` = a keyword in the headline or three in the summary.' },
  csvList('exclude_keywords', 'Drop stories mentioning any of these words or phrases.', 'crypto,betting'),
  csvList('sources', 'Only these publishers (case-insensitive, partial match).', 'Moneycontrol,Reuters,Livemint'),
  csvList('exclude_sources', 'Never these publishers.'),
  { name: 'since', in: 'query', schema: { type: 'string' }, description: 'Only stories published after this (unix seconds/ms or ISO date). Ideal for polling.' },
  { name: 'until', in: 'query', schema: { type: 'string' }, description: 'Only stories published before this.' },
  { name: 'hours', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 720 }, description: 'Shortcut for `since`: only the last N hours.' },
  { name: 'important', in: 'query', schema: { type: 'boolean' }, description: 'Only stories Inshorts flags as important.' },
  { name: 'has_image', in: 'query', schema: { type: 'boolean' }, description: 'Only stories with an image.' },
  { name: 'dedupe', in: 'query', schema: { type: 'boolean' }, description: 'Collapse near-identical stories from different publishers.' },
  { name: 'sort', in: 'query', schema: { type: 'string', enum: ['newest', 'oldest', 'popular'], default: 'newest' } },
  { name: 'fields', in: 'query', schema: { type: 'string' }, description: 'Sparse fieldset for lighter responses, e.g. `title,content,imageUrl,source,publishedAt`.' },
  { name: 'scan', in: 'query', schema: { type: 'integer', minimum: 10, maximum: 200 }, description: 'With filters or several categories: how many recent stories per category to scan (default ≈ 2× page×limit, min 60).' },
]

const newsParams = [
  langParam,
  limit(10, 100),
  page,
  { name: 'cursor', in: 'query', schema: { type: 'string' }, description: 'Unfiltered `all` / `top` only: pass `pagination.nextCursor` for infinite scroll.' },
  ...filterParams,
  formatParam,
]

export function openapi(server: string) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Inshorts News API',
      version: '1.1.0',
      description:
        'Free, fast, universal API for Inshorts 60-word news. Use it from websites, apps, bots, spreadsheets, RSS readers, n8n/Zapier/Make, or any HTTP client — CORS is open and no key is required.\n\nLatest, top & trending feeds, 16 categories, live topics, multi-category queries, rich filters (keywords, sources, exclusions, time windows, images, de-duplication), presets, search, single articles and digests — as JSON, RSS, JSON Feed, CSV or chat-ready messages. English & Hindi.\n\nCategory values: `all`, `top`, `trending`, `national`, `business`, `politics`, `sports`, `technology`, `startup`, `entertainment`, `hatke`, `world`, `automobile`, `science`, `travel`, `miscellaneous`, `fashion`, `education`, `health` — or any topic tag from `/v1/topics` (e.g. `FINANCE`, `banking`, `cricket`).',
    },
    servers: [{ url: server }],
    tags: [{ name: 'News' }, { name: 'Discovery' }, { name: 'Telegram' }, { name: 'System' }],
    paths: {
      '/v1/news/{category}': {
        get: {
          tags: ['News'],
          summary: 'News by category, feed or topic',
          parameters: [{ name: 'category', in: 'path', required: true, schema: { type: 'string', default: 'all' } }, ...newsParams],
          responses: ok({ $ref: '#/components/schemas/NewsList' }),
        },
      },
      '/v1/news': {
        get: {
          tags: ['News'],
          summary: 'News from one or many categories, with filters',
          description: 'Multiple categories are merged newest-first: `?category=finance,business,startup`. Combine with any filter, e.g. `?category=business&keywords=ipo,sensex&hours=24&exclude=politics`.',
          parameters: [{ name: 'category', in: 'query', schema: { type: 'string', default: 'all' }, description: 'One or more categories/topics, comma-separated. Defaults to the preset’s categories, or `all`.' }, ...newsParams],
          responses: ok({ $ref: '#/components/schemas/NewsList' }),
        },
      },
      '/v1/search': {
        get: {
          tags: ['News'],
          summary: 'Search recent news',
          description: 'Ranks the ~300 most recent and trending stories by relevance, merged with any matching Inshorts topic tag.',
          parameters: [{ name: 'q', in: 'query', required: true, schema: { type: 'string' } }, langParam, limit(20, 50), ...filterParams.filter((p) => !['scan', 'sort', 'preset'].includes(p.name)), formatParam],
          responses: ok({ type: 'object' }),
        },
      },
      '/v1/articles/{id}': {
        get: {
          tags: ['News'],
          summary: 'Single article by id, slug or inshorts.com URL',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, langParam],
          responses: { ...ok({ type: 'object', properties: { success: { type: 'boolean' }, data: { $ref: '#/components/schemas/Article' } } }), 404: { description: 'Not found' } },
        },
      },
      '/v1/digest': {
        get: {
          tags: ['News'],
          summary: 'Latest N stories from several categories at once',
          parameters: [
            { name: 'categories', in: 'query', schema: { type: 'string', default: 'national,world,business,sports,technology,entertainment' } },
            { name: 'per', in: 'query', schema: { type: 'integer', default: 3, maximum: 10 } },
            langParam,
            ...filterParams.filter((p) => !['scan', 'fields'].includes(p.name)),
            { name: 'format', in: 'query', schema: { type: 'string', enum: ['json', 'rss', 'jsonfeed', 'csv', 'telegram'] } },
          ],
          responses: ok({ type: 'object' }),
        },
      },
      '/v1/rss/{category}': {
        get: {
          tags: ['News'],
          summary: 'RSS 2.0 feed (with images) for any category',
          parameters: [{ name: 'category', in: 'path', required: true, schema: { type: 'string' }, description: 'One or more, comma-separated' }, langParam, limit(25, 100), ...filterParams],
          responses: { 200: { description: 'RSS', content: { 'application/rss+xml': {} } } },
        },
      },
      '/v1/rss': {
        get: {
          tags: ['News'],
          summary: 'RSS feed from a preset or category list, e.g. `/v1/rss?preset=wealth`',
          parameters: [{ name: 'category', in: 'query', schema: { type: 'string' } }, langParam, limit(25, 100), ...filterParams],
          responses: { 200: { description: 'RSS', content: { 'application/rss+xml': {} } } },
        },
      },
      '/v1/presets': { get: { tags: ['Discovery'], summary: 'Ready-made filter presets (wealth, markets, personal-finance, startups, tech)', responses: ok({ type: 'object' }) } },
      '/v1/categories': { get: { tags: ['Discovery'], summary: 'Supported categories', parameters: [langParam], responses: ok({ type: 'object' }) } },
      '/v1/topics': { get: { tags: ['Discovery'], summary: 'Live trending topics from Inshorts', parameters: [langParam], responses: ok({ type: 'object' }) } },
      '/v1/telegram/preview': {
        get: {
          tags: ['Telegram'],
          summary: 'Preview the next Telegram posts (dry run, nothing is sent)',
          parameters: [{ name: 'category', in: 'query', schema: { type: 'string' } }, langParam, limit(5, 20)],
          responses: ok({ type: 'object' }),
        },
      },
      '/v1/telegram/run': {
        post: {
          tags: ['Telegram'],
          summary: 'Post new stories to your channel (cron target)',
          description: 'Requires `Authorization: Bearer $CRON_SECRET`. Add `?dry=1` to simulate.',
          security: [{ bearer: [] }],
          responses: ok({ type: 'object' }),
        },
      },
      '/health': { get: { tags: ['System'], summary: 'Upstream health check', responses: ok({ type: 'object' }) } },
    },
    components: {
      schemas: { Article, NewsList },
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer' },
        apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key', description: 'Only when the server sets API_KEYS' },
      },
    },
  }
}

export const docsHtml = (specUrl: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Inshorts News API — Docs</title></head>
<body><div id="app"></div>
<script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.88.0/dist/browser/standalone.js" integrity="sha384-EqxZbpc6fWzLoOtNJjm24j61zNQ6Rx5036TDFn84mI+ScgpUOYBghjuYMGddOviy" crossorigin="anonymous"></script>
<script>Scalar.createApiReference('#app', { url: '${specUrl}', theme: 'purple', showDeveloperTools: 'never', showToolbar: 'never' })</script>
</body></html>`
