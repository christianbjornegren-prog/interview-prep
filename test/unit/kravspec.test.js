import { describe, it, expect, vi } from 'vitest'
import {
  TECH_FOCUS,
  TECH_QUESTIONS_VERSION,
  TRACKS,
  attachKravspecToJob,
  currentTechQuestions,
  trackForFocus,
  buildKravspecRemoval,
  describeKravspec,
  findKrav,
  getSpecFileType,
  hasKravspec,
  kindLabel,
  kravspecForPrompt,
  kravspecSummary,
  normalizeKravspec,
  normalizeTechQuestions,
  normalizeTrack,
  validateSpecFile,
} from '../../src/lib/kravspec.js'

const RAW = {
  title: 'Fullstackutvecklare',
  requirements: [
    { requirement: ' Minst sju (7) års erfarenhet\n som systemutvecklare. ', kind: 'obligatoriskt', points: 5, fulfilled: 'ja', response: 'Ja. Över tio år, se CV.' },
    { requirement: 'Minst tre (3) års erfarenhet av CI/CD-pipelines.', kind: 'meriterande', points: '3', fulfilled: 'ja', response: 'Jenkins 2016–2019.' },
    { requirement: 'Minst tre (3) års erfarenhet av AWS.', kind: 'bör', points: 0, fulfilled: 'kanske', response: null },
    { requirement: '   ', kind: 'meriterande', points: 9, fulfilled: 'ja', response: 'x' },
  ],
  personalTraits: ['Kommunikativ', '', 'Analytisk'],
}

describe('normalizeKravspec', () => {
  const spec = normalizeKravspec(RAW, { fileName: 'Kravmall.xlsx', now: () => 123 })

  it('ger varje krav ett stabilt id och kastar tomma krav', () => {
    expect(spec.requirements.map((r) => r.id)).toEqual(['k1', 'k2', 'k3'])
  })

  it('städar blanktecken men behåller formuleringen', () => {
    expect(spec.requirements[0].requirement).toBe('Minst sju (7) års erfarenhet som systemutvecklare.')
  })

  it('poäng hör bara till mervärdeskrav', () => {
    expect(spec.requirements[0].points).toBeNull()
    expect(spec.requirements[1].points).toBe(3)
  })

  it('okända värden får säkra standardvärden (datakontraktet är svenskt)', () => {
    expect(spec.requirements[2]).toMatchObject({ kind: 'obligatoriskt', fulfilled: 'ej angivet', response: '', points: null })
  })

  it('bär filnamn, titel, tid och egenskaper', () => {
    expect(spec).toMatchObject({ fileName: 'Kravmall.xlsx', title: 'Fullstackutvecklare', createdAt: 123 })
    expect(spec.personalTraits).toEqual(['Kommunikativ', 'Analytisk'])
  })

  it('tål skräp', () => {
    expect(normalizeKravspec(null).requirements).toEqual([])
    expect(normalizeKravspec({ requirements: 'x', personalTraits: 4 }).personalTraits).toEqual([])
  })

  it('sparar aldrig andra fält än de kända (t.ex. kontaktuppgifter)', () => {
    const s = normalizeKravspec({ email: 'a@b.se', phone: '070', price: 900, requirements: [{ requirement: 'K', email: 'a@b.se' }] })
    expect(Object.keys(s).sort()).toEqual(['createdAt', 'fileName', 'personalTraits', 'requirements', 'title'])
    expect(Object.keys(s.requirements[0]).sort()).toEqual(['fulfilled', 'id', 'kind', 'points', 'requirement', 'response'])
  })
})

