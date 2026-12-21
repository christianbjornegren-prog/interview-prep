/**
 * Appens serverfunktioner på Vercel (Claude, transkribering, röst).
 *
 * Inga nycklar finns i webbläsaren. Varje anrop bär i stället användarens
 * Firebase-inloggning, som proxyn kontrollerar (api/_auth.js).
 */
import { auth } from './firebase'

export const PROXY_BASE = 'https://interview-prep-liard-three.vercel.app'

/**
 * Lokal röstproxy för regressionstest (`npm run dev:rost`, scripts/dev-rost.mjs).
 * Gäller BARA i utvecklingsläge – i ett produktionsbygge är import.meta.env.DEV
 * false och adressen kan aldrig följa med ut.
 */
export function resolveTtsUrl(env) {
  const local = env?.DEV ? env.VITE_DEV_TTS_URL : ''
  return local || `${PROXY_BASE}/api/tts`
}

export const PROXY_URLS = {
  claude: `${PROXY_BASE}/api/claude`,
  whisper: `${PROXY_BASE}/api/whisper`,
  // Värdena läses ENSKILT (inte hela import.meta.env), så att Vite ersätter DEV
  // med false i produktionsbygget och den lokala grenen försvinner helt.
  tts: resolveTtsUrl({
    DEV: import.meta.env.DEV,
    VITE_DEV_TTS_URL: import.meta.env.DEV ? import.meta.env.VITE_DEV_TTS_URL : '',
  }),
}

/** Authorization-rubriken för inloggad användare. Kastar om ingen är inloggad. */
export async function authHeader() {
  const user = auth?.currentUser
  if (!user) throw new Error('Du är inte inloggad. Ladda om sidan och logga in igen.')
  return { Authorization: `Bearer ${await user.getIdToken()}` }
}
