/**
 * Persistent "already posted" store for the Telegram poster.
 *  - Upstash Redis (REST) when UPSTASH_REDIS_REST_URL/TOKEN or KV_REST_API_URL/TOKEN are set (serverless).
 *  - JSON file (CLI / VPS / GitHub Actions with cache) when a path is given.
 *  - Memory: only for dry runs and tests.
 */
export interface Store {
  kind: string
  persistent: boolean
  filterNew(ids: string[]): Promise<string[]>
  markPosted(ids: string[]): Promise<void>
  getFlag(key: string): Promise<boolean>
  setFlag(key: string): Promise<void>
  /** Short-lived mutual exclusion so overlapping scheduled runs can't double-post. Optional. */
  lock?(key: string, ttlSeconds: number): Promise<boolean>
  unlock?(key: string): Promise<void>
  /** Recently posted stories (title + summary), newest first, for same-news detection across runs. */
  recent(): Promise<RecentStory[]>
  remember(items: RecentStory[]): Promise<void>
  /** Per-day counters (e.g. posts today). */
  getCount(key: string): Promise<number>
  addCount(key: string, n: number): Promise<void>
}

export type RecentStory = { id: string; title: string; content: string }
const RECENT_MAX = 80
const COUNT_TTL = 3 * 24 * 3600

const TTL_SECONDS = 14 * 24 * 3600

export function redisStore(url: string, token: string, ns: string): Store {
  const call = async (cmds: (string | number)[][]) => {
    const res = await fetch(`${url.replace(/\/$/, '')}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(cmds),
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) throw new Error(`Redis HTTP ${res.status}`)
    const out = (await res.json()) as { result?: unknown; error?: string }[]
    const err = out.find((o) => o.error)
    if (err) throw new Error(`Redis: ${err.error}`)
    return out.map((o) => o.result)
  }
  const k = (id: string) => `${ns}:posted:${id}`
  return {
    kind: 'redis',
    persistent: true,
    async filterNew(ids) {
      if (!ids.length) return []
      const res = await call(ids.map((id) => ['EXISTS', k(id)]))
      return ids.filter((_, i) => Number(res[i]) === 0)
    },
    async markPosted(ids) {
      if (ids.length) await call(ids.map((id) => ['SET', k(id), '1', 'EX', TTL_SECONDS]))
    },
    async getFlag(key) {
      const [v] = await call([['GET', `${ns}:flag:${key}`]])
      return v != null
    },
    async setFlag(key) {
      await call([['SET', `${ns}:flag:${key}`, '1']])
    },
    async recent() {
      const [v] = await call([['LRANGE', `${ns}:recent`, 0, RECENT_MAX - 1]])
      return ((v as string[] | null) ?? []).flatMap((s) => {
        try {
          return [JSON.parse(s) as RecentStory]
        } catch {
          return []
        }
      })
    },
    async remember(items) {
      if (!items.length) return
      await call([
        ['LPUSH', `${ns}:recent`, ...items.map((x) => JSON.stringify(x))],
        ['LTRIM', `${ns}:recent`, 0, RECENT_MAX - 1],
        ['EXPIRE', `${ns}:recent`, COUNT_TTL],
      ])
    },
    async getCount(key) {
      const [v] = await call([['GET', `${ns}:count:${key}`]])
      return Number(v ?? 0) || 0
    },
    async addCount(key, n) {
      if (n > 0) await call([['INCRBY', `${ns}:count:${key}`, n], ['EXPIRE', `${ns}:count:${key}`, COUNT_TTL]])
    },
    async lock(key, ttlSeconds) {
      const [v] = await call([['SET', `${ns}:lock:${key}`, '1', 'NX', 'EX', ttlSeconds]])
      return v === 'OK'
    },
    async unlock(key) {
      await call([['DEL', `${ns}:lock:${key}`]])
    },
  }
}

export function memoryStore(): Store {
  const posted = new Set<string>()
  const flags = new Set<string>()
  let recent: RecentStory[] = []
  const counts = new Map<string, number>()
  return {
    kind: 'memory',
    persistent: false,
    async recent() {
      return recent
    },
    async remember(items) {
      recent = [...items, ...recent].slice(0, RECENT_MAX)
    },
    async getCount(key) {
      return counts.get(key) ?? 0
    },
    async addCount(key, n) {
      counts.set(key, (counts.get(key) ?? 0) + n)
    },
    async filterNew(ids) {
      return ids.filter((id) => !posted.has(id))
    },
    async markPosted(ids) {
      ids.forEach((id) => posted.add(id))
    },
    async getFlag(key) {
      return flags.has(key)
    },
    async setFlag(key) {
      flags.add(key)
    },
  }
}

/** Node-only file store, loaded lazily so the edge/serverless bundle stays clean. */
export async function fileStore(path: string): Promise<Store> {
  const fs = await import('node:fs/promises')
  type Data = { posted: Record<string, number>; flags: string[]; recent?: RecentStory[]; counts?: Record<string, number> }
  let data: Data = { posted: {}, flags: [] }
  try {
    data = JSON.parse(await fs.readFile(path, 'utf8'))
  } catch {
    /* new file */
  }
  data.recent ??= []
  data.counts ??= {}
  const save = async () => {
    const cutoff = Date.now() - TTL_SECONDS * 1000
    for (const [id, t] of Object.entries(data.posted)) if (t < cutoff) delete data.posted[id]
    await fs.writeFile(path, JSON.stringify(data))
  }
  return {
    kind: 'file',
    persistent: true,
    async filterNew(ids) {
      return ids.filter((id) => !data.posted[id])
    },
    async markPosted(ids) {
      const now = Date.now()
      ids.forEach((id) => (data.posted[id] = now))
      await save()
    },
    async getFlag(key) {
      return data.flags.includes(key)
    },
    async setFlag(key) {
      if (!data.flags.includes(key)) data.flags.push(key)
      await save()
    },
    async recent() {
      return data.recent!
    },
    async remember(items) {
      data.recent = [...items, ...data.recent!].slice(0, RECENT_MAX)
      await save()
    },
    async getCount(key) {
      return data.counts![key] ?? 0
    },
    async addCount(key, n) {
      // keep only the last few days of counters
      const keys = Object.keys(data.counts!).sort()
      for (const k of keys.slice(0, Math.max(0, keys.length - 3))) delete data.counts![k]
      data.counts![key] = (data.counts![key] ?? 0) + n
      await save()
    },
  }
}

export function storeFromEnv(env: Record<string, string | undefined>, ns: string): Store | null {
  const url = env.UPSTASH_REDIS_REST_URL ?? env.KV_REST_API_URL
  const token = env.UPSTASH_REDIS_REST_TOKEN ?? env.KV_REST_API_TOKEN
  return url && token ? redisStore(url, token, ns) : null
}
