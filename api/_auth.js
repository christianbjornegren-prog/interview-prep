/**
 * Gemensamt skydd för alla proxyfunktioner (claude, whisper, tts).
 *
 * Bakgrund (2026-12-07): Claude-nyckeln låg inbyggd i appens JavaScript och
 * användes av någon utomstående. Proxyfunktionerna svarade dessutom vem som
 * helst. Nu gäller för varje anrop:
 *  1. Anropet måste bära en Firebase-inloggning (ID-token i Authorization).
 *     Tokenen kontrolleras mot Googles publika nycklar – ingen servernyckel
 *     till Firebase behövs.
 *  2. Kontot måste vara ett boulder.se-konto (eller på admin-listan), samma
 *     regel som inloggningen i appen (AuthGate.jsx).
 *  3. Webbläsare tillåts bara anropa från appens egna adresser (CORS).
 *
 * Filen börjar med understreck → Vercel gör den inte till en egen funktion.
 * Rena delar är enhetstestade (test/unit/proxyAuth.test.js).
 */
import { createRemoteJWKSet, jwtVerify } from 'jose'

export const FIREBASE_PROJECT_ID = 'interview-prep-81cb6'
export const ALLOWED_DOMAIN = 'boulder.se'
export const ADMIN_WHITELIST = ['christian.bjornegren@gmail.com']

const GOOGLE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'

let googleKeys = null
function defaultKeySet() {
  googleKeys ??= createRemoteJWKSet(new URL(GOOGLE_JWKS_URL))
  return googleKeys
}

/** Adresser som får anropa proxyn från en webbläsare. */
export function isAllowedOrigin(origin) {
  if (typeof origin !== 'string' || !origin) return false
  if (origin === 'https://intervjucoach.boulder.se') return true
  // Lokal utveckling (vite väljer port 5173 och uppåt).
  return /^http:\/\/(localhost|127\.0\.0\.1):\d{2,5}$/.test(origin)
}

/**
 * Sätter CORS-rubriker. Returnerar true om förfrågan var en förhandskontroll
 * (OPTIONS) som redan är besvarad.
 */
export function applyCors(req, res) {
  const origin = req.headers?.origin
  if (isAllowedOrigin(origin)) res.setHeader('Access-Control-Allow-Origin', origin)
  res.setHeader('Vary', 'Origin')
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  res.setHeader('Access-Control-Max-Age', '600')
  // Driftsignaler från röstproxyn (api/tts.js) som appen loggar – aldrig innehåll.
  res.setHeader('Access-Control-Expose-Headers', 'X-Tts-Engine, X-Tts-Attempts, X-Tts-Verbatim')
  if (req.method === 'OPTIONS') {
    res.status(isAllowedOrigin(origin) ? 204 : 403).end()
    return true
  }
  return false
}

/** Samma regel som AuthGate: boulder.se-konto eller admin-listan. */
export function isAllowedEmail(email) {
  const normalized = String(email ?? '').trim().toLowerCase()
  if (!normalized) return false
  if (ADMIN_WHITELIST.includes(normalized)) return true
  return normalized.endsWith(`@${ALLOWED_DOMAIN}`)
}

export function bearerToken(req) {
  const header = req.headers?.authorization ?? ''
  const match = /^Bearer\s+(.+)$/i.exec(header)
  return match ? match[1].trim() : ''
}

export class ProxyAuthError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/**
 * Kontrollerar inloggningen. Returnerar { uid, email } eller kastar
 * ProxyAuthError (401 = inte inloggad/ogiltig, 403 = fel konto).
 *
 * @param {object} req
 * @param {{ keySet?: Function }} [opts] – keySet injiceras i test
 */
export async function verifyUser(req, { keySet = defaultKeySet() } = {}) {
  const token = bearerToken(req)
  if (!token) throw new ProxyAuthError(401, 'Inloggning saknas.')
  let payload
  try {
    ;({ payload } = await jwtVerify(token, keySet, {
      issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
      audience: FIREBASE_PROJECT_ID,
    }))
  } catch {
    throw new ProxyAuthError(401, 'Inloggningen är ogiltig eller har gått ut. Ladda om sidan.')
  }
  if (!payload.sub) throw new ProxyAuthError(401, 'Inloggningen är ogiltig.')
  if (payload.email_verified !== true || !isAllowedEmail(payload.email)) {
    throw new ProxyAuthError(403, 'Kontot har inte behörighet.')
  }
  return { uid: payload.sub, email: payload.email }
}

/**
 * CORS + inloggning i ett steg. Returnerar användaren, eller null om svaret
 * redan är skickat (förhandskontroll eller nekad).
 */
export async function guard(req, res, opts) {
  if (applyCors(req, res)) return null
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Endast POST.' })
    return null
  }
  try {
    return await verifyUser(req, opts)
  } catch (err) {
    const status = err instanceof ProxyAuthError ? err.status : 401
    res.status(status).json({ error: err.message })
    return null
  }
}
