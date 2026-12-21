/**
 * Intervjuarens röst efter bytet från tts-1-hd till OpenAI Realtime (2026-12).
 *
 * Bevisar:
 *  - appens sex röstnamn mappas till de röster ägaren valde (marin/cedar),
 *  - texten skickas som INSTRUKTION (inte som en fråga modellen kan besvara),
 *  - ljudet paketeras som en giltig WAV-fil,
 *  - ordagrannhetsvakten fångar en tillagd mening men tål små skillnader,
 *  - avvikande klipp görs om EN gång; bästa klippet används om båda avviker,
 *  - fel, tidsgräns och avbrott ger begripliga fel – aldrig en hängning,
 *  - proxyn kan bara pekas om till en lokal adress i utvecklingsläge.
 */
import { describe, it, expect } from 'vitest'
import {
  FEMALE_VOICE,
  MALE_VOICE,
  SAMPLE_RATE,
  TtsError,
  buildRealtimeMessages,
  checkVerbatim,
  mapVoice,
  normalizeTtsLanguage,
  pcm16ToWav,
  speakOnce,
  speechWords,
  synthesize,
} from '../../api/_tts-core.js'
import { resolveTtsUrl, PROXY_BASE } from '../../src/lib/proxy.js'

// ── Falsk Realtime-anslutning ─────────────────────────────────────────────
/**
 * Spelar upp ett manus av serverhändelser när klienten skickat sina meddelanden.
 * `script` är en lista av händelser, eller en funktion (försöksnummer → lista).
 */
function fakeRealtime(script) {
  const sockets = []
  const openSocket = (apiKey) => {
    const attempt = sockets.length + 1
    const ws = {
      apiKey,
      sent: [],
      closed: false,
      send(data) {
        this.sent.push(JSON.parse(data))
        if (this.sent.length === 2) {
          const events = typeof script === 'function' ? script(attempt) : script
          queueMicrotask(() => {
            for (const ev of events) {
              if (this.closed) return
              if (ev === 'CLOSE') return this.onclose?.({ code: 1006 })
              if (ev === 'HANG') return
              this.onmessage?.({ data: JSON.stringify(ev) })
            }
          })
        }
      },
      close() { this.closed = true },
    }
    sockets.push(ws)
    queueMicrotask(() => ws.onopen?.())
    return ws
  }
  return { openSocket, sockets }
}

const pcm = (bytes) => Buffer.alloc(bytes, 1).toString('base64')
const reply = (transcript, audioBytes = 4800) => [
  { type: 'response.output_audio.delta', delta: pcm(audioBytes / 2) },
  { type: 'response.output_audio_transcript.delta', delta: transcript.slice(0, 10) },
  { type: 'response.output_audio.delta', delta: pcm(audioBytes / 2) },
  { type: 'response.output_audio_transcript.delta', delta: transcript.slice(10) },
  { type: 'response.done', response: { status: 'completed' } },
]

const TEXT = 'Tack. Fråga 4 av 5: Hur skulle du förklara skillnaden mellan REST och GraphQL för en beställare utan teknisk bakgrund?'
const PREAMBLE = 'Här kommer frågan som du kan läsa upp rakt. ' + TEXT // verkligt fel från blindtestet

// ── Röster och språk ──────────────────────────────────────────────────────
describe('mapVoice', () => {
  it('mappar appens kvinnliga röster till marin och manliga till cedar', () => {
    for (const v of ['shimmer', 'nova', 'alloy']) expect(mapVoice(v)).toBe(FEMALE_VOICE)
    for (const v of ['onyx', 'echo', 'fable']) expect(mapVoice(v)).toBe(MALE_VOICE)
    expect(FEMALE_VOICE).toBe('marin')
    expect(MALE_VOICE).toBe('cedar')
  })
  it('tål versaler och mellanslag, okänt/saknat → kvinnlig röst', () => {
    expect(mapVoice(' ONYX ')).toBe(MALE_VOICE)
    expect(mapVoice('verse')).toBe(FEMALE_VOICE)
    expect(mapVoice(undefined)).toBe(FEMALE_VOICE)
    expect(mapVoice(null)).toBe(FEMALE_VOICE)
  })
})

describe('normalizeTtsLanguage', () => {
  it('bara en → engelska, allt annat → svenska', () => {
    expect(normalizeTtsLanguage('en')).toBe('en')
    for (const l of ['sv', undefined, null, 'EN-us', 'de', 42]) expect(normalizeTtsLanguage(l)).toBe('sv')
  })
})

