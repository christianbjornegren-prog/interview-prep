/**
 * Röstkärnan för api/tts.js – OpenAI Realtime (gpt-realtime-2.1-mini).
 *
 * Bakgrund (2026-12-21): OpenAI stänger tts-1, tts-1-hd och gpt-4o-mini-tts
 * 2027-01-06. Den utpekade ersättaren är en SAMTALSMODELL över WebSocket, inte en
 * uppläsningstjänst. Ägaren valde den efter ett blindtest (båda nya motorerna
 * slog tts-1-hd; Realtime är lika snabb som i dag, samma leverantör och nyckel).
 *
 * Det som skiljer från en vanlig uppläsning – och som den här filen hanterar:
 *  - Modellen ombeds läsa ordagrant, men KAN lägga till egna ord (i testet 1 av
 *    12 klipp: "Här kommer frågan som du kan läsa upp rakt."). Modellen skickar
 *    med en utskrift av vad den sa; `checkVerbatim()` jämför den med texten och
 *    klippet görs om EN gång vid avvikelse. Avviker även omförsöket spelas det
 *    klipp upp som avvek minst – ett fel i intervjun vore sämre.
 *  - Ljudet kommer som rå PCM16 (24 kHz, mono) → `pcm16ToWav()` lägger på ett
 *    WAV-huvud. Klienten läser ljudtypen från svaret (Content-Type).
 *  - Appens röstnamn (shimmer, nova, onyx …) mappas till Realtime-röster.
 *
 * Filen börjar med understreck → Vercel gör den inte till en egen funktion.
 * Allt utom själva nätverksanslutningen är rent och enhetstestat
 * (test/unit/ttsCore.test.js); anslutningen injiceras.
 */

export const REALTIME_MODEL = 'gpt-realtime-2.1-mini'
export const REALTIME_URL = `wss://api.openai.com/v1/realtime?model=${REALTIME_MODEL}`
export const SAMPLE_RATE = 24000
/** Tidsgräns per försök. Ett klipp tar normalt 2–6 s att skapa. */
export const ATTEMPT_TIMEOUT_MS = 40000
/** Totalt antal försök när modellen inte läst ordagrant. */
export const MAX_ATTEMPTS = 2
/** Samma tak som tts-1-hd hade (och som appen redan kapar till: TTS_MAX_INPUT). */
export const MAX_TEXT_CHARS = 4096
/** Största förfrågan proxyn läser (JSON med text ≤ 4096 tecken ryms gott). */
export const MAX_BODY_BYTES = 64 * 1024
/** Tak för ljudet: under Vercels svarsgräns 4,5 MB (≈ 90 s tal). Längre = något är fel. */
export const MAX_PCM_BYTES = 4 * 1024 * 1024

// ── Röster ───────────────────────────────────────────────────────────────
// Appen väljer bland sex röstnamn (lib/interviewScript.js) och skickar namnet.
// marin och cedar är de röster ägaren lyssnade på och valde i blindtestet
// (scripts/rosttest). Alla kvinnliga namn → marin, alla manliga → cedar.
// Intervjuarens NAMN varierar fortfarande per session.
export const FEMALE_VOICE = 'marin'
export const MALE_VOICE = 'cedar'
const VOICE_MAP = {
  shimmer: FEMALE_VOICE,
  nova: FEMALE_VOICE,
  alloy: FEMALE_VOICE,
  onyx: MALE_VOICE,
  echo: MALE_VOICE,
  fable: MALE_VOICE,
}

/** Appens röstnamn → Realtime-röst. Okänt/saknat → kvinnlig röst (som förut: shimmer). */
export function mapVoice(voice) {
  return VOICE_MAP[String(voice ?? '').trim().toLowerCase()] ?? FEMALE_VOICE
}

/** Samma vitlista som transkriberingen. Allt annat → svenska. */
export function normalizeTtsLanguage(language) {
  return language === 'en' ? 'en' : 'sv'
}

