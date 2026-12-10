/**
 * Standalone Telegram poster — no server needed.
 *   npm run telegram            -> posts new stories (state kept in .telegram-state.json)
 *   npm run telegram -- --dry   -> prints what would be posted
 * Configure via environment variables (see .env.example). Run it from cron, Task Scheduler,
 * a VPS, or GitHub Actions (with the state file cached).
 */
import { fileStore, memoryStore, storeFromEnv } from '../src/lib/store.js'
import { configFromEnv, runPoster } from '../src/lib/telegram.js'

const dryRun = process.argv.includes('--dry')
const cfg = configFromEnv(process.env)
const statePath = process.env.TELEGRAM_STATE_FILE || '.telegram-state.json'
const store =
  storeFromEnv(process.env, `inshorts:${cfg.chatId ?? 'none'}`) ?? (dryRun ? memoryStore() : await fileStore(statePath))

let report
try {
  report = await runPoster(cfg, store, { dryRun })
} catch (err) {
  console.error(`✘ ${(err as Error).message}`)
  process.exit(1)
}
if (report.sourceErrors?.length) console.warn('⚠', JSON.stringify(report.sourceErrors))
if (dryRun && report.preview) {
  for (const p of report.preview) console.log('\n' + '─'.repeat(60) + '\n' + (p.photo ? `[photo] ${p.photo}\n` : '') + p.caption)
}
console.log('\n' + JSON.stringify({ ...report, preview: undefined }, null, 2))
process.exit(report.failed.length && !report.posted.length ? 1 : 0)
