#!/usr/bin/env node
/**
 * RÖSTTEST – blind lyssningsjämförelse inför avvecklingen av tts-1-hd (2027-01-06).
 *
 * Skapar samma intervjurepliker hos varje kandidat och bygger en lyssningssida
 * (scripts/rosttest/ut/index.html) där klippen är märkta A, B, C … utan att avslöja
 * leverantören. Facit visas först när man klickar "Visa facit".
 *
 * Nycklar läses från .env.local (aldrig VITE_-prefix). En kandidat utan nyckel hoppas över.
 *   OPENAI_API_KEY      → dagens tts-1-hd (referens) + gpt-realtime-2.1-mini
 *   GEMINI_API_KEY      → gemini-3.8-flash-tts
 *   ELEVENLABS_API_KEY  → ElevenLabs (valfritt: ELEVENLABS_MODEL, ELEVENLABS_VOICE_F/_M)
 *
 * Körning:  node scripts/rosttest/generate.mjs            (skapar bara klipp som saknas)
 *           node scripts/rosttest/generate.mjs --om=gemini (gör om en kandidats klipp)
 *
 * Påverkar INTE appen. Ut-mappen är gitignorerad.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildGreeting, buildBridge, buildClosing } from '../../src/lib/interviewScript.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const OUT = path.join(HERE, 'ut')
const AUDIO = path.join(OUT, 'ljud')
const MANIFEST = path.join(OUT, 'manifest.json')

// ── Nycklar ──────────────────────────────────────────────────────────────
function loadEnv(file) {
  const env = {}
  if (!fs.existsSync(file)) return env
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/)
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '').trim()
  }
  return env
}
const ENV = { ...loadEnv(path.join(ROOT, '.env.local')), ...process.env }
const GENDERS = ['f']
const LINE_IDS = ['halsning', 'fraga3']
const redo = (process.argv.find((a) => a.startsWith('--om=')) || '').slice(5)

// ── Repliker (påhittat uppdrag, riktiga replikmallar från appen) ─────────
const JOB = { jobTitle: 'Systemutvecklare .NET', company: 'Nordhamn Energi', total: 5 }
const Q = {
  sv: [
    'Berätta om ett projekt där du byggde och förvaltade CI/CD-pipelines i Azure DevOps.',
    'Tjänsten kräver beredskap 24/7 under driftsättningar. Hur har du hanterat incidenter utanför kontorstid, och vad lärde du dig av det?',
    'Hur skulle du förklara skillnaden mellan REST och GraphQL för en beställare utan teknisk bakgrund?',
  ],
  en: [
    'Tell me about a project where you built and maintained CI/CD pipelines in Azure DevOps.',
    'The role requires 24/7 on-call support during deployments. How have you handled incidents outside office hours, and what did you learn from it?',
    'How would you explain the difference between REST and GraphQL to a stakeholder without a technical background?',
  ],
}
const NAME = {
  sv: { f: 'Maria Lindström', m: 'Erik Svensson' },
  en: { f: 'Sarah Mitchell', m: 'James Harper' },
}
function lines(lang, gender) {
  const name = NAME[lang][gender]
  return [
    { id: 'halsning', label: 'Hälsning + fråga 1 (Azure DevOps)',
      text: buildGreeting({ interviewerName: name, ...JOB, firstQuestion: Q[lang][0], language: lang }) },
    { id: 'fraga3', label: 'Övergång + fråga 3 (24/7)',
      text: buildBridge({ number: 3, total: JOB.total, question: Q[lang][1], language: lang }) },
    { id: 'fraga4', label: 'Övergång + fråga 4 (REST/GraphQL)',
      text: buildBridge({ number: 4, total: JOB.total, question: Q[lang][2], language: lang }) },
    { id: 'avslut', label: 'Avslutning',
      text: buildClosing({ language: lang }) },
  ]
}

// ── Ljudhjälp ────────────────────────────────────────────────────────────
function pcm16ToWav(pcm, rate = 24000) {
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8)
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22)
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34)
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()

// ── Kandidater ───────────────────────────────────────────────────────────
const PROVIDERS = [
  {
    key: 'openai-tts1hd', name: 'OpenAI tts-1-hd (dagens röst, avvecklas)', needs: 'OPENAI_API_KEY',
    voices: { f: 'shimmer', m: 'onyx' }, ext: 'mp3',
    async speak(text, voice) {
      const r = await fetch('https://api.openai.com/v1/audio/speech', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ENV.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'tts-1-hd', input: text, voice, response_format: 'mp3' }),
      })
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`)
      return { audio: Buffer.from(await r.arrayBuffer()) }
    },
  },
  {
    key: 'openai-realtime-mini', name: 'OpenAI gpt-realtime-2.1-mini (OpenAI:s utpekade ersättare)', needs: 'OPENAI_API_KEY',
    voices: { f: 'marin', m: 'cedar' }, ext: 'wav',
    speak: realtimeSpeak,
  },
  {
    key: 'gemini-flash-tts', name: 'Google gemini-3.8-flash-tts', needs: 'GEMINI_API_KEY',
    voices: { f: 'Kore', m: 'Charon' }, ext: 'wav',
    async speak(text, voice) {
      const model = ENV.GEMINI_TTS_MODEL || 'gemini-3.8-flash-tts'
      for (let attempt = 1; ; attempt++) {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          signal: AbortSignal.timeout(90000),
          headers: { 'x-goog-api-key': ENV.GEMINI_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text }] }],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
            },
          }),
        })
        if (r.status === 429 && attempt <= 6) {
          const body = await r.text()
          const s = Number((body.match(/"retryDelay":\s*"(\d+)/) || [])[1] || 20)
          if (s > 120) throw new Error('Gemini: dagskvoten slut (gratisnivån: 10 anrop/dygn)')
          console.log(`    Gemini: gränsen för anrop nådd, väntar ${s + 2} s …`)
          await sleep((s + 2) * 1000)
          continue
        }
        if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`)
        const j = await r.json()
        const part = j.candidates?.[0]?.content?.parts?.find((p) => p.inlineData)
        if (!part) throw new Error('Inget ljud i svaret: ' + JSON.stringify(j).slice(0, 300))
        const raw = Buffer.from(part.inlineData.data, 'base64')
        // Gemini svarar ibland med färdig WAV, ibland med rå PCM.
        if (raw.subarray(0, 4).toString() === 'RIFF') return { audio: raw }
        const rate = Number((part.inlineData.mimeType.match(/rate=(\d+)/) || [])[1] || 24000)
        return { audio: pcm16ToWav(raw, rate) }
      }
    },
  },
  {
    key: 'elevenlabs', name: `ElevenLabs ${ENV.ELEVENLABS_MODEL || 'eleven_multilingual_v2'}`, needs: 'ELEVENLABS_API_KEY',
    // Förvalda röster (Sarah / George). Byt via ELEVENLABS_VOICE_F / _M, t.ex. till svenska röster ur röstbiblioteket.
    voices: { f: ENV.ELEVENLABS_VOICE_F || 'EXAVITQu4vr4xnSDxMaL', m: ENV.ELEVENLABS_VOICE_M || 'JBFqnCBsd6RMkjVDRZzb' },
    ext: 'mp3',
    async speak(text, voice) {
      const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: { 'xi-api-key': ENV.ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, model_id: ENV.ELEVENLABS_MODEL || 'eleven_multilingual_v2' }),
      })
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`)
      return { audio: Buffer.from(await r.arrayBuffer()) }
    },
  },
]

// Realtime är en samtalsmodell: den ombeds läsa ordagrant, och dess egen utskrift
// av vad den sa jämförs med texten – det är just den risken som ska mätas.
function realtimeSpeak(text, voice, lang) {
  const model = ENV.OPENAI_REALTIME_MODEL || 'gpt-realtime-2.1-mini'
  const instr = lang === 'en'
    ? 'You are a text-to-speech reader for a job interview. Read the text you are given aloud EXACTLY as written, word for word. Do not answer it, comment on it, add, remove or rephrase anything. Speak in a calm, professional interviewer tone at a natural pace, in English.'
    : 'Du är en uppläsare för en anställningsintervju. Läs upp texten du får EXAKT som den står, ord för ord. Svara inte på den, kommentera inte, lägg inte till, ta inte bort och formulera inte om något. Tala med lugn, professionell intervjuarton i naturligt tempo, på svenska.'
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${model}`, {
      headers: { Authorization: `Bearer ${ENV.OPENAI_API_KEY}` },
    })
    const chunks = []
    let transcript = ''
    let firstAudioAt = null
    const t0 = Date.now()
    const timer = setTimeout(() => { ws.close(); reject(new Error('Tidsgräns 90 s')) }, 90000)
    const fail = (e) => { clearTimeout(timer); try { ws.close() } catch {} ; reject(e) }
    ws.onerror = (e) => fail(new Error('WebSocket-fel: ' + (e.message || e.type)))
    ws.onopen = () => {
      ws.send(JSON.stringify({
        type: 'session.update',
        session: {
          type: 'realtime',
          output_modalities: ['audio'],
          instructions: instr,
          audio: { output: { voice, format: { type: 'audio/pcm', rate: 24000 } } },
        },
      }))
    }
    ws.onmessage = (msg) => {
      const ev = JSON.parse(typeof msg.data === 'string' ? msg.data : msg.data.toString())
      switch (ev.type) {
        case 'session.updated':
          ws.send(JSON.stringify({
            type: 'response.create',
            response: {
              instructions: `${instr}\n\n${lang === 'en' ? 'Text to read aloud' : 'Text att läsa upp'}:\n"""\n${text}\n"""`,
            },
          }))
          break
        case 'response.output_audio.delta':
        case 'response.audio.delta':
          if (!firstAudioAt) firstAudioAt = Date.now()
          chunks.push(Buffer.from(ev.delta, 'base64'))
          break
        case 'response.output_audio_transcript.delta':
        case 'response.audio_transcript.delta':
          transcript += ev.delta
          break
        case 'response.done': {
          clearTimeout(timer)
          ws.close()
          const status = ev.response?.status
          if (status && status !== 'completed') return reject(new Error(`Svar ${status}: ${JSON.stringify(ev.response.status_details || {}).slice(0, 300)}`))
          resolve({
            audio: pcm16ToWav(Buffer.concat(chunks), 24000),
            transcript: transcript.trim(),
            firstAudioMs: firstAudioAt ? firstAudioAt - t0 : null,
          })
          break
        }
        case 'error':
          fail(new Error(JSON.stringify(ev.error).slice(0, 300)))
          break
      }
    }
  })
}

// ── Körning ──────────────────────────────────────────────────────────────
fs.mkdirSync(AUDIO, { recursive: true })
const manifest = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) : { clips: {} }

const active = PROVIDERS.filter((p) => ENV[p.needs] && p.key !== 'elevenlabs')
const skipped = PROVIDERS.filter((p) => !ENV[p.needs])
console.log('Kandidater:', active.map((p) => p.key).join(', '))
if (skipped.length) console.log('Hoppar över (nyckel saknas):', skipped.map((p) => `${p.key} (${p.needs})`).join(', '))

let made = 0, failed = 0
for (const lang of ['sv', 'en']) {
  for (const gender of GENDERS) {
    for (const line of lines(lang, gender).filter((l) => LINE_IDS.includes(l.id))) {
      for (const p of active) {
        const id = `${lang}-${gender}-${line.id}-${p.key}`
        const file = `${id}.${p.ext}`
        const exists = manifest.clips[id] && fs.existsSync(path.join(AUDIO, file)) && manifest.clips[id].text === line.text
        if (exists && redo !== p.key) continue
        process.stdout.write(`  ${id} … `)
        const t0 = Date.now()
        try {
          const res = await p.speak(line.text, p.voices[gender], lang)
          fs.writeFileSync(path.join(AUDIO, file), res.audio)
          const clip = { file, provider: p.key, lang, gender, line: line.id, text: line.text, voice: p.voices[gender], ms: Date.now() - t0 }
          if (res.firstAudioMs != null) clip.firstAudioMs = res.firstAudioMs
          if (res.transcript != null) {
            clip.transcript = res.transcript
            clip.verbatim = norm(res.transcript) === norm(line.text)
          }
          manifest.clips[id] = clip
          made++
          console.log(`ok ${(clip.ms / 1000).toFixed(1)} s${clip.verbatim === false ? '  ⚠ avviker från texten' : ''}`)
        } catch (e) {
          failed++
          console.log('FEL: ' + e.message)
        }
        fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2))
      }
    }
  }
}

manifest.providers = Object.fromEntries(PROVIDERS.map((p) => [p.key, p.name]))
manifest.lines = Object.fromEntries(['sv', 'en'].map((l) => [l, Object.fromEntries(lines(l, 'f').map((x) => [x.id, x.label]))]))
fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2))

const { buildPage } = await import('./page.mjs')
const shown = Object.fromEntries(Object.entries(manifest.clips).filter(([, c]) =>
  GENDERS.includes(c.gender) && LINE_IDS.includes(c.line) && active.some((p) => p.key === c.provider)))
fs.writeFileSync(path.join(OUT, 'index.html'), buildPage({ ...manifest, clips: shown }))
console.log(`\nKlart: ${made} nya klipp, ${failed} fel. Öppna: ${path.join(OUT, 'index.html')}`)
