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
}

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
  return {
    kind: 'memory',
    persistent: false,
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
  type Data = { posted: Record<string, number>; flags: string[] }
  let data: Data = { posted: {}, flags: [] }
  try {
    data = JSON.parse(await fs.readFile(path, 'utf8'))
  } catch {
    /* new file */
  }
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
  }
}

export function storeFromEnv(env: Record<string, string | undefined>, ns: string): Store | null {
  const url = env.UPSTASH_REDIS_REST_URL ?? env.KV_REST_API_URL
  const token = env.UPSTASH_REDIS_REST_TOKEN ?? env.KV_REST_API_TOKEN
  return url && token ? redisStore(url, token, ns) : null
}
