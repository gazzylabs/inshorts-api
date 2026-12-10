// Plain Node.js server: `npm run dev` / `npm start` (also used on Render, Railway, Docker, a VPS…)
import { serve } from '@hono/node-server'
import app from './app.js'

const port = Number(process.env.PORT) || 3000
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Inshorts API listening on http://localhost:${info.port}  (docs: /docs)`)
})
