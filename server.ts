import 'dotenv/config'
import express from 'express'
import path from 'node:path'
import fs from 'node:fs'
import { parseMode, runNodeAI } from './backend/server/node-ai.ts'

const isProd = process.env.NODE_ENV === 'production'
const port = Number(process.env.PORT || 3000)
const host = process.env.HOST || '0.0.0.0'

async function createApp() {
  const app = express()
  app.set('trust proxy', 1)

  // Non-sensitive runtime capability probe
  app.get('/api/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.json({
      ok: true,
      ai: Boolean(process.env.GEMINI_API_KEY),
      cloud: true,
    })
  })

  // Legacy Supabase routes retired in favor of Firebase Auth & Cloud Firestore
  app.post('/api/auth', (_req, res) => {
    res.status(410).json({ ok: false, error: 'Use Google sign-in via Firebase Authentication.' })
  })
  app.all('/api/planner', (_req, res) => {
    res.status(410).json({ ok: false, error: 'Planner sync now runs via Cloud Firestore.' })
  })

  // Server-side Gemini AI router for NODE, Daily Brief studio, Triage, Capture, Scheduling, Budget & Coaching
  app.post('/api/node', express.json({ limit: '96kb' }), async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        ok: false,
        error: 'Live AI is unavailable because GEMINI_API_KEY is not configured in Settings > Secrets.',
      })
      return
    }
    const body = req.body as {
      mode?: unknown
      query?: unknown
      context?: unknown
      preferences?: unknown
    } | undefined
    const mode = parseMode(body?.mode)
    const query = typeof body?.query === 'string' ? body.query.trim().slice(0, 1600) : ''
    if ((mode === 'ask' || mode === 'quick_capture') && !query) {
      res.status(400).json({ ok: false, error: 'Please enter a question or command.' })
      return
    }
    const context = body?.context && typeof body.context === 'object' ? (body.context as Record<string, unknown>) : {}
    const preferences =
      body?.preferences && typeof body.preferences === 'object'
        ? (body.preferences as Record<string, unknown>)
        : undefined

    try {
      const payload = await runNodeAI({ mode, query, context, preferences })
      res.json(payload)
    } catch (err: unknown) {
      const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 502
      const safeStatus = status === 400 || status === 403 || status === 429 ? status : 502
      const msg =
        safeStatus === 429
          ? 'AI rate limit reached. Please wait a moment and try again.'
          : safeStatus === 403 || safeStatus === 400
            ? 'Please check the attached API key in Settings > Secrets.'
            : 'Unable to reach live AI right now. Your local planner commands remain available.'
      res.status(safeStatus).json({ ok: false, error: msg })
    }
  })

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite')
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    })
    app.use(vite.middlewares)
  } else {
    const distDir = path.resolve(import.meta.dirname, 'dist')
    app.use(express.static(distDir))
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ ok: false })
        return
      }
      const indexFile = path.join(distDir, 'index.html')
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile)
      } else {
        res.status(503).send('Build output not found.')
      }
    })
  }

  app.listen(port, host, () => {
    console.log(`NORTHSTAR 27 server listening on http://${host}:${port}`)
  })
}

createApp().catch((err) => {
  console.error('Failed to start server:', err)
  process.exit(1)
})
