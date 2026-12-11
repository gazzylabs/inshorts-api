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
  model: string
  timeoutMs: number
}

export function aiFromEnv(env: Record<string, string | undefined>): AiConfig | undefined {
  const key = env.TELEGRAM_AI_KEY?.trim()
  if (!key) return undefined
  return {
    key,
    url: env.TELEGRAM_AI_URL?.trim() || 'https://api.groq.com/openai/v1/chat/completions',
    model: env.TELEGRAM_AI_MODEL?.trim() || 'llama-3.3-70b-versatile',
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

/** The story with a 💡 line filled in when it lacks a real one; unchanged if AI is off or fails. */
export async function withTakeaway(a: Article, ai: AiConfig | undefined, fetchFn: typeof fetch = fetch): Promise<Article> {
  if (!ai || hasContextLine(a)) return a
  try {
    const res = await fetchFn(ai.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ai.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: ai.model,
        temperature: 0.2,
        max_tokens: 80,
        messages: [
          { role: 'system', content: PROMPT },
          { role: 'user', content: `Headline: ${a.title}\nStory: ${a.content}` },
        ],
      }),
      signal: AbortSignal.timeout(ai.timeoutMs),
    })
    if (!res.ok) return a
    const j = (await res.json()) as { choices?: { message?: { content?: string } }[] }
    const line = cleanTakeaway(j.choices?.[0]?.message?.content ?? '', a)
    return line ? { ...a, subtitle: line } : a
  } catch {
    return a
  }
}
