/**
 * Proxy till Claude. Nyckeln (ANTHROPIC_API_KEY) finns BARA här i Vercel –
 * aldrig i webbläsaren. Släpper bara igenom inloggade boulder.se-användare
 * och bara appens egna anrop (se _claude-core.js).
 */
import { guard } from './_auth.js'
import { ANTHROPIC_URL, anthropicHeaders, buildAnthropicRequest } from './_claude-core.js'

export default async function handler(req, res) {
  const user = await guard(req, res)
  if (!user) return

  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    console.error('[CLAUDE][ERROR] ANTHROPIC_API_KEY saknas i Vercel')
    return res.status(500).json({ error: 'Claude-nyckeln saknas på servern (ANTHROPIC_API_KEY i Vercel).' })
  }

  let request
  try {
    const body = typeof req.body === 'object' && req.body !== null ? req.body : JSON.parse(await readBody(req))
    request = buildAnthropicRequest(body)
  } catch (err) {
    return res.status(err.status ?? 400).json({ error: err.message || 'Ogiltig förfrågan.' })
  }

  const started = Date.now()
  try {
    const r = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: anthropicHeaders(apiKey),
      body: JSON.stringify(request),
    })
    const text = await r.text()
    // Loggar bara metadata – aldrig innehåll (CV, svar, feedback).
    console.log('[CLAUDE][INFO]', { status: r.status, ms: Date.now() - started, uid: user.uid })
    res.status(r.status).setHeader('Content-Type', 'application/json').send(text)
  } catch (err) {
    console.error('[CLAUDE][ERROR]', { message: err.message, ms: Date.now() - started })
    res.status(502).json({ error: 'Kunde inte nå Claude. Försök igen.' })
  }
}

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}