// ── Meddelandena till modellen ────────────────────────────────────────────
describe('buildRealtimeMessages', () => {
  const [session, response] = buildRealtimeMessages({ text: TEXT, voice: 'onyx', language: 'sv' })

  it('ber om enbart ljud, PCM 24 kHz och rätt röst', () => {
    expect(session.type).toBe('session.update')
    expect(session.session.output_modalities).toEqual(['audio'])
    expect(session.session.audio.output.voice).toBe('cedar')
    expect(session.session.audio.output.format).toEqual({ type: 'audio/pcm', rate: SAMPLE_RATE })
  })
  it('lägger texten i svarets instruktion – inte som ett användarmeddelande', () => {
    expect(response.type).toBe('response.create')
    expect(response.response.instructions).toContain(TEXT)
    expect(response.response.instructions).toMatch(/EXAKT/)
    expect(JSON.stringify([session, response])).not.toContain('conversation.item.create')
  })
  it('instruerar på intervjuspråket', () => {
    const [s] = buildRealtimeMessages({ text: 'Hello', voice: 'nova', language: 'en' })
    expect(s.session.instructions).toMatch(/EXACTLY as written/)
    expect(s.session.instructions).toMatch(/in English/)
    expect(session.session.instructions).toMatch(/på svenska/)
  })
})

// ── WAV ───────────────────────────────────────────────────────────────────
describe('pcm16ToWav', () => {
  it('skriver ett korrekt 44-bytes WAV-huvud för PCM16 mono 24 kHz', () => {
    const data = Buffer.alloc(4800)
    const wav = pcm16ToWav(data)
    expect(wav.length).toBe(44 + 4800)
    expect(wav.subarray(0, 4).toString()).toBe('RIFF')
    expect(wav.readUInt32LE(4)).toBe(36 + 4800)
    expect(wav.subarray(8, 16).toString()).toBe('WAVEfmt ')
    expect(wav.readUInt16LE(20)).toBe(1) // PCM
    expect(wav.readUInt16LE(22)).toBe(1) // mono
    expect(wav.readUInt32LE(24)).toBe(24000)
    expect(wav.readUInt32LE(28)).toBe(48000)
    expect(wav.readUInt16LE(34)).toBe(16)
    expect(wav.subarray(36, 40).toString()).toBe('data')
    expect(wav.readUInt32LE(40)).toBe(4800)
  })
})

// ── Ordagrannhet ──────────────────────────────────────────────────────────
describe('checkVerbatim', () => {
  it('exakt samma text är ordagrann', () => {
    expect(checkVerbatim(TEXT, TEXT)).toEqual({ ok: true, known: true, added: 0, missing: 0 })
  })
  it('skiljetecken och versaler spelar ingen roll', () => {
    expect(checkVerbatim(TEXT, TEXT.toLowerCase().replace(/[.,:?]/g, '')).ok).toBe(true)
    expect(speechWords('24/7, CI/CD!')).toEqual(['24', '7', 'ci', 'cd'])
  })
  it('FÅNGAR den inledande kommentaren från blindtestet', () => {
    const r = checkVerbatim(TEXT, PREAMBLE)
    expect(r.ok).toBe(false)
    expect(r.added).toBe(9)
  })
  it('fångar en tappad halva av frågan', () => {
    expect(checkVerbatim(TEXT, 'Tack. Fråga 4 av 5: Hur skulle du förklara').ok).toBe(false)
  })
  it('tål att "24/7" skrivs ut som ord och ett felstavat fackord', () => {
    const text = 'Tjänsten kräver beredskap 24/7 under driftsättningar i Azure DevOps. Hur har du hanterat incidenter utanför kontorstid?'
    const spoken = 'Tjänsten kräver beredskap tjugofyra sju under driftsättningar i Azure Devops. Hur har du hanterat incidenter utanför kontorstid?'
    expect(checkVerbatim(text, spoken).ok).toBe(true)
  })
  it('saknad utskrift kan inte bedömas och stoppar inte uppläsningen', () => {
    expect(checkVerbatim(TEXT, '')).toEqual({ ok: true, known: false, added: 0, missing: 0 })
  })
})

