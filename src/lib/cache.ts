/**
 * Tiny in-memory TTL cache with in-flight request de-duplication.
 * On Fluid Compute / long-running Node, instances are reused across requests,
 * so this absorbs bursts and keeps us polite to the upstream.
 */
type Entry<T> = { value: T; expires: number }

const store = new Map<string, Entry<unknown>>()
const inflight = new Map<string, Promise<unknown>>()
const MAX_ENTRIES = 500

export async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = store.get(key)
  if (hit && hit.expires > Date.now()) return hit.value as T

  const pending = inflight.get(key)
  if (pending) return pending as Promise<T>

  const p = fn()
    .then((value) => {
      if (store.size >= MAX_ENTRIES) {
        // drop the oldest insertion (Map preserves insertion order)
        const first = store.keys().next().value
        if (first !== undefined) store.delete(first)
      }
      store.set(key, { value, expires: Date.now() + ttlMs })
      return value
    })
    .finally(() => inflight.delete(key))

  inflight.set(key, p)
  return p
}

export function clearCache() {
  store.clear()
}
