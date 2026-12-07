/**
 * END-TO-END: kravmall → kravanalys → tekniska frågor, med RIKTIGA Claude-anrop.
 *
 * Appens egna moduler körs (xlsxText, kravspec, claude.js). Kravmallen byggs
 * här som en riktig .xlsx med samma uppställning som en verklig kravmall –
 * påhittad konsult, inga riktiga personuppgifter.
 *
 * Kör: npx vitest run test/integration/kravspec.e2e.test.js
 *      (kräver ANTHROPIC_API_KEY i .env.local; ingen emulator behövs)
 *
 * Valfritt, bara lokalt: peka ut en egen kravmall för att se att den går att läsa.
 *      KRAVMALL_FIL="/sökväg/kravmall.xlsx" npx vitest run test/integration/kravspec.e2e.test.js
 * Då skrivs bara antal och typer ut – aldrig innehållet.
 */
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { basename, dirname, resolve } from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import JSZip from 'jszip'
import { setClaudeTransport } from '../../src/lib/claude.js'
import { directTransport, readClaudeTestKey } from './claudeDirect.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '../..')

function readEnvLocal() {
  const p = resolve(root, '.env.local')
  if (!existsSync(p)) return {}
  return Object.fromEntries(
    readFileSync(p, 'utf8').split('\n')
      .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/))
      .filter(Boolean)
      .map(([, k, v]) => [k, v.replace(/^['"]|['"]$/g, '')])
  )
}
const CLAUDE_KEY = readClaudeTestKey(readEnvLocal())
if (CLAUDE_KEY) setClaudeTransport(directTransport(CLAUDE_KEY))

// Node saknar FileReader (webbläsarens sätt att läsa en PDF till base64).
globalThis.FileReader ??= class {
  readAsDataURL(file) {
    file.arrayBuffer().then((buf) => {
      this.result = `data:application/pdf;base64,${Buffer.from(buf).toString('base64')}`
      this.onload?.()
    }, (err) => this.onerror?.(err))
  }
}

const { analyzeJobPosting, extractRequirementSpec, generateTechnicalQuestions } =
  await import('../../src/lib/claude.js')
const { kravspecSummary } = await import('../../src/lib/kravspec.js')

// ── Underlag ──────────────────────────────────────────────────────────────

const INSTRUCTION = ' Beskriv hur kravet uppfylls i kolumn D samt referera till uppdrag i CV för att anbud ska kunna godkännas.'
const ROWS = [
  ['Utvärderingsprotokoll för:'],
  ['Viktning mellan kvalite och pris sker med 30/70.'],
  ['Konsults namn:', 'Anna Exempel'],
  ['Konsults E-post:', 'anna.exempel@example.com'],
  ['Konsults telefonnummer:', '070-000 00 00'],
  ['Obligatoriska krav', '', 'Uppfylls kravet? Ja/Nej', 'Beskriv hur kravet uppfylls samt referera till stycke i CV där detta styrks:'],
  ['Minst fem (5) års erfarenhet i rollen som systemutvecklare.' + INSTRUCTION, '', 'Ja',
    'Ja. Anna har arbetat som systemutvecklare sedan 2016, se uppdragen hos Nordbanken 2016–2019, Trafikdata 2019–2022 och Elhandel Nord 2022–pågående.'],
  ['Minst tre (3) års dokumenterad arbetslivserfarenhet av React och TypeScript.' + INSTRUCTION, '', 'Ja',
    'Ja. React och TypeScript hos Trafikdata 2019–2022 (kundportal) och Elhandel Nord 2022–pågående (ny webbshop med Next.js).'],
  ['Minst tre (3) års erfarenhet av att utveckla API:er, exempelvis REST eller gRPC.' + INSTRUCTION, '', 'Ja',
    'Ja. REST-API:er med Spring Boot hos Nordbanken 2016–2019 och Trafikdata 2019–2022.'],
  ['Mervärdeskrav', 'Poäng per mervärdeskrav:', 'Uppfylls kravet? Ja/Nej', 'Beskriv hur kravet uppfylls samt referera till stycke i CV där detta styrks:'],
  ['Minst tre (3) års erfarenhet i rollen som utvecklare med Java 11 eller senare version.', '10', 'Ja',
    'Ja. Java 11 och Spring Boot hos Trafikdata 2019–2022 samt Java 17 hos Elhandel Nord 2022–pågående.'],
  ['Minst tre (3) års erfarenhet av arbete med CI/CD-pipelines.', '5', 'Ja',
    'Ja. GitLab CI hos Trafikdata 2019–2022 och GitHub Actions hos Elhandel Nord 2022–pågående.'],
  ['Minst tre (3) års dokumenterad och praktisk erfarenhet av utveckling i AWS-miljö.', '15', 'Ja',
    'Ja. Driftsättning i AWS hos Elhandel Nord 2022–pågående.'],
  ['Maxpoäng vid full uppfyllnad. Skall summera till exakt 30.', '30'],
  ['Krav på personliga egenskaper:'],
  ['* Kommunikativ'],
  ['* Lösningsfokuserad'],
]

async function buildKravmallXlsx() {
  const strings = []
  const index = (text) => {
    const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    strings.push(`<si><t>${escaped}</t></si>`)
    return strings.length - 1
  }
  const rowsXml = ROWS.map((row, r) =>
    `<row r="${r + 1}">${row.map((cell, c) =>
      cell === '' ? '' : `<c r="${'ABCD'[c]}${r + 1}" t="s"><v>${index(cell)}</v></c>`).join('')}</row>`
  ).join('')
  const zip = new JSZip()
  zip.file('xl/workbook.xml', '<workbook xmlns:r="x"><sheets><sheet name="Kravmall att fylla i" sheetId="1" r:id="rId1"/></sheets></workbook>')
  zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Type="t" Target="worksheets/sheet1.xml"/></Relationships>')
  zip.file('xl/worksheets/sheet1.xml', `<worksheet><sheetData>${rowsXml}</sheetData></worksheet>`)
  zip.file('xl/sharedStrings.xml', `<sst>${strings.join('')}</sst>`)
  const buf = await zip.generateAsync({ type: 'uint8array' })
  return new File([buf], 'Kravmall_Fullstackutvecklare.xlsx')
}

const JOB_TEXT = `Fullstackutvecklare till Trafikmyndigheten
Vi söker en senior fullstackutvecklare till ett team som bygger om myndighetens kundnära e-tjänster.
Du arbetar i både frontend (React, TypeScript) och backend (Java, Spring Boot) och driftsätter i AWS.
Teamet arbetar agilt och äger sina tjänster från kod till drift.`

// CV:t är medvetet TUNT på AWS – kravmallen svarar ändå "Ja". Analysen ska
// bedöma ärligt mot CV:t, inte mot svaret.
const COMPETENCIES = [
  { title: 'Java och Spring Boot', description: 'Backendutveckling i Java 11 och 17 med Spring Boot, 2019–pågående hos Trafikdata och Elhandel Nord.', tags: ['Java', 'Spring Boot', 'REST'] },
  { title: 'React och TypeScript', description: 'Frontendutveckling med React, TypeScript och Next.js sedan 2019. Kundportal och webbshop.', tags: ['React', 'TypeScript', 'Next.js'] },
  { title: 'REST-API:er', description: 'Design och utveckling av REST-API:er sedan 2016, OpenAPI-kontrakt och versionering.', tags: ['REST', 'OpenAPI', 'API-design'] },
  { title: 'CI/CD', description: 'Byggt och underhållit pipelines i GitLab CI och GitHub Actions sedan 2019.', tags: ['GitLab CI', 'GitHub Actions', 'Docker'] },
  { title: 'Systemutveckling', description: 'Systemutvecklare sedan 2016 inom bank, trafik och energi.', tags: ['Systemutveckling', 'Agilt'] },
]

// ── Tester ────────────────────────────────────────────────────────────────

describe.skipIf(!CLAUDE_KEY)('kravmall, på riktigt', () => {
  let spec

  it('läser en Excel-kravmall: krav, typ, poäng och svar – utan kontaktuppgifter', async () => {
    spec = await extractRequirementSpec(await buildKravmallXlsx())
    const s = kravspecSummary(spec)
    console.log('kravmall:', s, spec.personalTraits)

    expect(s.obligatoriska).toBe(3)
    expect(s.meriterande).toBe(3)
    expect(s.maxPoints).toBe(30)
    expect(s.answered).toBe(6)
    // Kravet står kvar ordagrant, men ifyllnadsinstruktionen är borta.
    expect(spec.requirements[1].requirement).toContain('React och TypeScript')
    expect(JSON.stringify(spec)).not.toContain('kolumn D')
    // Svaren är med, kontaktuppgifterna är det inte.
    expect(spec.requirements[5].response).toContain('Elhandel Nord')
    expect(JSON.stringify(spec)).not.toMatch(/example\.com|070-000/)
    expect(spec.personalTraits.length).toBeGreaterThanOrEqual(2)
    expect(spec.fileName).toBe('Kravmall_Fullstackutvecklare.xlsx')
  }, 120000)

  it('kravanalysen utgår från kravmallen och bedömer ärligt mot CV:t', async () => {
    const result = await analyzeJobPosting(JOB_TEXT, '', COMPETENCIES, undefined, { kravspec: spec })
    const byRef = Object.fromEntries(result.requirements.filter((r) => r.ref).map((r) => [r.ref, r]))
    console.log('krav:', result.requirements.map((r) => `${r.ref ?? '–'} ${r.importance}/${r.match}`).join(' | '))

    // Varje krav i kravmallen finns med, pekat på med ref.
    for (const k of spec.requirements) expect(byRef[k.id], `saknar ${k.id}`).toBeTruthy()
    // Datakontraktet håller.
    for (const r of result.requirements) {
      expect(['hög', 'medel', 'låg']).toContain(r.importance)
      expect(['stark', 'delvis', 'svag']).toContain(r.match)
    }
    // Obligatoriska krav är viktiga.
    for (const k of spec.requirements.filter((r) => r.kind === 'obligatoriskt')) {
      expect(byRef[k.id].importance).toBe('hög')
    }
    // AWS: kravmallen säger Ja, men CV:t har inget AWS → inte "stark".
    const aws = spec.requirements.find((r) => /AWS/.test(r.requirement))
    expect(byRef[aws.id].match).not.toBe('stark')
    expect(byRef[aws.id].howToAddress.length).toBeGreaterThan(20)
    // De vanliga frågorna skapas som förut.
    expect(result.questions.length).toBeGreaterThanOrEqual(8)
    result.questions.forEach((q, i) => console.log(`VANLIG ${i + 1}. [${q.category}] ${q.question}`))
  }, 240000)

  it('skapar tekniska frågor, krav för krav', async () => {
    const { questions } = await generateTechnicalQuestions({
      kravspec: spec, jobText: JOB_TEXT, jobTitle: 'Fullstackutvecklare', company: 'Trafikmyndigheten',
      competencies: COMPETENCIES,
    })
questions.forEach((q, i) => console.log(`${i + 1}. [${q.ref}] ${q.question}`))

    expect(questions.length).toBeGreaterThanOrEqual(8)
    const ids = new Set(spec.requirements.map((r) => r.id))
    for (const q of questions) {
      expect(ids.has(q.ref), `okänd ref ${q.ref}`).toBe(true)
      expect(q.category).toBe('kompetens')
      expect(q.requirement).toBeTruthy()
    }
    // Alla krav täcks innan något får en andra fråga.
    expect(new Set(questions.map((q) => q.ref)).size).toBe(spec.requirements.length)
    // Samma nivå som vanliga intervjufrågor: korta, och aldrig poäng.
    const words = questions.map((q) => q.question.split(/\s+/).length)
    expect(Math.max(...words)).toBeLessThanOrEqual(40)
    expect(questions.map((q) => q.question).join(' ')).not.toMatch(/poäng/i)
  }, 120000)

  it('skapar tekniska frågor på engelska – ref och krav är orörda', async () => {
    const { questions, jobTitle } = await generateTechnicalQuestions({
      kravspec: spec, jobText: JOB_TEXT, jobTitle: 'Fullstackutvecklare', competencies: COMPETENCIES, language: 'en',
    })
    console.log('EN:', jobTitle, '|', questions[0].question)
    expect(questions.length).toBeGreaterThanOrEqual(8)
    expect(questions.every((q) => /^k\d+$/.test(q.ref))).toBe(true)
    expect(questions.map((q) => q.question).join(' ')).toMatch(/\b(you|your|how|what)\b/i)
    expect(jobTitle).toMatch(/developer|engineer/i)
  }, 120000)

  const ownFile = process.env.KRAVMALL_FIL
  it.skipIf(!ownFile)('läser en egen kravmall (bara antal skrivs ut)', async () => {
    const file = new File([readFileSync(ownFile)], basename(ownFile))
    const own = await extractRequirementSpec(file)
    console.log('egen kravmall:', kravspecSummary(own), '| egenskaper:', own.personalTraits.length,
      '| kortaste/längsta krav:', Math.min(...own.requirements.map((r) => r.requirement.length)),
      Math.max(...own.requirements.map((r) => r.requirement.length)),
      '| poäng:', own.requirements.map((r) => r.points ?? '-').join(','))
    expect(own.requirements.length).toBeGreaterThan(0)
  }, 180000)
})
