import { guard } from './_auth.js'
import {
  synthesize, normalizeTtsLanguage, mapVoice, TtsError, REALTIME_MODEL, verbatimLabel,
  MAX_TEXT_CHARS, MAX_BODY_BYTES,
} from './_tts-core.js'

/**
 * Intervjuarens röst. Tar { text, voice, language } och svarar med en WAV-fil.
 *
 * Sedan 2026-12: OpenAI Realtime (gpt-realtime-2.1-mini) i stället för tts-1-hd,
 * som stängs 2027-01-06. Logiken ligger i _tts-core.js. Loggar bara längd, tid,
 * antal försök och ordagrannhet – aldrig texten.
 */
export default async function handler(req, res) {
  // Bara inloggade boulder.se-användare från appens egna adresser (_auth.js).
  const user = await guard(req, res)
  if (!user) return

  const startTime = Date.now()
  const controller = new AbortController()
  // Klienten avbryter när intervjun avslutas – stäng då anslutningen till OpenAI.
  res.on?.('close', () => { if (!res.writableEnded) controller.abort() })

  let text, voice, language
  try {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > MAX_BODY_BYTES) return res.status(413).json({ error: 'Förfrågan är för stor.' })
      chunks.push(chunk)
    }
    ;({ text, voice = 'shimmer', language } = JSON.parse(Buffer.concat(chunks).toString()))
  } catch {
    return res.status(400).json({ error: 'Ogiltig förfrågan.' })
  }
  if (typeof text !== 'string' || !text.trim()) {
    return res.status(400).json({ error: 'Text saknas.' })
  }
  // Samma tak som tts-1-hd hade – appen kapar redan till 4096 (capForSpeech).
  if (text.length > MAX_TEXT_CHARS) {
    return res.status(413).json({ error: `Texten är för lång (högst ${MAX_TEXT_CHARS} tecken).` })
  }
  if (!process.env.OPENAI_API_KEY) {
    console.error('[TTS][ERROR] OPENAI_API_KEY saknas')
    return res.status(500).json({ error: 'Rösttjänsten är inte konfigurerad.' })
  }

  try {
    const result = await synthesize({
      text,
      voice,
      language: normalizeTtsLanguage(language),
      apiKey: process.env.OPENAI_API_KEY,
      signal: controller.signal,
    })
    console.log('[TTS][INFO] ok', {
      uid: user.uid,
      textLength: text.length,
      voice: mapVoice(voice),
      attempts: result.attempts,
      verbatim: verbatimLabel(result.verbatim),
      added: result.verbatim.added,
      missing: result.verbatim.missing,
      firstAudioMs: result.firstAudioMs,
      bytes: result.wav.length,
      duration: `${Date.now() - startTime}ms`,
    })
    // Driftsignaler till appen (loggas i Driftöversikten) – inga textdata.
    res.setHeader('X-Tts-Engine', REALTIME_MODEL)
    res.setHeader('X-Tts-Attempts', String(result.attempts))
    res.setHeader('X-Tts-Verbatim', verbatimLabel(result.verbatim))
    res.setHeader('Content-Type', 'audio/wav')
    res.status(200).send(result.wav)
  } catch (error) {
    const status = error instanceof TtsError ? error.status : 500
    console.error('[TTS][ERROR]', { uid: user.uid, status, message: error.message, duration: `${Date.now() - startTime}ms` })
    if (!res.writableEnded && status !== 499) res.status(status).json({ error: error.message })
  }
}
