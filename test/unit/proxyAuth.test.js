/**
 * Skyddet runt proxyfunktionerna (2026-12-07): Claude-nyckeln låg i appens
 * JavaScript och användes av någon utomstående, och proxyn svarade vem som helst.
 *
 * Bevisar:
 *  - bara inloggade boulder.se-konton (eller admin-listan) släpps igenom,
 *  - falska, utgångna och fel-projekt-tokens nekas,
 *  - bara appens egna adresser får anropa från en webbläsare,
 *  - webbläsaren kan inte välja modell eller skicka med egna fält,
 *  - ingen Claude-nyckel och inget direktanrop till Anthropic finns kvar i appen.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SignJWT, generateKeyPair, exportJWK, createLocalJWKSet } from 'jose'
import {
  FIREBASE_PROJECT_ID,
  applyCors,
  bearerToken,
  guard,
  isAllowedEmail,
  isAllowedOrigin,
  verifyUser,
} from '../../api/_auth.js'
import { MAX_TOKENS_CAP, MODEL, buildAnthropicRequest } from '../../api/_claude-core.js'
import { describeClaudeHttpError } from '../../src/lib/claude.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

// ── Testnycklar i stället för Googles ─────────────────────────────────────
const { publicKey, privateKey } = await generateKeyPair('RS256')
const jwk = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'RS256' }
const keySet = createLocalJWKSet({ keys: [jwk] })
const { privateKey: otherKey } = await generateKeyPair('RS256')

async function token(claims = {}, { key = privateKey, project = FIREBASE_PROJECT_ID, exp = '1h' } = {}) {
  return new SignJWT({ email: 'anna.andersson@boulder.se', email_verified: true, ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'test' })
    .setIssuer(`https://securetoken.google.com/${project}`)
    .setAudience(project)
    .setSubject(claims.sub ?? 'uid-123')
    .setIssuedAt()
    .setExpirationTime(exp)
    .sign(key)
}

const req = (t, extra = {}) => ({
  method: 'POST',
  headers: { origin: 'https://intervjucoach.boulder.se', ...(t ? { authorization: `Bearer ${t}` } : {}) },
  ...extra,
})

function fakeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: undefined,
    ended: false,
    setHeader(k, v) { res.headers[k] = v; return res },
    status(code) { res.statusCode = code; return res },
    json(b) { res.body = b; res.ended = true; return res },
    end() { res.ended = true; return res },
  }
  return res
}

describe('isAllowedEmail – samma regel som inloggningen', () => {
  it('släpper igenom boulder.se och admin-listan', () => {
    expect(isAllowedEmail('anna@boulder.se')).toBe(true)
    expect(isAllowedEmail('Anna@Boulder.SE')).toBe(true)
    expect(isAllowedEmail('christian.bjornegren@gmail.com')).toBe(true)
  })
  it('nekar andra domäner och knep', () => {
    expect(isAllowedEmail('anna@gmail.com')).toBe(false)
    expect(isAllowedEmail('anna@boulder.se.evil.com')).toBe(false)
    expect(isAllowedEmail('anna@notboulder.se')).toBe(false)
    expect(isAllowedEmail('')).toBe(false)
    expect(isAllowedEmail(null)).toBe(false)
  })
})

describe('isAllowedOrigin – vilka sidor som får anropa', () => {
  it('appen och lokal utveckling', () => {
    expect(isAllowedOrigin('https://intervjucoach.boulder.se')).toBe(true)
    expect(isAllowedOrigin('http://localhost:5173')).toBe(true)
    expect(isAllowedOrigin('http://127.0.0.1:5175')).toBe(true)
  })
  it('inte andra sidor', () => {
    expect(isAllowedOrigin('https://evil.example')).toBe(false)
    expect(isAllowedOrigin('https://intervjucoach.boulder.se.evil.example')).toBe(false)
    expect(isAllowedOrigin('http://intervjucoach.boulder.se')).toBe(false)
    expect(isAllowedOrigin('https://christianbjornegren-prog.github.io')).toBe(false)
    expect(isAllowedOrigin(undefined)).toBe(false)
  })
  it('förhandskontroll från främmande sida nekas, från appen godkänns', () => {
    const bad = fakeRes()
    expect(applyCors({ method: 'OPTIONS', headers: { origin: 'https://evil.example' } }, bad)).toBe(true)
    expect(bad.statusCode).toBe(403)
    expect(bad.headers['Access-Control-Allow-Origin']).toBeUndefined()
    const good = fakeRes()
    applyCors({ method: 'OPTIONS', headers: { origin: 'https://intervjucoach.boulder.se' } }, good)
    expect(good.statusCode).toBe(204)
    expect(good.headers['Access-Control-Allow-Origin']).toBe('https://intervjucoach.boulder.se')
    expect(good.headers['Access-Control-Allow-Headers']).toMatch(/Authorization/)
  })
})

describe('bearerToken', () => {
  it('läser Bearer-rubriken', () => {
    expect(bearerToken({ headers: { authorization: 'Bearer abc.def' } })).toBe('abc.def')
    expect(bearerToken({ headers: {} })).toBe('')
    expect(bearerToken({ headers: { authorization: 'Basic abc' } })).toBe('')
  })
})

describe('verifyUser – Firebase-inloggningen', () => {
  it('godkänner ett giltigt boulder.se-konto', async () => {
    const user = await verifyUser(req(await token()), { keySet })
    expect(user).toEqual({ uid: 'uid-123', email: 'anna.andersson@boulder.se' })
  })
  it('nekar utan inloggning (401)', async () => {
    await expect(verifyUser(req(null), { keySet })).rejects.toMatchObject({ status: 401 })
  })
  it('nekar förfalskad token – signerad med annan nyckel (401)', async () => {
    await expect(verifyUser(req(await token({}, { key: otherKey })), { keySet })).rejects.toMatchObject({ status: 401 })
  })
  it('nekar token från ett annat Firebase-projekt (401)', async () => {
    await expect(verifyUser(req(await token({}, { project: 'annat-projekt' })), { keySet })).rejects.toMatchObject({ status: 401 })
  })
  it('nekar utgången token (401)', async () => {
    const expired = await token({}, { exp: Math.floor(Date.now() / 1000) - 60 })
    await expect(verifyUser(req(expired), { keySet })).rejects.toMatchObject({ status: 401 })
  })
  it('nekar skräp (401)', async () => {
    await expect(verifyUser(req('inte.en.token'), { keySet })).rejects.toMatchObject({ status: 401 })
  })
  it('nekar konto utanför boulder.se (403)', async () => {
    await expect(verifyUser(req(await token({ email: 'x@gmail.com' })), { keySet })).rejects.toMatchObject({ status: 403 })
  })
  it('nekar overifierad e-post (403)', async () => {
    await expect(verifyUser(req(await token({ email_verified: false })), { keySet })).rejects.toMatchObject({ status: 403 })
  })
})

describe('guard – hela grinden', () => {
  it('svarar 401 och returnerar null utan inloggning', async () => {
    const res = fakeRes()
    expect(await guard(req(null), res, { keySet })).toBeNull()
    expect(res.statusCode).toBe(401)
  })
  it('släpper igenom inloggad användare', async () => {
    const res = fakeRes()
    const user = await guard(req(await token()), res, { keySet })
    expect(user?.uid).toBe('uid-123')
    expect(res.ended).toBe(false)
  })
  it('nekar annat än POST', async () => {
    const res = fakeRes()
    expect(await guard(req(await token(), { method: 'GET' }), res, { keySet })).toBeNull()
    expect(res.statusCode).toBe(405)
  })
})

describe('buildAnthropicRequest – vad som får nå Claude', () => {
  const messages = [{ role: 'user', content: 'Hej' }]

  it('servern väljer modell – webbläsaren kan inte byta', () => {
    const r = buildAnthropicRequest({ model: 'claude-fable-5-2', messages, max_tokens: 1000 })
    expect(r.model).toBe(MODEL)
    expect(r.model).toBe('claude-sonnet-5-5')
    expect(r.fallbacks).toBe('default')
  })
  it('tak på svarslängden', () => {
    expect(buildAnthropicRequest({ messages, max_tokens: 999999 }).max_tokens).toBe(MAX_TOKENS_CAP)
    expect(buildAnthropicRequest({ messages, max_tokens: 'x' }).max_tokens).toBe(8000)
  })
  it('bara kända fält följer med', () => {
    const r = buildAnthropicRequest({
      messages,
      max_tokens: 8000,
      system: 'S',
      tools: [{ name: 't' }],
      tool_choice: { type: 'auto' },
      output_config: { effort: 'medium' },
      stream: true,
      metadata: { user_id: 'x' },
      thinking: { type: 'enabled' },
      container: 'c',
    })
    expect(Object.keys(r).sort()).toEqual(
      ['fallbacks', 'max_tokens', 'messages', 'model', 'output_config', 'system', 'tool_choice', 'tools'].sort()
    )
    expect(r.output_config).toEqual({ effort: 'medium' })
  })
  it('okänd ansträngning och tvingat verktyg släpps inte igenom', () => {
    const r = buildAnthropicRequest({ messages, output_config: { effort: 'max' }, tool_choice: { type: 'any' } })
    expect(r.output_config).toBeUndefined()
    expect(r.tool_choice).toBeUndefined()
  })
  it('förfrågan utan messages nekas (400)', () => {
    expect(() => buildAnthropicRequest({})).toThrow()
    try { buildAnthropicRequest({ messages: [] }) } catch (e) { expect(e.status).toBe(400) }
  })
})

describe('describeClaudeHttpError', () => {
  it('behåller statuskoden för Driftöversikten och förklarar vanliga fel', () => {
    expect(describeClaudeHttpError(401, '')).toMatch(/^Claude API-fel \(401\).*ladda om/)
    expect(describeClaudeHttpError(413, '')).toMatch(/för stor/)
    expect(describeClaudeHttpError(500, 'x'.repeat(2000)).length).toBeLessThan(600)
  })
})

describe('ingen nyckel i appen', () => {
  function filesUnder(dir) {
    return readdirSync(dir).flatMap((name) => {
      const p = join(dir, name)
      return statSync(p).isDirectory() ? filesUnder(p) : [p]
    })
  }
  const appFiles = filesUnder(resolve(root, 'src')).filter((f) => /\.(js|jsx)$/.test(f))

  it('ingen appfil läser en Claude-nyckel eller anropar Anthropic direkt', () => {
    for (const f of appFiles) {
      const text = readFileSync(f, 'utf8')
      expect(text, f).not.toMatch(/VITE_CLAUDE|VITE_ANTHROPIC|api\.anthropic\.com|x-api-key|anthropic-dangerous-direct-browser-access/)
    }
  })
  it('bygget får ingen Claude-nyckel från GitHub', () => {
    const workflow = readFileSync(resolve(root, '.github/workflows/deploy.yml'), 'utf8')
    expect(workflow).not.toMatch(/CLAUDE|ANTHROPIC/)
  })
})
