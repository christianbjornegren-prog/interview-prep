/**
 * Kravmall (kravspecifikation) per uppdrag. Ren modul – enhetstestad i
 * kravspec.test.js. Ingen React, ingen Firebase, ingen Claude.
 *
 * VARFÖR: annonsen beskriver uppdraget i löptext. Kravmallen är den formella
 * listan som anbudet utvärderas mot – obligatoriska krav (ja/nej) och
 * mervärdeskrav (poäng) – och den är oftast ifylld med hur konsulten uppfyller
 * varje krav. Träffar konsulten en tekniker är det kravmallen som gås igenom,
 * rad för rad. Därför bär uppdraget kravmallen som strukturerad data:
 *
 *   job.kravspec = {
 *     fileName, title, createdAt (ms),
 *     requirements: [{ id:'k1', requirement, kind, points, fulfilled, response }],
 *     personalTraits: [string],
 *   }
 *
 * DATAKONTRAKT (svenska värden, jämförs med ===, översätts aldrig):
 *   kind:      'obligatoriskt' | 'meriterande'
 *   fulfilled: 'ja' | 'nej' | 'ej angivet'
 *   track:     'allmän' | 'teknisk'   (intervjutyp, per session)
 *
 * Originalfilen sparas ALDRIG – bara kraven och svaren. Namn, e-post,
 * telefonnummer och pris i mallen plockas inte ut.
 */
import { cvCompetencies } from './cvs.js'

export const KRAV_KINDS = ['obligatoriskt', 'meriterande']
export const KRAV_FULFILLED = ['ja', 'nej', 'ej angivet']

export const KIND_LABEL = { obligatoriskt: 'Obligatoriskt', meriterande: 'Mervärde' }

/**
 * Intervjutyp, som den sparas på sessionen. 'allmän' är den vanliga intervjun
 * och gäller när fältet saknas. I gränssnittet finns ingen egen inställning:
 * tekniskt spår = valet "Teknisk" under Fokus.
 */
export const TRACKS = { GENERAL: 'allmän', TECHNICAL: 'teknisk' }

/** Fokus-valet som ger tekniska frågor utifrån kravmallen. */
export const TECH_FOCUS = 'Teknisk'

export function normalizeTrack(value) {
  return value === TRACKS.TECHNICAL ? TRACKS.TECHNICAL : TRACKS.GENERAL
}

/** Fokus → intervjutyp. Alla andra fokus är den vanliga intervjun. */
export function trackForFocus(focus) {
  return focus === TECH_FOCUS ? TRACKS.TECHNICAL : TRACKS.GENERAL
}

/**
 * Version av de tekniska frågornas utformning. Höjs när prompten ändras så
 * att redan sparade frågor ska skapas om (v2: samma nivå som de vanliga
 * frågorna, inte detaljfördjupning). Frågor utan rätt version räknas som
 * saknade och skapas om första gången Teknisk väljs.
 */
export const TECH_QUESTIONS_VERSION = 2

/** De sparade tekniska frågorna, eller [] om de är av en äldre utformning. */
export function currentTechQuestions(questions) {
  const list = Array.isArray(questions) ? questions : []
  return list.length > 0 && list.every((q) => q?.v === TECH_QUESTIONS_VERSION) ? list : []
}

export const MAX_SPEC_FILE_MB = 20
const MAX_REQUIREMENTS = 40

/**
 * @param {{ name?: string, type?: string }} file
 * @returns {'xlsx'|'pdf'|'docx'|null}
 */
