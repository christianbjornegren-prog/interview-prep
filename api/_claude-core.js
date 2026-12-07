/**
 * Det som avgör VAD som får skickas till Claude. Ligger på servern så att
 * ingen kan använda proxyn till annat än appens egna anrop:
 *  - modellen sätts här, aldrig av webbläsaren,
 *  - bara de fält appen använder släpps igenom,
 *  - svarslängden har ett tak.
 *
 * Används av api/claude.js och av end-to-end-testerna (som anropar Anthropic
 * direkt med en testnyckel men ska skicka exakt samma sak som proxyn).
 */

// claude-sonnet-4-5 stängdes av Anthropic 2026-11-30. Efterträdaren i samma
// klass är claude-sonnet-5-5. Nästa byte görs HÄR – webbläsaren väljer inte modell.
export const MODEL = 'claude-sonnet-5-5'
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01'
export const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages'
export const MAX_TOKENS_CAP = 16000
const EFFORTS = new Set(['low', 'medium', 'high'])

/**
 * Webbläsarens förfrågan → exakt det som skickas till Anthropic.
 * Kastar ett Error med status 400 om förfrågan inte går att använda.
 */
export function buildAnthropicRequest(body) {
  if (!body || typeof body !== 'object') throw badRequest('Tom förfrågan.')
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    throw badRequest('messages saknas.')
  }
  const maxTokens = Number(body.max_tokens)
  const request = {
    model: MODEL,
    // Avböjer modellen en förfrågan kör Anthropic om den på en reservmodell i
    // samma anrop. "default" låter dem välja – inget modellnamn att underhålla.
    fallbacks: 'default',
    max_tokens: Number.isFinite(maxTokens) && maxTokens > 0 ? Math.min(maxTokens, MAX_TOKENS_CAP) : 8000,
    messages: body.messages,
  }
  if (typeof body.system === 'string') request.system = body.system
  if (Array.isArray(body.tools)) request.tools = body.tools
  if (body.tool_choice?.type === 'auto') request.tool_choice = { type: 'auto' }
  const effort = body.output_config?.effort
  if (EFFORTS.has(effort)) request.output_config = { effort }
  return request
}

export function anthropicHeaders(apiKey) {
  return {
    'Content-Type': 'application/json',
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01',
    'anthropic-beta': FALLBACK_BETA,
  }
}

function badRequest(message) {
  const err = new Error(message)
  err.status = 400
  return err
}
