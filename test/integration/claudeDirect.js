/**
 * End-to-end-testerna anropar Claude DIREKT med en testnyckel från .env.local
 * – men skickar exakt det som proxyn (api/claude.js) skulle skicka, via samma
 * buildAnthropicRequest(). Appens kod är oförändrad; bara transporten byts.
 *
 * Nyckeln heter ANTHROPIC_API_KEY i .env.local (utan VITE_-prefix, så den kan
 * aldrig byggas in i appen). Äldre VITE_CLAUDE_API_KEY läses som reserv.
 */
import { ANTHROPIC_URL, anthropicHeaders, buildAnthropicRequest } from '../../api/_claude-core.js'

export function readClaudeTestKey(env) {
  return env.ANTHROPIC_API_KEY || env.VITE_CLAUDE_API_KEY || ''
}

export function directTransport(apiKey) {
  return (payload) =>
    fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: anthropicHeaders(apiKey),
      body: JSON.stringify(buildAnthropicRequest(payload)),
    })
}
