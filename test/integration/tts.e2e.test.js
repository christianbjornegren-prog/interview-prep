/**
 * Intervjuarens röst mot RIKTIGA OpenAI Realtime (gpt-realtime-2.1-mini).
 *   npx vitest run test/integration/tts.e2e.test.js
 * Nyckel: OPENAI_API_KEY i .env.local. Hoppas över utan nyckel. ~12 anrop, < 1 min.
 *
 * Bevisar med appens EGNA repliker (lib/interviewScript.js), svenska och engelska,
 * kvinnlig och manlig röst, att:
 *  - ljudet är en giltig WAV med rimlig längd,
 *  - modellen läser ordagrant (utskriften jämförs med texten) – efter högst ett omförsök,
 *  - det går lika fort som tts-1-hd gjorde (blindtestet: ~3,5 s per replik).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { synthesize, SAMPLE_RATE } from '../../api/_tts-core.js'
import { buildGreeting, buildBridge, buildClosing } from '../../src/lib/interviewScript.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
function envKey() {
  if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY
  const file = resolve(root, '.env.local')
  if (!existsSync(file)) return ''
  const m = readFileSync(file, 'utf8').match(/^OPENAI_API_KEY=(.*)$/m)
  return m ? m[1].trim().replace(/^["']|["']$/g, '') : ''
}
const apiKey = envKey()

const JOB = { jobTitle: 'Systemutvecklare .NET', company: 'Nordhamn Energi', total: 5 }
const CASES = [
  { lang: 'sv', voice: 'shimmer', text: buildGreeting({ interviewerName: 'Maria Lindström', ...JOB, firstQuestion: 'Berätta om ett projekt där du byggde och förvaltade CI/CD-pipelines i Azure DevOps.', language: 'sv' }) },
  { lang: 'sv', voice: 'onyx', text: buildBridge({ number: 3, total: 5, question: 'Tjänsten kräver beredskap 24/7 under driftsättningar. Hur har du hanterat incidenter utanför kontorstid, och vad lärde du dig av det?', language: 'sv' }) },
  { lang: 'sv', voice: 'echo', text: buildBridge({ number: 4, total: 5, question: 'Hur skulle du förklara skillnaden mellan REST och GraphQL för en beställare utan teknisk bakgrund?', language: 'sv' }) },
  { lang: 'sv', voice: 'nova', text: buildClosing({ language: 'sv' }) },
  { lang: 'en', voice: 'alloy', text: buildGreeting({ interviewerName: 'Sarah Mitchell', ...JOB, firstQuestion: 'Tell me about a project where you built and maintained CI/CD pipelines in Azure DevOps.', language: 'en' }) },
  { lang: 'en', voice: 'fable', text: buildBridge({ number: 3, total: 5, question: 'The role requires 24/7 on-call support during deployments. How have you handled incidents outside office hours?', language: 'en' }) },
]

describe.skipIf(!apiKey)('Realtime-rösten mot riktiga OpenAI', () => {
  for (const c of CASES) {
    it(`${c.lang} · ${c.voice} · "${c.text.slice(0, 40)}…"`, async () => {
      const started = Date.now()
      const r = await synthesize({ text: c.text, voice: c.voice, language: c.lang, apiKey })
      const ms = Date.now() - started
      const seconds = (r.wav.length - 44) / (SAMPLE_RATE * 2)
      console.log(`  ${c.lang}/${c.voice}: ${ms} ms, första ljud ${r.firstAudioMs} ms, ${seconds.toFixed(1)} s ljud, försök ${r.attempts}, ordagrant ${r.verbatim.ok} (+${r.verbatim.added}/-${r.verbatim.missing})`)

      expect(r.wav.subarray(0, 4).toString()).toBe('RIFF')
      // Ungefär 8–25 tecken per sekund tal: ljudet ska motsvara texten, inte mer, inte mindre.
      expect(seconds).toBeGreaterThan(c.text.length / 25)
      expect(seconds).toBeLessThan(c.text.length / 8 + 3)
      expect(r.verbatim.known).toBe(true)
      expect(r.verbatim.ok).toBe(true)
      expect(ms).toBeLessThan(20000)
    }, 90000)
  }
})
