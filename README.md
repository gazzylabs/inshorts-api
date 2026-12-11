# Inshorts News API

**Free, open API for short news, usable from any website, app, spreadsheet, RSS reader, automation tool or bot.**

- **Live API:** https://inshorts-api-dusky.vercel.app
- **Docs and request builder:** https://gazzylabs.github.io/inshorts-api/
- **API reference (OpenAPI 3.1):** https://gazzylabs.github.io/inshorts-api/reference.html

```bash
curl "https://inshorts-api-dusky.vercel.app/v1/news?preset=wealth&hours=24&limit=10"
```

CORS is open, and you don't need an account or key.

> Unofficial and not affiliated with Inshorts. Stories belong to Inshorts and the original publishers. Every story includes its `source` link, so keep that attribution when you republish.

## What you get

- **Feeds:** latest, top stories and trending.
- **Categories:** 16 sections (India, business, politics, sports, technology, startups, entertainment, world, science, health…).
- **Topics:** live topics such as `FINANCE`, `banking`, `personal_finance` and `cricket`.
- **Multi-category feeds:** `?category=finance,business,startup` merges them newest first.
- **Filters:** keywords, excluded keywords, excluded categories, tags, publishers, time windows, images only, important only, duplicate merging, sorting and lighter responses.
- **Presets:** ready-made bundles like `wealth-building` (personal finance, saving, long-term investing, startups & valuations; no scams or market ticks), `business-wealth` (company money moves), `ideas` (business, ideas & curiosity), `wealth`, `markets`, `personal-finance`, `startups` and `tech`. Any parameter you add overrides the preset.
- **Formats:**
  - JSON
  - RSS 2.0 with images
  - JSON Feed
  - CSV (Excel, and Google Sheets `=IMPORTDATA`)
  - Chat-ready messages (Telegram payloads; Discord works from JSON)
- **Languages:** English and Hindi (`?lang=hi`).
- **More endpoints:** search, single articles (by id, slug or inshorts.com link) and digests.
- **Built in:** caching, CDN headers, a `/health` probe, OpenAPI docs and optional API keys for private deployments.

## Endpoints

| Endpoint | Returns |
|---|---|
| `GET /v1/news/{category}` | A category, topic or feed (`all`, `top`, `trending`). Takes every filter. |
| `GET /v1/news?category=a,b` | Several categories merged, or `?preset=wealth`. |
| `GET /v1/search?q=gold price` | Relevance-ranked search over recent and trending stories, plus matching topics. |
| `GET /v1/articles/{id\|slug\|url}` | One story. |
| `GET /v1/digest?categories=a,b&per=3` | The latest N stories from each category. |
| `GET /v1/rss/{category}` · `GET /v1/rss?preset=wealth` | An RSS feed. |
| `GET /v1/presets` · `/v1/categories` · `/v1/topics` | What you can ask for. |
| `GET /health` | Reachability of the news source. |

## Filters

These work on `/v1/news`, `/v1/rss`, `/v1/search` and `/v1/digest`. Lists are comma-separated.

| Parameter | What it does | Example |
|---|---|---|
| `category` | One or more categories or topics | `business,startup` |
| `preset` | A bundle of categories and filters | `wealth` |
| `keywords` | Keep stories that mention any of these. Whole words, plurals included; end with `*` to match the start of a word. | `ipo,sensex,mutual fund` |
| `exclude_keywords` | Drop stories that mention any of these | `crypto,betting` |
| `exclude` | Drop stories in these categories or tags | `politics,sports` |
| `tags` | Keep only stories with one of these categories or tags | `finance` |
| `sources` / `exclude_sources` | Only, or never, these publishers (partial names work) | `Reuters,Moneycontrol` |
| `hours` · `since` · `until` | Time window (`since` and `until` take a unix time or ISO date) | `hours=6` |
| `has_image` · `important` | Only stories with a photo, or important ones | `true` |
| `dedupe` | Merge the same story from different publishers | `true` |
| `sort` | `newest`, `oldest` or `popular` | `popular` |
| `fields` | Return only these fields | `title,content,imageUrl` |
| `format` | `json`, `rss`, `jsonfeed`, `csv` or `telegram` | `rss` |
| `lang` | `en` or `hi` | `hi` |
| `limit` · `page` · `cursor` | Up to 100 per page. Plain `all` / `top` feeds also give `pagination.nextCursor` for endless scrolling. | `limit=20&page=2` |