describe('sammanfattning och visning', () => {
  const spec = normalizeKravspec({
    requirements: [
      { requirement: 'A', kind: 'obligatoriskt', fulfilled: 'ja', response: 'svar' },
      { requirement: 'B', kind: 'meriterande', points: 9, fulfilled: 'ja', response: '' },
      { requirement: 'C', kind: 'meriterande', points: 2.5, fulfilled: 'ej angivet', response: '' },
    ],
  })

  it('räknar per typ och summerar poäng', () => {
    expect(kravspecSummary(spec)).toEqual({ total: 3, obligatoriska: 1, meriterande: 2, maxPoints: 11.5, answered: 1 })
  })

  it('beskriver kravmallen på en rad – utan poäng', () => {
    expect(describeKravspec(spec)).toBe('1 obligatoriskt · 2 mervärdeskrav')
    expect(describeKravspec(null)).toBe('Inga krav')
  })

  it('märker krav med typ – poäng visas aldrig', () => {
    expect(kindLabel(spec.requirements[0])).toBe('Obligatoriskt')
    expect(kindLabel(spec.requirements[1])).toBe('Mervärde')
    expect(kindLabel(null)).toBe('')
  })

  it('poängen finns kvar i datan och går till prompten (för prioritering)', () => {
    expect(spec.requirements[1].points).toBe(9)
    expect(kravspecForPrompt(spec)[1].poäng).toBe(9)
  })

  it('hasKravspec kräver minst ett krav', () => {
    expect(hasKravspec({ kravspec: spec })).toBe(true)
    expect(hasKravspec({ kravspec: { requirements: [] } })).toBe(false)
    expect(hasKravspec({ kravspec: null })).toBe(false)
    expect(hasKravspec({})).toBe(false)
  })

  it('findKrav slår upp på ref och tål saknade värden', () => {
    expect(findKrav(spec, 'k2').requirement).toBe('B')
    expect(findKrav(spec, 'k99')).toBeNull()
    expect(findKrav(null, 'k1')).toBeNull()
    expect(findKrav(spec, undefined)).toBeNull()
  })

  it('prompten får krav, typ, poäng och svaret – inget annat', () => {
    expect(kravspecForPrompt(spec)).toEqual([
      { ref: 'k1', krav: 'A', typ: 'obligatoriskt', 'svar i kravmallen': 'svar' },
      { ref: 'k2', krav: 'B', typ: 'meriterande', poäng: 9, 'svar i kravmallen': 'ja' },
      { ref: 'k3', krav: 'C', typ: 'meriterande', poäng: 2.5, 'svar i kravmallen': 'ej ifyllt' },
    ])
    expect(kravspecForPrompt(null)).toEqual([])
  })
})

describe('intervjutyp', () => {
  it('saknat eller okänt värde är alltid den vanliga intervjun', () => {
    expect(normalizeTrack(undefined)).toBe(TRACKS.GENERAL)
    expect(normalizeTrack('technical')).toBe(TRACKS.GENERAL)
    expect(normalizeTrack('teknisk')).toBe(TRACKS.TECHNICAL)
  })

  it('bara fokus "Teknisk" ger det tekniska spåret – alla andra fokus är som förut', () => {
    expect(TECH_FOCUS).toBe('Teknisk')
    expect(trackForFocus('Teknisk')).toBe(TRACKS.TECHNICAL)
    for (const focus of ['Mix', 'Erfarenhet', 'Kompetens', 'Situation', undefined]) {
      expect(trackForFocus(focus)).toBe(TRACKS.GENERAL)
    }
  })
})

describe('normalizeTechQuestions', () => {
  const spec = normalizeKravspec({
    requirements: [
      { requirement: 'Java 11', kind: 'meriterande', points: 9, fulfilled: 'ja', response: '' },
      { requirement: 'React', kind: 'obligatoriskt', fulfilled: 'ja', response: '' },
    ],
  })

  it('kopplar frågan till sitt krav och sätter kategorin i KOD', () => {
    const [q] = normalizeTechQuestions([{ id: 't1', ref: 'k1', question: ' Hur? ', rationale: 'R', category: 'technical' }], spec)
    expect(q).toEqual({
      id: 't1', question: 'Hur?', category: 'kompetens', rationale: 'R',
      ref: 'k1', requirement: 'Java 11', kind: 'meriterande', v: TECH_QUESTIONS_VERSION,
    })
    // Poäng följer aldrig med frågan – de visas inte någonstans.
    expect(q).not.toHaveProperty('points')
  })

  it('okänd ref ger en fråga utan krav – aldrig ett fel', () => {
    const [q] = normalizeTechQuestions([{ ref: 'k9', question: 'Q' }], spec)
expect(q).toMatchObject({ id: 't1', ref: '', requirement: '', kind: '', category: 'kompetens' })
  })

  it('frågor av äldre utformning räknas som saknade och skapas om', () => {
    const fresh = normalizeTechQuestions([{ ref: 'k1', question: 'Q' }], spec)
    expect(currentTechQuestions(fresh)).toBe(fresh)
    expect(currentTechQuestions([{ question: 'Gammal detaljfråga', ref: 'k1' }])).toEqual([])
    expect(currentTechQuestions([...fresh, { question: 'Gammal' }])).toEqual([])
    expect(currentTechQuestions(undefined)).toEqual([])
  })

  it('kastar tomma frågor och tål skräp', () => {
    expect(normalizeTechQuestions([{ question: '' }, null, { question: 'Q' }], spec)).toHaveLength(1)
    expect(normalizeTechQuestions('x', spec)).toEqual([])
  })
})

