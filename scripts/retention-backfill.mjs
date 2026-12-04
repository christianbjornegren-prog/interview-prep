// Engångskörning: ger BEFINTLIGA träningssessioner ett raderingsdatum och tar
// bort utskriften av svaren. Nya sessioner får detta redan när de skapas.
//
//   node scripts/retention-backfill.mjs            → visar bara vad som skulle ändras
//   node scripts/retention-backfill.mjs --apply    → ändrar
//
// 30 dagar räknas från TRÄNINGEN: äldre sessioner raderas direkt, yngre får
// raderingsdatum träningsdag + 30 (samma som nya sessioner får). Kan köras om.
// Kör med Googles standardinloggning (gcloud auth application-default login)
// eller mot emulatorn (FIRESTORE_EMULATOR_HOST). Skriver bara ut antal – aldrig innehåll.
import { createRequire } from 'node:module'
import { feedbackExpiryDate } from '../src/lib/retention.js'

const require = createRequire(new URL('../functions/package.json', import.meta.url))
const { initializeApp } = require('firebase-admin/app')
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore')

const apply = process.argv.includes('--apply')
const projectId = process.env.GCLOUD_PROJECT || 'interview-prep-81cb6'

initializeApp({ projectId })
const db = getFirestore()

const now = new Date()
const snap = await db.collectionGroup('feedback').get()

let toDelete = 0
let redated = 0
let transcriptsRemoved = 0
let kept = 0
let batch = db.batch()
let pending = 0

async function queue(op) {
  if (!apply) return
  op(batch)
  if (++pending === 400) { await batch.commit(); batch = db.batch(); pending = 0 }
}

for (const docSnap of snap.docs) {
  const data = docSnap.data()
  // 30 dagar räknas från TRÄNINGEN. Saknas createdAt räknas från nu.
  const created = data.createdAt?.toDate?.() ?? now
  const target = feedbackExpiryDate(created)

  if (target <= now) {
    toDelete++
    await queue((b) => b.delete(docSnap.ref))
    continue
  }

  const update = {}
  const current = data.expiresAt?.toDate?.()
  if (!current || current.getTime() !== target.getTime()) {
    update.expiresAt = Timestamp.fromDate(target)
    redated++
  }
  if ('transcript' in data) { update.transcript = FieldValue.delete(); transcriptsRemoved++ }
  if (Object.keys(update).length === 0) { kept++; continue }
  await queue((b) => b.update(docSnap.ref, update))
}
if (apply && pending > 0) await batch.commit()

console.log(`Projekt: ${projectId}${process.env.FIRESTORE_EMULATOR_HOST ? ' (emulator)' : ''}`)
console.log(`Träningssessioner totalt: ${snap.size}`)
console.log(`Äldre än 30 dagar – raderas: ${toDelete}`)
console.log(`Yngre – raderingsdatum sätts till träningsdag + 30: ${redated}`)
console.log(`Utskrift av svaren tas bort: ${transcriptsRemoved}`)
console.log(`Redan rätt, orörda: ${kept}`)
console.log(apply ? 'Klart – ändringarna är gjorda.' : 'Ingenting ändrat (lägg till --apply för att ändra).')