// ── Instruktioner ────────────────────────────────────────────────────────
const READER_INSTRUCTIONS = {
  sv:
    'Du är en uppläsare för en anställningsintervju. Läs upp texten du får EXAKT som den står, ord för ord. ' +
    'Börja direkt med textens första ord och sluta efter dess sista. Säg ingenting före eller efter texten, ' +
    'svara inte på frågan, kommentera inte och formulera inte om något. ' +
    'Tala med lugn, professionell intervjuarton i naturligt tempo, på svenska.',
  en:
    'You are a text-to-speech reader for a job interview. Read the text you are given aloud EXACTLY as written, word for word. ' +
    'Start directly with the first word of the text and stop after its last word. Say nothing before or after the text, ' +
    'do not answer the question, do not comment and do not rephrase anything. ' +
    'Speak in a calm, professional interviewer tone at a natural pace, in English.',
}

/**
 * De två meddelanden som skickas när anslutningen öppnats.
 * Texten ligger i svarets instruktioner – inte som ett användarmeddelande, som
 * modellen skulle vara frestad att BESVARA.
 */
export function buildRealtimeMessages({ text, voice, language }) {
  const lang = normalizeTtsLanguage(language)
  const instructions = READER_INSTRUCTIONS[lang]
  const label = lang === 'en' ? 'Text to read aloud' : 'Text att läsa upp'
  return [
    {
      type: 'session.update',
      session: {
        type: 'realtime',
        output_modalities: ['audio'],
        instructions,
        audio: { output: { voice: mapVoice(voice), format: { type: 'audio/pcm', rate: SAMPLE_RATE } } },
      },
    },
    {
      type: 'response.create',
      response: { instructions: `${instructions}\n\n${label}:\n"""\n${text}\n"""` },
    },
  ]
}

// ── Ljud ─────────────────────────────────────────────────────────────────
/** Rå PCM16 mono → WAV-fil (44 byte huvud). */
export function pcm16ToWav(pcm, rate = SAMPLE_RATE) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

// ── Ordagrannhet ─────────────────────────────────────────────────────────
/** Ord för jämförelse: gemener, utan skiljetecken ("24/7" → "24", "7"). */
export function speechWords(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
}

function lcsLength(a, b) {
  let prev = new Array(b.length + 1).fill(0)
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1).fill(0)
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1])
    }
    prev = cur
  }
  return prev[b.length]
}

/**
 * Läste modellen texten? Jämför ord för ord (längsta gemensamma följd).
 * Lite tolerans krävs: modellens utskrift kan skriva "24/7" som ord, eller
 * stava ett fackord annorlunda. Det som ska fångas är TILLAGDA eller TAPPADE
 * meningar – t.ex. en inledande kommentar på 5–10 ord.
 *
 * @returns {{ ok: boolean, known: boolean, added: number, missing: number }}
 *   known=false när utskrift saknas (kan inte bedömas – räknas som ok).
 */
export function checkVerbatim(text, transcript) {
  const expected = speechWords(text)
  const spoken = speechWords(transcript)
  if (!spoken.length) return { ok: true, known: false, added: 0, missing: 0 }
  const common = lcsLength(expected, spoken)
  const added = spoken.length - common
  const missing = expected.length - common
  const tolerance = Math.max(2, Math.ceil(expected.length * 0.1))
  return { ok: added <= tolerance && missing <= tolerance, known: true, added, missing }
}

/** Kort etikett för drift och loggar: 'ok' | 'avvek' | 'okand' (ingen utskrift). */
export function verbatimLabel(verbatim) {
  if (!verbatim?.known) return 'okand'
  return verbatim.ok ? 'ok' : 'avvek'
}

// ── Ett försök över WebSocket ────────────────────────────────────────────
/** Standardanslutning (Node 22+ har WebSocket inbyggt; rubriker stöds av undici). */
export function defaultOpenSocket(apiKey) {
  return new WebSocket(REALTIME_URL, { headers: { Authorization: `Bearer ${apiKey}` } })
}

export class TtsError extends Error {
  constructor(message, status = 502) {
    super(message)
    this.status = status
  }
}

/**
 * Ett uppläsningsförsök. Resolvar { pcm, transcript, firstAudioMs }.
 * @param {{ text, voice, language, apiKey, openSocket?, timeoutMs?, signal? }} opts
 */