describe('filer', () => {
  it('känner igen Excel, PDF och Word – på ändelse eller MIME-typ', () => {
    expect(getSpecFileType({ name: 'Krav.XLSX' })).toBe('xlsx')
    expect(getSpecFileType({ name: 'krav.xlsm' })).toBe('xlsx')
    expect(getSpecFileType({ name: 'krav.pdf' })).toBe('pdf')
    expect(getSpecFileType({ name: 'krav.docx' })).toBe('docx')
    expect(getSpecFileType({ name: 'x', type: 'application/pdf' })).toBe('pdf')
    expect(getSpecFileType({ name: 'krav.txt' })).toBeNull()
  })

  it('förklarar vad man gör med en gammal .xls', () => {
    expect(validateSpecFile({ name: 'krav.xls', size: 10 })).toMatch(/Spara filen som \.xlsx/)
  })

  it('nekar fel format och för stora filer, godkänner resten', () => {
    expect(validateSpecFile(null)).toBe('Välj en fil.')
    expect(validateSpecFile({ name: 'krav.png', size: 10 })).toMatch(/Otillåtet filformat/)
    expect(validateSpecFile({ name: 'krav.pdf', size: 30 * 1024 * 1024 })).toMatch(/för stor/)
    expect(validateSpecFile({ name: 'krav.xlsx', size: 1000 })).toBeNull()
  })
})

describe('attachKravspecToJob', () => {
  const file = { name: 'krav.xlsx', size: 100 }
  const spec = normalizeKravspec({ requirements: [{ requirement: 'K', kind: 'obligatoriskt', fulfilled: 'ja', response: '' }] })
  const job = { docId: 'j1', rawJobText: 'Annons', companyInfo: 'Info', summary: 'S', sections: [{ heading: 'H' }], quickFacts: { kund: 'X' } }
  const cv = { id: 'cv1', competencies: [{ title: 'Java' }] }

  function deps(overrides = {}) {
    return {
      extractSpec: vi.fn(async () => spec),
      analyze: vi.fn(async () => ({ requirements: [{ requirement: 'K', ref: 'k1' }], summary: 'Ny' })),
      generateTech: vi.fn(async () => [{ question: 'T' }]),
      save: vi.fn(async () => {}),
      ...overrides,
    }
  }

  it('med CV: analyserar mot kravmallen, skapar tekniska frågor och sparar i EN skrivning', async () => {
    const d = deps()
    const phases = []
    const update = await attachKravspecToJob({ job, cv, file, ...d, onPhase: (p) => phases.push(p) })
    expect(phases).toEqual(['spec', 'job', 'save', 'done'])
    expect(d.analyze).toHaveBeenCalledWith('Annons', 'Info', cv.competencies, spec)
    expect(d.generateTech).toHaveBeenCalledWith(spec, job, cv.competencies)
    expect(d.save).toHaveBeenCalledTimes(1)
    expect(d.save).toHaveBeenCalledWith('j1', update)
    expect(update).toMatchObject({
      kravspec: spec, questionsTech: [{ question: 'T' }], questionsTechEn: [],
      requirements: [{ requirement: 'K', ref: 'k1' }], summary: 'Ny',
      sections: [{ heading: 'H' }], quickFacts: { kund: 'X' },
    })
  })

  it('rör aldrig de vanliga intervjufrågorna', async () => {
    const update = await attachKravspecToJob({ job, cv, file, ...deps() })
    expect(update).not.toHaveProperty('questions')
    expect(update).not.toHaveProperty('questionsEn')
  })

  it('utan CV: sparar bara kravmallen – analysen görs när ett CV kopplas', async () => {
    const d = deps()
    const update = await attachKravspecToJob({ job, cv: null, file, ...d })
    expect(d.analyze).not.toHaveBeenCalled()
    expect(d.generateTech).not.toHaveBeenCalled()
    expect(update).toEqual({ kravspec: spec, questionsTech: [], questionsTechEn: [] })
  })

  it('misslyckade tekniska frågor stoppar inte – de skapas senare', async () => {
    const d = deps({ generateTech: vi.fn(async () => { throw new Error('nere') }) })
    const update = await attachKravspecToJob({ job, cv, file, ...d })
    expect(update.questionsTech).toEqual([])
    expect(d.save).toHaveBeenCalledTimes(1)
  })

  it('misslyckad analys sparar INGENTING – kravmall och analys kan inte hamna i otakt', async () => {
    const d = deps({ analyze: vi.fn(async () => { throw new Error('Claude nere') }) })
    await expect(attachKravspecToJob({ job, cv, file, ...d })).rejects.toThrow('Claude nere')
    expect(d.save).not.toHaveBeenCalled()
  })

  it('en kravmall utan krav sparas inte', async () => {
    const d = deps({ extractSpec: vi.fn(async () => normalizeKravspec({ requirements: [] })) })
    await expect(attachKravspecToJob({ job, cv, file, ...d })).rejects.toThrow(/inga krav/)
    expect(d.save).not.toHaveBeenCalled()
  })

  it('fel filformat stoppas innan något anrop görs', async () => {
    const d = deps()
    await expect(attachKravspecToJob({ job, cv, file: { name: 'krav.png', size: 1 }, ...d })).rejects.toThrow(/Otillåtet/)
    expect(d.extractSpec).not.toHaveBeenCalled()
  })

  it('borttagning nollställer kravmallen och de tekniska frågorna', () => {
    expect(buildKravspecRemoval()).toEqual({ kravspec: null, questionsTech: [], questionsTechEn: [] })
  })
})