**How filtering works:** a single category with no filters goes straight to the source, which allows deep paging. With filters or several categories, the API scans the most recent stories of each category (`scan`, default 60, max 200), then merges, filters, removes duplicates, sorts and pages them. `pagination.total` is the number of matches in that window.

## Use it anywhere

The docs site has a request builder, and copy-ready recipes for websites, Python, Google Sheets, RSS readers and WordPress, n8n/Zapier/Make, Telegram/Discord bots and curl. A few examples:

```text
Google Sheets   =IMPORTDATA("https://inshorts-api-dusky.vercel.app/v1/news?preset=markets&format=csv")
RSS reader      https://inshorts-api-dusky.vercel.app/v1/rss?preset=wealth
Polling         https://inshorts-api-dusky.vercel.app/v1/news?category=business&since=2026-12-10T12:00:00Z
```

```js
const { data } = await (await fetch('https://inshorts-api-dusky.vercel.app/v1/news/technology?limit=5')).json()
data.articles.forEach((a) => console.log(a.title, a.source.url))
```

## Run your own copy

The public URL is free to use; please cache responses on your side. For guaranteed capacity, run your own copy. It's one small TypeScript ([Hono](https://hono.dev)) app with no database.

```bash
git clone https://github.com/gazzylabs/inshorts-api && cd inshorts-api
npm install
npm run dev            # http://localhost:3000  (docs at /docs)
npm test               # typecheck + poster tests + live smoke tests (incl. every filter)
```

- **Vercel:** `npx vercel deploy`. The Hono app in `src/index.ts` is detected automatically.
- **Docker / Render / Railway / VPS:** `docker build -t inshorts-api . && docker run -p 3000:3000 inshorts-api`, or `npm start`.
- **Private deployment:** set `API_KEYS=key1,key2`. Callers then send `x-api-key`, and responses are no longer cached by shared CDNs.

After deploying, open `/health`. It confirms the news source answers from your host's network. To point the docs site at your copy, change `docs/config.js`.

## Auto-posting to a channel (optional)

The repo includes a small poster that sends new stories to a Telegram channel. It uses the same presets and filters as the API:

- **Each post:** a photo, a bold headline, the summary, a source link, hashtags and your footer, plus *Read full story* / *Inshorts* buttons.
- **Duplicates:** it never posts the same story twice.
- **First run:** it doesn't flood the channel; it only remembers what's already out.
- **Errors:** it handles rate limits, falls back to text if Telegram rejects an image, and fails loudly if the news source is unreachable.

```bash
cp .env.example .env         # set TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, TELEGRAM_PRESET=wealth …
npm run telegram -- --dry    # preview
npm run telegram             # post new stories (state in .telegram-state.json)
```

Run it on a schedule however suits you:

- **Windows:** Task Scheduler with `scripts/run-telegram-hidden.vbs`, every 15 minutes.
- **Linux/macOS:** cron.
- **GitHub Actions:** `.github/workflows/telegram.yml`. Uncomment its schedule and add the secrets.
- **Serverless:** `POST /v1/telegram/run` with `CRON_SECRET` and an Upstash Redis store.

All settings are in [`.env.example`](.env.example).

## How it works

The API reads the same public JSON endpoints that the inshorts.com website uses:
- `inshorts.com/api/{lang}/news` for the feeds.
- `inshorts.com/api/{lang}/search/trending_topics/{tag}` for categories and topics.
- `read-api.newsinshorts.com` for lookups by id.

It normalizes the results and caches them for 1–30 minutes. If the source changes, `npm run smoke` shows exactly what broke.

Earlier projects (like `sumitkolhe/inshorts-api`) depend on `news-search.newsinshorts.com`, which now rejects requests that don't come from the app.

## License

MIT for the code. News content belongs to Inshorts and its publishers.
