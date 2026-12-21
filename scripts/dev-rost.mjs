#!/usr/bin/env node
/**
 * Lokalt regressionstest av intervjuarens röst: `npm run dev:rost`
 *
 * Startar
 *  1. api/tts.js lokalt på http://localhost:3939/api/tts (samma kod som Vercel kör,
 *     med OPENAI_API_KEY från .env.local), och
 *  2. appen (vite) som skickar RÖSTEN dit. Claude och transkribering går som vanligt
 *     till produktionsproxyn – bara rösten är ny.
 *
 * Inloggningsgrinden är densamma som i produktion: logga in i appen som vanligt.
 * Ctrl+C stoppar båda.
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = Number(process.env.ROST_PORT || 3939)

for (const line of fs.readFileSync(path.join(ROOT, '.env.local'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*(OPENAI_API_KEY)\s*=\s*(.*)\s*$/)
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '').trim()
}
if (!process.env.OPENAI_API_KEY) {
  console.error('OPENAI_API_KEY saknas i .env.local – rösten kan inte startas.')
  process.exit(1)
}

const { default: ttsHandler } = await import('../api/tts.js')

// Vercels svarshjälpare (res.status().json()/send()) ovanpå Nodes http.
function vercelResponse(res) {
  res.status = (code) => { res.statusCode = code; return res }
  res.json = (body) => {
    if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(body))
    return res
  }
  res.send = (body) => { res.end(body); return res }
  return res
}

http
  .createServer(async (req, res) => {
    vercelResponse(res)
    if (!req.url.startsWith('/api/tts')) return res.status(404).json({ error: 'Bara /api/tts körs lokalt.' })
    try {
      await ttsHandler(req, res)
    } catch (err) {
      console.error(err)
      if (!res.writableEnded) res.status(500).json({ error: err.message })
    }
  })
  .on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} används redan av ett annat program. Starta med en annan: ROST_PORT=4040 npm run dev:rost`)
      process.exit(1)
    }
    throw err
  })
  .listen(PORT, () => {
    console.log(`\n  Röstproxy (Realtime) lokalt: http://localhost:${PORT}/api/tts\n`)
    const vite = spawn('npx', ['vite'], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, VITE_DEV_TTS_URL: `http://localhost:${PORT}/api/tts` },
    })
    const stop = () => { vite.kill('SIGINT'); process.exit(0) }
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
    vite.on('exit', (code) => process.exit(code ?? 0))
  })
