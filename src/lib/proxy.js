/**
 * Appens serverfunktioner på Vercel (Claude, transkribering, röst).
 *
 * Inga nycklar finns i webbläsaren. Varje anrop bär i stället användarens
 * Firebase-inloggning, som proxyn kontrollerar (api/_auth.js).
 */
import { auth } from './firebase'

export const PROXY_BASE = 'https://interview-prep-liard-three.vercel.app'

export const PROXY_URLS = {
  claude: `${PROXY_BASE}/api/claude`,
  whisper: `${PROXY_BASE}/api/whisper`,
  tts: `${PROXY_BASE}/api/tts`,
}

/** Authorization-rubriken för inloggad användare. Kastar om ingen är inloggad. */
export async function authHeader() {
  const user = auth?.currentUser
  if (!user) throw new Error('Du är inte inloggad. Ladda om sidan och logga in igen.')
  return { Authorization: `Bearer ${await user.getIdToken()}` }
}