// ── Ett försök ────────────────────────────────────────────────────────────
describe('speakOnce', () => {
  it('skickar nyckeln, samlar ljud och utskrift', async () => {
    const { openSocket, sockets } = fakeRealtime(reply(TEXT, 4800))
    const r = await speakOnce({ text: TEXT, voice: 'nova', language: 'sv', apiKey: 'k', openSocket })
    expect(sockets[0].apiKey).toBe('k')
    expect(sockets[0].sent.map((m) => m.type)).toEqual(['session.update', 'response.create'])
    expect(r.pcm.length).toBe(4800)
    expect(r.transcript).toBe(TEXT)
    expect(sockets[0].closed).toBe(true)
  })
  it('tål händelsenamnen från beta-versionen', async () => {
    const { openSocket } = fakeRealtime([
      { type: 'response.audio.delta', delta: pcm(100) },
      { type: 'response.audio_transcript.delta', delta: 'Hej' },
      { type: 'response.done', response: { status: 'completed' } },
    ])
    const r = await speakOnce({ text: 'Hej', voice: 'nova', language: 'sv', apiKey: 'k', openSocket })
    expect(r.pcm.length).toBe(100)
    expect(r.transcript).toBe('Hej')
  })
  it('felhändelse från tjänsten → TtsError', async () => {
    const { openSocket } = fakeRealtime([{ type: 'error', error: { message: 'Model overloaded' } }])
    await expect(speakOnce({ text: 'x', apiKey: 'k', openSocket })).rejects.toThrow(/Model overloaded/)
  })
  it('ogiltig nyckel → status 500 (vårt konfigurationsfel, inte användarens)', async () => {
    const { openSocket } = fakeRealtime([{ type: 'error', error: { message: 'Incorrect API key provided' } }])
    await expect(speakOnce({ text: 'x', apiKey: 'k', openSocket })).rejects.toMatchObject({ status: 500 })
  })
  it('avbrutet svar (t.ex. innehållsfilter) → TtsError med orsak', async () => {
    const { openSocket } = fakeRealtime([{ type: 'response.done', response: { status: 'incomplete', status_details: { reason: 'content_filter' } } }])
    await expect(speakOnce({ text: 'x', apiKey: 'k', openSocket })).rejects.toThrow(/content_filter/)
  })
  it('svar utan ljud → TtsError', async () => {
    const { openSocket } = fakeRealtime([{ type: 'response.done', response: { status: 'completed' } }])
    await expect(speakOnce({ text: 'x', apiKey: 'k', openSocket })).rejects.toThrow(/inget ljud/)
  })
  it('stängd anslutning mitt i svaret → TtsError', async () => {
    const { openSocket } = fakeRealtime([{ type: 'response.output_audio.delta', delta: pcm(10) }, 'CLOSE'])
    await expect(speakOnce({ text: 'x', apiKey: 'k', openSocket })).rejects.toThrow(/stängde anslutningen \(1006/)
  })
  it('tjänst som aldrig svarar → tidsgräns 504, ingen hängning', async () => {
    const { openSocket, sockets } = fakeRealtime(['HANG'])
    await expect(speakOnce({ text: 'x', apiKey: 'k', openSocket, timeoutMs: 30 })).rejects.toMatchObject({ status: 504 })
    expect(sockets[0].closed).toBe(true)
  })
  it('klienten avbryter → anslutningen stängs, status 499', async () => {
    const { openSocket, sockets } = fakeRealtime(['HANG'])
    const controller = new AbortController()
    const p = speakOnce({ text: 'x', apiKey: 'k', openSocket, signal: controller.signal })
    setTimeout(() => controller.abort(), 5)
    await expect(p).rejects.toMatchObject({ status: 499 })
    expect(sockets[0].closed).toBe(true)
  })
  it('anslutning som inte går att öppna → TtsError', async () => {
    const openSocket = () => { throw new Error('ECONNREFUSED') }
    await expect(speakOnce({ text: 'x', apiKey: 'k', openSocket })).rejects.toBeInstanceOf(TtsError)
  })
})

// ── Hela uppläsningen ─────────────────────────────────────────────────────
describe('synthesize', () => {
  it('ordagrant på första försöket → ett anrop, WAV tillbaka', async () => {
    const { openSocket, sockets } = fakeRealtime(reply(TEXT))
    const r = await synthesize({ text: TEXT, voice: 'nova', language: 'sv', apiKey: 'k', openSocket })
    expect(sockets).toHaveLength(1)
    expect(r.attempts).toBe(1)
    expect(r.verbatim.ok).toBe(true)
    expect(r.wav.subarray(0, 4).toString()).toBe('RIFF')
  })
  it('tillagd mening → görs om, och det ordagranna klippet används', async () => {
    const { openSocket, sockets } = fakeRealtime((n) => (n === 1 ? reply(PREAMBLE, 9600) : reply(TEXT, 4800)))
    const r = await synthesize({ text: TEXT, voice: 'nova', language: 'sv', apiKey: 'k', openSocket })
    expect(sockets).toHaveLength(2)
    expect(r.attempts).toBe(2)
    expect(r.verbatim.ok).toBe(true)
    expect(r.wav.length).toBe(44 + 4800)
  })
  it('avviker båda gångerna → det klipp som avvek MINST spelas, inget fel', async () => {
    const worse = 'Okej, jag läser nu upp frågan åt dig direkt här. ' + PREAMBLE
    const { openSocket, sockets } = fakeRealtime((n) => (n === 1 ? reply(worse, 9600) : reply(PREAMBLE, 7200)))
    const r = await synthesize({ text: TEXT, voice: 'nova', language: 'sv', apiKey: 'k', openSocket })
    expect(sockets).toHaveLength(2)
    expect(r.attempts).toBe(2)
    expect(r.verbatim.ok).toBe(false)
    expect(r.wav.length).toBe(44 + 7200)
  })
  it('fel i ett försök gör inte om – felet går vidare till klienten', async () => {
    const { openSocket, sockets } = fakeRealtime([{ type: 'error', error: { message: 'boom' } }])
    await expect(synthesize({ text: TEXT, apiKey: 'k', openSocket })).rejects.toThrow(/boom/)
    expect(sockets).toHaveLength(1)
  })
})

// ── Lokal röstproxy bara i utvecklingsläge ────────────────────────────────
describe('resolveTtsUrl', () => {
  it('produktion: alltid produktionsproxyn, även om variabeln råkar finnas', () => {
    expect(resolveTtsUrl({ DEV: false, VITE_DEV_TTS_URL: 'http://localhost:3939/api/tts' })).toBe(`${PROXY_BASE}/api/tts`)
  })
  it('utveckling utan variabel: produktionsproxyn (som förut)', () => {
    expect(resolveTtsUrl({ DEV: true })).toBe(`${PROXY_BASE}/api/tts`)
  })
  it('utveckling med variabel: den lokala proxyn', () => {
    expect(resolveTtsUrl({ DEV: true, VITE_DEV_TTS_URL: 'http://localhost:3939/api/tts' })).toBe('http://localhost:3939/api/tts')
  })
})

describe('driftsignaler från proxyn', () => {
  it('verbatimLabel: ok / avvek / okand', async () => {
    const { verbatimLabel } = await import('../../api/_tts-core.js')
    expect(verbatimLabel({ known: true, ok: true })).toBe('ok')
    expect(verbatimLabel({ known: true, ok: false })).toBe('avvek')
    expect(verbatimLabel({ known: false, ok: true })).toBe('okand')
    expect(verbatimLabel(undefined)).toBe('okand')
  })
  it('webbläsaren får läsa röstrubrikerna (CORS) – annars når de aldrig driften', async () => {
    const { applyCors } = await import('../../api/_auth.js')
    const headers = {}
    applyCors({ method: 'POST', headers: { origin: 'https://intervjucoach.boulder.se' } }, { setHeader: (k, v) => { headers[k] = v } })
    expect(headers['Access-Control-Expose-Headers']).toBe('X-Tts-Engine, X-Tts-Attempts, X-Tts-Verbatim')
  })
})

describe('tak mot missbruk och för stora svar', () => {
  it('taket för text är detsamma som appens (capForSpeech) och tts-1-hd:s', async () => {
    const { MAX_TEXT_CHARS, MAX_PCM_BYTES } = await import('../../api/_tts-core.js')
    const { TTS_MAX_INPUT } = await import('../../src/lib/interviewScript.js')
    expect(MAX_TEXT_CHARS).toBe(TTS_MAX_INPUT)
    expect(MAX_PCM_BYTES + 44).toBeLessThan(4.5 * 1024 * 1024) // Vercels svarsgräns
  })
  it('för mycket ljud → avbryts med fel i stället för ett svar Vercel inte kan skicka', async () => {
    const { MAX_PCM_BYTES } = await import('../../api/_tts-core.js')
    const big = Buffer.alloc(1024 * 1024).toString('base64')
    const events = Array.from({ length: Math.ceil(MAX_PCM_BYTES / (1024 * 1024)) + 1 }, () => ({ type: 'response.output_audio.delta', delta: big }))
    const { openSocket, sockets } = fakeRealtime([...events, { type: 'response.done', response: { status: 'completed' } }])
    await expect(speakOnce({ text: 'x', apiKey: 'k', openSocket })).rejects.toThrow(/för mycket ljud/)
    expect(sockets[0].closed).toBe(true)
  })
})