export function speakOnce({ text, voice, language, apiKey, openSocket = defaultOpenSocket, timeoutMs = ATTEMPT_TIMEOUT_MS, signal }) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const chunks = []
    let transcript = ''
    let firstAudioMs = null
    let pcmBytes = 0
    let settled = false
    let ws

    const finish = (err, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      try { ws?.close() } catch { /* redan stängd */ }
      err ? reject(err) : resolve(value)
    }
    const onAbort = () => finish(new TtsError('Avbruten av klienten.', 499))
    const timer = setTimeout(() => finish(new TtsError('Rösttjänsten svarade inte i tid.', 504)), timeoutMs)
    if (signal?.aborted) return onAbort()
    signal?.addEventListener?.('abort', onAbort)

    try {
      ws = openSocket(apiKey)
    } catch (err) {
      return finish(new TtsError('Kunde inte ansluta till rösttjänsten: ' + err.message))
    }

    ws.onopen = () => {
      for (const msg of buildRealtimeMessages({ text, voice, language })) ws.send(JSON.stringify(msg))
    }
    ws.onerror = (e) => finish(new TtsError('Anslutningen till rösttjänsten bröts: ' + (e?.message || e?.error?.message || 'okänt fel')))
    ws.onclose = (e) => finish(new TtsError(`Rösttjänsten stängde anslutningen (${e?.code ?? '?'}${e?.reason ? ': ' + e.reason : ''}).`))
    ws.onmessage = (msg) => {
      let ev
      try {
        ev = JSON.parse(typeof msg.data === 'string' ? msg.data : Buffer.from(msg.data).toString())
      } catch {
        return
      }
      switch (ev.type) {
        case 'response.output_audio.delta':
        case 'response.audio.delta':
          if (firstAudioMs == null) firstAudioMs = Date.now() - started
          chunks.push(Buffer.from(ev.delta, 'base64'))
          pcmBytes += chunks[chunks.length - 1].length
          if (pcmBytes > MAX_PCM_BYTES) return finish(new TtsError('Rösttjänsten skickade för mycket ljud.'))
          break
        case 'response.output_audio_transcript.delta':
        case 'response.audio_transcript.delta':
          transcript += ev.delta
          break
        case 'response.done': {
          const status = ev.response?.status
          if (status && status !== 'completed') {
            const reason = ev.response?.status_details?.reason || ev.response?.status_details?.type || status
            return finish(new TtsError(`Rösttjänsten avbröt svaret (${reason}).`))
          }
          const pcm = Buffer.concat(chunks)
          if (!pcm.length) return finish(new TtsError('Rösttjänsten skickade inget ljud.'))
          return finish(null, { pcm, transcript: transcript.trim(), firstAudioMs })
        }
        case 'error': {
          const message = ev.error?.message || 'okänt fel'
          const status = /api key|auth/i.test(message) ? 500 : 502
          return finish(new TtsError('Rösttjänsten svarade med fel: ' + message, status))
        }
      }
    }
  })
}

/**
 * Hela uppläsningen: försök, kontrollera ordagrannhet, gör om vid avvikelse.
 * Resolvar { wav, attempts, verbatim, firstAudioMs }.
 */
export async function synthesize({ text, voice, language, apiKey, openSocket, timeoutMs, signal, maxAttempts = MAX_ATTEMPTS }) {
  let best = null
  let attempts = 0
  const score = (v) => v.added + v.missing
  while (attempts < maxAttempts) {
    attempts++
    const result = await speakOnce({ text, voice, language, apiKey, openSocket, timeoutMs, signal })
    const candidate = { ...result, verbatim: checkVerbatim(text, result.transcript) }
    if (candidate.verbatim.ok) { best = candidate; break }
    if (!best || score(candidate.verbatim) < score(best.verbatim)) best = candidate
  }
  return {
    wav: pcm16ToWav(best.pcm),
    attempts,
    verbatim: best.verbatim,
    firstAudioMs: best.firstAudioMs,
  }
}
