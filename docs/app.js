;(() => {
  const API = (window.INSHORTS_API || '').replace(/\/$/, '')
  const $ = (s) => document.querySelector(s)

  const PRESETS = [
    ['', 'Latest news'],
    ['wealth-building', 'Wealth building'],
    ['ideas', 'Business & ideas'],
    ['business-wealth', 'Business & wealth'],
    ['wealth', 'Wealth creation'],
    ['markets', 'Stock markets'],
    ['personal-finance', 'Personal finance'],
    ['startups', 'Startups & funding'],
    ['tech', 'Technology'],
  ]
  const CATEGORIES = [
    ['top', 'Top stories'], ['trending', 'Trending'], ['national', 'India'], ['business', 'Business'],
    ['finance', 'Finance'], ['banking', 'Banking'], ['startup', 'Startups'], ['technology', 'Technology'],
    ['world', 'World'], ['politics', 'Politics'], ['sports', 'Sports'], ['entertainment', 'Entertainment'],
    ['science', 'Science'], ['automobile', 'Auto'], ['health', 'Health'], ['education', 'Education'],
    ['travel', 'Travel'], ['hatke', 'Offbeat'],
  ]
  const FORMATS = [['json', 'JSON'], ['rss', 'RSS'], ['csv', 'CSV'], ['jsonfeed', 'JSON Feed'], ['telegram', 'Chat messages']]
  // Order of params in the URL (keeps it readable and stable).
  const ORDER = ['preset', 'category', 'keywords', 'exclude_keywords', 'exclude', 'sources', 'hours', 'sort', 'lang', 'has_image', 'important', 'dedupe', 'limit', 'format']

  const state = { preset: '', categories: [], format: 'json' }
  const form = $('#form')

  // ---------- chips ----------
  function chip(label, attrs) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'chip'
    b.textContent = label
    for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v)
    return b
  }
  function radioGroup(el, items, key) {
    el.replaceChildren(
      ...items.map(([value, label]) => {
        const b = chip(label, { role: 'radio', 'aria-checked': String(state[key] === value), 'data-value': value })
        b.addEventListener('click', () => {
          state[key] = value
          if (key === 'preset') state.categories = []
          renderChips()
          update()
        })
        return b
      }),
    )
  }
  function renderChips() {
    radioGroup($('#presets'), PRESETS, 'preset')
    radioGroup($('#formats'), FORMATS, 'format')
    $('#categories').replaceChildren(
      ...CATEGORIES.map(([value, label]) => {
        const on = state.categories.includes(value)
        const b = chip(label, { 'aria-pressed': String(on), 'data-value': value })
        b.addEventListener('click', () => {
          state.categories = on ? state.categories.filter((c) => c !== value) : [...state.categories, value]
          renderChips()
          update()
        })
        return b
      }),
    )
  }

  // ---------- URL ----------
  const clean = (v) => v.split(',').map((s) => s.trim()).filter(Boolean).join(',')
  function params(overrides = {}) {
    const fd = new FormData(form)
    const p = {
      preset: state.preset,
      category: state.categories.join(','),
      keywords: clean(fd.get('keywords') || ''),
      exclude_keywords: clean(fd.get('exclude_keywords') || ''),
      exclude: clean(fd.get('exclude') || ''),
      sources: clean(fd.get('sources') || ''),
      hours: fd.get('hours') || '',
      sort: fd.get('sort') || '',
      lang: fd.get('lang') || '',
      has_image: fd.get('has_image') ? 'true' : '',
      important: fd.get('important') ? 'true' : '',
      dedupe: fd.get('dedupe') ? 'true' : '',
      limit: fd.get('limit') === '10' ? '' : fd.get('limit'),
      format: state.format === 'json' ? '' : state.format,
      ...overrides,
    }
    return ORDER.filter((k) => p[k]).map((k) => [k, p[k]])
  }
  const qs = (pairs) => pairs.map(([k, v]) => `${k}=${encodeURIComponent(v).replace(/%2C/g, ',')}`).join('&')
  const buildUrl = (overrides) => {
    const q = qs(params(overrides))
    return `${API}/v1/news${q ? `?${q}` : ''}`
  }

  let lastPairs = {}
  function renderUrl() {
    const pairs = params()
    const el = $('#url')
    el.replaceChildren()
    const base = document.createElement('span')
    base.className = 'p-base'
    base.textContent = `${API}/v1/news`
    el.append(base)
    pairs.forEach(([k, v], i) => {
      const key = document.createElement('span')
      key.className = 'p-key'
      key.textContent = `${i ? '&' : '?'}${k}=`
      const val = document.createElement('span')
      val.className = 'p-val' + (lastPairs[k] !== v ? ' fresh' : '')
      val.textContent = encodeURIComponent(v).replace(/%2C/g, ',')
      el.append(key, val)
    })
    lastPairs = Object.fromEntries(pairs)
    $('#open').href = buildUrl()
  }

  // ---------- results ----------
  const ago = (ts) => {
    const m = Math.round((Date.now() - ts) / 60000)
    if (m < 60) return `${Math.max(m, 1)} min ago`
    const h = Math.round(m / 60)
    return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`
  }
  const safeUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u : null)

  function storyEl(a) {
    const li = document.createElement('li')
    li.className = 'story'
    const img = document.createElement('img')
    const src = safeUrl(a.imageUrl)
    if (src) img.src = src
    img.alt = ''
    img.loading = 'lazy'
    img.referrerPolicy = 'no-referrer'
    const body = document.createElement('div')
    const h = document.createElement('h3')
    h.textContent = a.title
    const p = document.createElement('p')
    p.textContent = a.content
    const meta = document.createElement('div')
    meta.className = 'meta'
    if (a.timestamp) {
      const t = document.createElement('span')
      t.textContent = ago(a.timestamp)
      if (Date.now() - a.timestamp < 3600_000) t.className = 'new'
      meta.append(t)
    }
    const srcUrl = safeUrl(a.source && a.source.url)
    if (a.source && a.source.name) {
      const s = srcUrl ? document.createElement('a') : document.createElement('span')
      s.textContent = a.source.name
      if (srcUrl) Object.assign(s, { href: srcUrl, target: '_blank', rel: 'noopener' })
      meta.append(s)
    }
    const cats = [...new Set(a.categories || [])].slice(0, 3)
    if (cats.length) {
      const c = document.createElement('span')
      c.className = 'tag'
      c.textContent = cats.join(', ').replace(/_+/g, ' ')
      meta.append(c)
    }
    body.append(h, p, meta)
    li.append(src ? img : document.createElement('span'), body)
    return li
  }

  let seq = 0
  async function load() {
    const my = ++seq
    const wrap = $('#results-wrap')
    wrap.setAttribute('aria-busy', 'true')
    const url = buildUrl()
    try {
      const res = await fetch(url)
      if (my !== seq) return
      const raw = $('#raw')
      const list = $('#stories')
      if (state.format !== 'json') {
        const text = await res.text()
        if (my !== seq) return
        list.replaceChildren()
        raw.hidden = false
        raw.textContent = state.format === 'csv' || state.format === 'rss' ? text : JSON.stringify(JSON.parse(text), null, 2)
        $('#summary').textContent = `${res.ok ? 'Here is' : 'Error:'} the ${FORMATS.find((f) => f[0] === state.format)[1]} output.`
        return
      }
      const json = await res.json()
      if (my !== seq) return
      raw.hidden = true
      if (!json.success) {
        list.replaceChildren()
        $('#summary').textContent = `The API said: ${json.error && json.error.message}. Change the filters and it will retry.`
        return
      }
      const arts = json.data.articles
      const total = json.pagination && json.pagination.total
      const warn = json.meta && json.meta.warnings ? ` Couldn't load: ${json.meta.warnings.map((w) => w.category).join(', ')}.` : ''
      $('#summary').textContent =
        (arts.length
          ? `${arts.length} ${arts.length === 1 ? 'story' : 'stories'}${total && json.meta.mode === 'window' ? ` of ${total} that match` : ''}.`
          : 'No stories match these filters. Try fewer keywords or a longer time window.') + warn
      list.replaceChildren(...arts.map(storyEl))
    } catch (e) {
      if (my !== seq) return
      $('#summary').textContent = `Couldn't reach the API (${e.message}). Check your connection, or open the URL directly.`
    } finally {
      if (my === seq) wrap.setAttribute('aria-busy', 'false')
    }
  }

  // ---------- recipes ----------
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const RECIPES = [
    ['Website', () => ({
      text: 'Drop this into any page. It shows the stories you picked, with links to the original publishers.',
      code: `<div id="news"></div>
<script type="module">
  const res = await fetch('${buildUrl({ format: '' })}')
  const { data } = await res.json()
  const box = document.getElementById('news')
  for (const a of data.articles) {
    const item = document.createElement('article')
    item.innerHTML = '<h3></h3><p></p><a target="_blank" rel="noopener"></a>'
    item.querySelector('h3').textContent = a.title
    item.querySelector('p').textContent = a.content
    Object.assign(item.querySelector('a'), { href: a.source.url, textContent: a.source.name })
    box.append(item)
  }
</script>`,
    })],
    ['Python', () => ({
      text: 'Works in scripts, notebooks, cron jobs and backends.',
      code: `import requests

r = requests.get("${buildUrl({ format: '' })}", timeout=20)
for a in r.json()["data"]["articles"]:
    print(a["publishedAt"], a["title"])
    print("  ", a["source"]["name"], a["source"]["url"])`,
    })],
    ['Google Sheets / Excel', () => ({
      text: 'Paste into cell A1 of a Google Sheet. It refreshes on its own about once an hour. In Excel, use Data › From Web with the same URL.',
      code: `=IMPORTDATA("${buildUrl({ format: 'csv' })}")`,
    })],
    ['RSS readers & WordPress', () => ({
      text: 'Add this feed to Feedly, Inoreader, Outlook, a WordPress RSS widget or any feed plugin. Every story comes with its photo.',
      code: buildUrl({ format: 'rss' }),
    })],
    ['n8n · Zapier · Make', () => ({
      text: 'Use an "RSS feed trigger" with the feed URL for new-story automations. Or use an "HTTP request" step with the JSON URL; add since=<last run time> to get only stories that are new since the last run.',
      code: `RSS trigger:   ${buildUrl({ format: 'rss' })}
HTTP request:  ${buildUrl({ format: '' })}&since={{lastRunISO}}`,
    })],
    ['Telegram / Discord bots', () => ({
      text: 'format=telegram returns ready-to-send messages: photo, formatted caption and buttons. For Discord, post the JSON stories to a channel webhook.',
      code: `// Telegram: send each message with your bot
const { data } = await (await fetch('${buildUrl({ format: 'telegram', limit: '3' })}')).json()
for (const m of data.messages) {
  await fetch(\`https://api.telegram.org/bot\${BOT_TOKEN}/sendPhoto\`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: '@yourchannel', photo: m.photo, caption: m.caption, parse_mode: 'HTML', reply_markup: m.reply_markup }),
  })
}

// Discord: one embed per story
const news = await (await fetch('${buildUrl({ format: '', limit: '3' })}')).json()
await fetch(DISCORD_WEBHOOK_URL, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ embeds: news.data.articles.map(a => ({ title: a.title, description: a.content, url: a.source.url, image: { url: a.imageUrl } })) }),
})`,
    })],
    ['curl', () => ({
      text: 'Handy for a quick look from a terminal.',
      code: `curl "${buildUrl()}"`,
    })],
  ]
  let tab = 0
  function renderRecipes() {
    const tabs = $('#tabs')
    tabs.replaceChildren(
      ...RECIPES.map(([name], i) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'tab'
        b.role = 'tab'
        b.id = `tab-${i}`
        b.setAttribute('aria-selected', String(i === tab))
        b.setAttribute('aria-controls', 'panel')
        b.tabIndex = i === tab ? 0 : -1
        b.textContent = name
        b.addEventListener('click', () => { tab = i; renderRecipes() })
        b.addEventListener('keydown', (e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            tab = (tab + (e.key === 'ArrowRight' ? 1 : RECIPES.length - 1)) % RECIPES.length
            renderRecipes()
            document.getElementById(`tab-${tab}`).focus()
          }
        })
        return b
      }),
    )
    const { text, code } = RECIPES[tab][1]()
    const panel = $('#panel')
    panel.setAttribute('aria-labelledby', `tab-${tab}`)
    panel.innerHTML = `<p>${esc(text)}</p><pre><button type="button" class="copy-code">Copy</button><code>${esc(code)}</code></pre>`
    panel.querySelector('.copy-code').addEventListener('click', (e) => copy(code, e.currentTarget))
  }

  // ---------- misc ----------
  async function copy(text, btn) {
    try {
      await navigator.clipboard.writeText(text)
      const old = btn.textContent
      btn.textContent = 'Copied'
      setTimeout(() => (btn.textContent = old), 1400)
    } catch {
      btn.textContent = 'Select and copy manually'
    }
  }

  async function status() {
    const el = $('#status')
    try {
      const r = await fetch(`${API}/health`)
      const j = await r.json()
      el.className = 'status ' + (j.status === 'ok' ? 'ok' : 'down')
      $('#status-text').textContent = j.status === 'ok' ? `Live · newest story ${ago(Date.parse(j.upstream.newest))}` : 'News source unreachable right now'
    } catch {
      el.className = 'status down'
      $('#status-text').textContent = 'API unreachable'
    }
  }

  let timer
  function update() {
    renderUrl()
    renderRecipes()
    clearTimeout(timer)
    timer = setTimeout(load, 350)
  }

  form.addEventListener('input', update)
  form.addEventListener('change', update)
  form.addEventListener('submit', (e) => e.preventDefault())
  $('#copy').addEventListener('click', (e) => copy(buildUrl(), e.currentTarget))
  $('#reset').addEventListener('click', () => {
    form.reset()
    Object.assign(state, { preset: '', categories: [], format: 'json' })
    renderChips()
    update()
  })
  document.querySelectorAll('.api-link').forEach((a) => {
    a.href = API + a.dataset.path
    a.target = '_blank'
    a.rel = 'noopener'
  })

  renderChips()
  update()
  status()
})()