export function getSpecFileType(file) {
  const name = (file?.name ?? '').toLowerCase()
  if (name.endsWith('.xlsx') || name.endsWith('.xlsm') ||
      file?.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return 'xlsx'
  if (file?.type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf'
  if (name.endsWith('.docx') ||
      file?.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx'
  return null
}

/** @returns {string|null} felmeddelande, eller null om filen är OK */
export function validateSpecFile(file) {
  if (!file) return 'Välj en fil.'
  const name = (file.name ?? '').toLowerCase()
  if (name.endsWith('.xls')) {
    return 'Det äldre Excel-formatet .xls stöds inte. Spara filen som .xlsx (Arkiv → Spara som) och ladda upp den igen.'
  }
  if (!getSpecFileType(file)) return 'Otillåtet filformat. Ladda upp kravmallen som Excel (.xlsx), PDF eller Word (.docx).'
  if ((file.size ?? 0) > MAX_SPEC_FILE_MB * 1024 * 1024) {
    return `Filen är för stor (max ${MAX_SPEC_FILE_MB} MB).`
  }
  return null
}

const clean = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')

function toPoints(v) {
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : v
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null
}

/**
 * Gör Claudes svar till uppdragets kravmall. Tål skräp: okända värden får
 * säkra standardvärden, tomma krav kastas, och varje krav får ett stabilt id
 * (k1, k2 …) som frågor och kravanalys kan peka tillbaka på.
 *
 * @param {unknown} raw – tool-inputen från extractRequirementSpec
 * @param {{ fileName?: string, now?: () => number }} [meta]
 */
export function normalizeKravspec(raw, { fileName = '', now = Date.now } = {}) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const requirements = (Array.isArray(r.requirements) ? r.requirements : [])
    .map((item) => {
      const kind = KRAV_KINDS.includes(item?.kind) ? item.kind : 'obligatoriskt'
      return {
        requirement: clean(item?.requirement),
        kind,
        // Poäng hör till mervärdeskrav. Obligatoriska krav är ja/nej.
        points: kind === 'meriterande' ? toPoints(item?.points) : null,
        fulfilled: KRAV_FULFILLED.includes(item?.fulfilled) ? item.fulfilled : 'ej angivet',
        response: clean(item?.response),
      }
    })
    .filter((item) => item.requirement)
    .slice(0, MAX_REQUIREMENTS)
    .map((item, i) => ({ id: `k${i + 1}`, ...item }))

  return {
    fileName: clean(fileName),
    title: clean(r.title),
    createdAt: now(),
    requirements,
    personalTraits: (Array.isArray(r.personalTraits) ? r.personalTraits : [])
      .map(clean).filter(Boolean).slice(0, 20),
  }
}

/** Har uppdraget en kravmall med minst ett krav? */
export function hasKravspec(job) {
  return Array.isArray(job?.kravspec?.requirements) && job.kravspec.requirements.length > 0
}

/** Nyckeltal för visning: antal per typ och total mervärdespoäng. */
export function kravspecSummary(spec) {
  const reqs = Array.isArray(spec?.requirements) ? spec.requirements : []
  const meriterande = reqs.filter((r) => r.kind === 'meriterande')
  return {
    total: reqs.length,
    obligatoriska: reqs.length - meriterande.length,
    meriterande: meriterande.length,
    maxPoints: meriterande.reduce((sum, r) => sum + (r.points ?? 0), 0),
    answered: reqs.filter((r) => r.response).length,
  }
}

/**
 * "7 obligatoriska · 5 mervärdeskrav"
 *
 * POÄNG VISAS ALDRIG i gränssnittet (ägarens beslut 2026-12-04). De sparas på
 * kravet och används bara för att prioritera: vilka krav analysen väger tyngst
 * och vilka tekniska frågor som kommer först.
 */
export function describeKravspec(spec) {
  const s = kravspecSummary(spec)
  const parts = []
  if (s.obligatoriska) parts.push(`${s.obligatoriska} ${s.obligatoriska === 1 ? 'obligatoriskt' : 'obligatoriska'}`)
  if (s.meriterande) parts.push(`${s.meriterande} mervärdeskrav`)
  return parts.join(' · ') || 'Inga krav'
}

/** "Obligatoriskt" / "Mervärde" – utan poäng, se describeKravspec. */
export function kindLabel(item) {
  return item ? KIND_LABEL[item.kind] ?? '' : ''
}

export function findKrav(spec, ref) {
  if (!ref) return null
  return (spec?.requirements ?? []).find((r) => r.id === ref) ?? null
}

/** Kravmallen som den skickas till Claude (analys och tekniska frågor). */
export function kravspecForPrompt(spec) {
  return (spec?.requirements ?? []).map((r) => ({
    ref: r.id,
    krav: r.requirement,
    typ: r.kind,
    ...(r.points ? { poäng: r.points } : {}),
    'svar i kravmallen': r.response || (r.fulfilled !== 'ej angivet' ? r.fulfilled : 'ej ifyllt'),
  }))
}

/**
 * Tekniska frågor som de sparas på uppdraget. Koden – inte modellen – sätter
 * kategorin och kopplar frågan till sitt krav, så datakontraktet håller även
 * om modellen svarar slarvigt.
 *
 * @param {unknown} questions – från generateTechnicalQuestions
 * @param {object} spec – uppdragets kravmall
 */
export function normalizeTechQuestions(questions, spec) {
  return (Array.isArray(questions) ? questions : [])
    .map((q, i) => {
      const krav = findKrav(spec, clean(q?.ref))
      return {
        id: clean(q?.id) || `t${i + 1}`,
        question: clean(q?.question),
        // 'kompetens' är en av de fyra kategorierna koden känner till. Det
        // tekniska spåret väljs med `track`, inte med kategorin.
        category: 'kompetens',
        rationale: clean(q?.rationale),
        ref: krav?.id ?? '',
        requirement: krav?.requirement ?? '',
        kind: krav?.kind ?? '',
        v: TECH_QUESTIONS_VERSION,
      }
    })
    .filter((q) => q.question)
}

/** Fälten som skrivs när kravmallen tas bort från ett uppdrag. */
export function buildKravspecRemoval() {
  return { kravspec: null, questionsTech: [], questionsTechEn: [] }
}

/**
 * Lägger till (eller byter) kravmall på ett BEFINTLIGT uppdrag.
 *
 *   (1) kravmallen tolkas,
 *   (2) finns ett kopplat CV görs kravanalysen om mot kravmallens krav och de
 *       tekniska frågorna skapas – samtidigt,
 *   (3) allt sparas i EN skrivning.
 *
 * Inget sparas förrän tolkningen (och analysen, om CV finns) lyckats – då kan
 * kravmallen och kravanalysen aldrig hamna i otakt. Misslyckas bara de
 * tekniska frågorna sparas resten ändå; frågorna skapas då när det tekniska
 * spåret väljs.
 *
 * Utan kopplat CV sparas bara kravmallen. Analysen görs när ett CV kopplas
 * (linkCvToJob skickar med kravmallen).
 *
 * @param {{
 *   job: object, cv?: object|null, file: File,
 *   extractSpec: (file: File) => Promise<object>,
 *   analyze: (jobText: string, companyInfo: string, competencies: object[], kravspec: object) => Promise<object>,
 *   generateTech: (kravspec: object, job: object, competencies: object[]) => Promise<object[]>,
 *   save: (jobId: string, update: object) => Promise<any>,
 *   onPhase?: (phase: 'spec'|'job'|'save'|'done') => void,
 * }} deps
 */
export async function attachKravspecToJob({
  job, cv = null, file, extractSpec, analyze, generateTech, save, onPhase = () => {},
}) {
  if (!job?.docId) throw new Error('Uppdraget saknar id.')
  const invalid = validateSpecFile(file)
  if (invalid) throw new Error(invalid)

  onPhase('spec')
  const kravspec = await extractSpec(file)
  if (!hasKravspec({ kravspec })) throw new Error('Hittade inga krav i dokumentet. Kontrollera att det är kravmallen.')

  const update = { ...buildKravspecRemoval(), kravspec }
  if (cv) {
    onPhase('job')
    const competencies = cvCompetencies(cv)
    const jobText = job.rawJobText || job.summary || ''
    const [analysis, tech] = await Promise.all([
      analyze(jobText, job.companyInfo ?? '', competencies, kravspec),
      generateTech(kravspec, job, competencies).catch(() => []),
    ])
    const a = analysis && typeof analysis === 'object' ? analysis : {}
    Object.assign(update, {
      requirements: Array.isArray(a.requirements) ? a.requirements : [],
      summary: a.summary ?? job.summary ?? '',
      sections: Array.isArray(a.sections) ? a.sections : (job.sections ?? []),
      quickFacts: a.quickFacts ?? job.quickFacts ?? null,
      questionsTech: Array.isArray(tech) ? tech : [],
    })
  }

  onPhase('save')
  await save(job.docId, update)
  onPhase('done')
  return update
}
