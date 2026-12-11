import { hasContextLine } from './formats.js'
import type { Article } from './types.js'

/**
 * Optional one-line "why it matters" for stories that have no real 💡 context line from Inshorts.
 * Any OpenAI-compatible chat endpoint works; free, no-card options include Groq and Google AI Studio:
 *   TELEGRAM_AI_KEY=…   TELEGRAM_AI_URL=https://api.groq.com/openai/v1/chat/completions   TELEGRAM_AI_MODEL=llama-3.3-70b-versatile
 */
export interface AiConfig {
  url: string
  key: string
  /** Empty = pick automatically from the provider's /models list (survives model retirements). */
  model: string
  timeoutMs: number
}

export function aiFromEnv(env: Record<string, string | undefined>): AiConfig | undefined {
  const key = env.TELEGRAM_AI_KEY?.trim()
  if (!key) return undefined
  return {
    key,
    url: env.TELEGRAM_AI_URL?.trim() || 'https://api.groq.com/openai/v1/chat/completions',
    model: env.TELEGRAM_AI_MODEL?.trim() || '',
    timeoutMs: 8000,
  }
}

const PROMPT = `You write the one-line takeaway under a finance news post for Indian readers who want to build wealth.
Rules:
- One sentence, at most 22 words. Plain English. No emojis, hashtags, quotes or labels like "Takeaway:".
- Say why it matters for the reader's money, career or business (savings, loans, investing, taxes, startups).
- Use ONLY facts in the story. Do not add numbers, names or dates that are not in it.
- No advice to buy or sell anything. No hype.`

/** Numbers in a text, normalised ("6,929" → "6929", "79pc" → "79"). */
const numbers = (s: string) =>
  new Set((s.replace(/(\d),(\d)/g, '$1$2').match(/\d+(?:\.\d+)?/g) ?? []).map((n) => n.replace(/\.0+$/, '')))

/** Rejects lines that are empty, too long, or mention a number the story doesn't contain. */
export function cleanTakeaway(line: string, a: Pick<Article, 'title' | 'content'> & { subtitle?: string | null }): string | null {
  let s = line.replace(/\s+/g, ' ').trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').replace(/^(takeaway|why it matters)\s*:\s*/i, '').trim()
  if (!s || s.length > 200 || s.split(' ').length > 30) return null
  const known = numbers(`${a.title} ${a.content} ${a.subtitle ?? ''}`)
  for (const n of numbers(s)) if (!known.has(n)) return null
  if (!/[.!?]$/.test(s)) s += '.'
  return s
}

/** Preference order for automatic model choice: capable, cheap general chat models first. */
const PREFER = [/gpt-oss-120b/i, /llama-?4.*maverick/i, /llama.*70b/i, /qwen.*(32|30|27)b/i, /gpt-oss-20b/i, /llama-?4.*scout/i, /llama/i, /qwen/i, /gemini.*flash/i, /gpt/i]
const NOT_CHAT = /whisper|tts|guard|embed|vision|compound|playai|orpheus|distil|safeguard|prompt-guard|image|audio/i
let autoModel: { url: string; id: string } | null = null

/** Picks a current chat model from the provider's OpenAI-compatible /models list. */
export async function chooseModel(ai: AiConfig, fetchFn: typeof fetch = fetch): Promise<string | null> {
  if (autoModel?.url === ai.url) return autoModel.id
  const res = await fetchFn(ai.url.replace(/\/chat\/completions\/?$/, '/models'), {
    headers: { Authorization: `Bearer ${ai.key}` },
    signal: AbortSignal.timeout(ai.timeoutMs),
  })
  if (!res.ok) return null
  const ids = (((await res.json()) as { data?: { id: string; active?: boolean }[] }).data ?? [])
    .filter((m) => m.active !== false && !NOT_CHAT.test(m.id))
    .map((m) => m.id)
  for (const re of PREFER) {
    const hit = ids.find((id) => re.test(id))
    if (hit) return (autoModel = { url: ai.url, id: hit }).id
  }
  return ids[0] ? (autoModel = { url: ai.url, id: ids[0] }).id : null
}

/** The story with a 💡 line filled in when it lacks a real one; unchanged if AI is off or fails. */
export async function withTakeaway(
  a: Article,
  ai: AiConfig | undefined,
  fetchFn: typeof fetch = fetch,
  onIssue?: (msg: string) => void,
): Promise<Article> {
  if (!ai || hasContextLine(a)) return a
  try {
    const call = async (model: string) =>
      fetchFn(ai.url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ai.key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          max_tokens: 400, // room for reasoning models; the answer itself is one short line
          reasoning_effort: /gpt-oss/i.test(model) ? 'low' : undefined,
          messages: [
            { role: 'system', content: PROMPT },
            { role: 'user', content: `Headline: ${a.title}\nStory: ${a.content}` },
          ],
        }),
        signal: AbortSignal.timeout(ai.timeoutMs),
      })
    let model = ai.model || (await chooseModel(ai, fetchFn))
    if (!model) {
      onIssue?.('AI: could not list models')
      return a
    }
    let res = await call(model)
    // Model retired or renamed: pick a current one and retry once.
    if (res.status === 404 || res.status === 400) {
      const body = await res.clone().text().catch(() => '')
      if (/model_not_found|decommissioned|does not exist/i.test(body)) {
        autoModel = null
        const next = await chooseModel({ ...ai, model: '' }, fetchFn)
        if (next && next !== model) res = await call((model = next))
      }
    }
    if (!res.ok) {
      const body = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200)
      onIssue?.(`AI HTTP ${res.status}: ${body}`)
      return a
    }
    const j = (await res.json()) as { choices?: { message?: { content?: string } }[] }
    const raw = j.choices?.[0]?.message?.content ?? ''
    const line = cleanTakeaway(raw, a)
    if (!line) onIssue?.(`AI line rejected: ${raw.slice(0, 120)}`)
    return line ? { ...a, subtitle: line } : a
  } catch (err) {
    onIssue?.(`AI error: ${(err as Error).message}`)
    return a
  }
}
