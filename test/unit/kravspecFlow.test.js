/**
 * Kravmallen i flödena: nytt uppdrag, CV-koppling, prompter och stegvisning.
 * Två saker bevisas särskilt:
 *   1. Uppdrag UTAN kravmall beter sig exakt som förut (samma anrop, samma
 *      prompt, samma dokument).
 *   2. Med kravmall hamnar kravmall, kravanalys och tekniska frågor i samma
 *      skrivning, och ett fel lämnar aldrig något halvfärdigt.
 */
import { describe, it, expect, vi } from 'vitest'
import { buildNewJobData, createJobFromPosting } from '../../src/lib/jobCreation.js'
import { buildCvLinkUpdate, linkCvToJob } from '../../src/lib/cvs.js'
import { normalizeKravspec } from '../../src/lib/kravspec.js'
import {
  buildFeedbackConfigNote,
  buildJobAnalysisSystemPrompt,
  buildTechQuestionsSystemPrompt,
} from '../../src/lib/claude.js'
import {
  buildAttachSpecSteps,
  buildJobAnalysisSteps,
  buildJobCreateSteps,
  stepIndexAt,
} from '../../src/lib/progressSteps.js'

const pdf = (name = 'CV.pdf') => ({ name, type: 'application/pdf', size: 1000 })
const xlsx = (name = 'Kravmall.xlsx') => ({ name, size: 1000 })
const SPEC = normalizeKravspec(
  { requirements: [{ requirement: 'Java 11', kind: 'meriterande', points: 9, fulfilled: 'ja', response: 'Svk 2019' }] },
  { fileName: 'Kravmall.xlsx', now: () => 1 }
)
const CV = { id: 'cv1', label: 'CV', competencies: [{ title: 'Java' }] }

function deps(overrides = {}) {
  const calls = []
  return {
    calls,
    extract: vi.fn(async () => { calls.push('extract'); return [{ title: 'Azure' }] }),
    createCv: vi.fn(async (input) => { calls.push('createCv'); return { id: 'cvNew', label: 'CV_Anna', ...input } }),
    extractSpec: vi.fn(async () => { calls.push('extractSpec'); return SPEC }),
    analyze: vi.fn(async () => { calls.push('analyze'); return { jobTitle: 'Roll', questions: [{ q: 1 }], requirements: [{ requirement: 'Java 11', ref: 'k1' }] } }),
    generateTech: vi.fn(async () => { calls.push('generateTech'); return [{ question: 'T1', ref: 'k1' }] }),
    saveJob: vi.fn(async () => { calls.push('saveJob'); return 'docId' }),
    onPhase: vi.fn((p) => calls.push(`phase:${p}`)),
    ...overrides,
  }
}

describe('nytt uppdrag UTAN kravmall – oförändrat', () => {
  it('gör samma anrop som förut och rör inte kravmallsdelarna', async () => {
    const d = deps()
    const res = await createJobFromPosting({ jobText: 'Annons', cv: CV, ...d })
    expect(d.analyze).toHaveBeenCalledWith('Annons', '', CV.competencies)
    expect(d.extractSpec).not.toHaveBeenCalled()
    expect(d.generateTech).not.toHaveBeenCalled()
    expect(d.calls).toEqual(['phase:job', 'analyze', 'phase:save', 'saveJob', 'phase:done'])
    expect(res.jobData).not.toHaveProperty('kravspec')
    expect(res.jobData).not.toHaveProperty('questionsTech')
  })

  it('buildNewJobData ger samma fält som förut', () => {
    const data = buildNewJobData({ jobTitle: 'R' }, { jobText: 'A', now: () => 7 })
    expect(Object.keys(data).sort()).toEqual([
      'company', 'companyInfo', 'competencySnapshot', 'cvId', 'cvLabel', 'id', 'jobTitle',
      'questions', 'quickFacts', 'rawJobText', 'requirements', 'sections', 'summary',
    ])
  })
})

describe('nytt uppdrag MED kravmall', () => {
  it('analysen får kravmallen, tekniska frågor skapas och allt sparas i ett dokument', async () => {
    const d = deps()
    const res = await createJobFromPosting({ jobText: 'Annons', cv: CV, specFile: xlsx(), ...d })
    expect(d.analyze).toHaveBeenCalledWith('Annons', '', CV.competencies, SPEC)
    expect(d.generateTech).toHaveBeenCalledWith(SPEC, CV.competencies)
    expect(d.saveJob).toHaveBeenCalledTimes(1)
    expect(res.jobData).toMatchObject({
      kravspec: SPEC,
      questionsTech: [{ question: 'T1', ref: 'k1' }],
      questions: [{ q: 1 }],
      requirements: [{ requirement: 'Java 11', ref: 'k1' }],
      cvId: 'cv1',
    })
  })

  it('rapporterar fasen "spec" före analysen', async () => {
    const d = deps()
    await createJobFromPosting({ jobText: 'A', cv: CV, specFile: xlsx(), ...d })
    const phases = d.calls.filter((c) => c.startsWith('phase:'))
    expect(phases).toEqual(['phase:spec', 'phase:job', 'phase:save', 'phase:done'])
  })

  it('nytt CV + kravmall: kravmallen tolkas parallellt och analysen går mot det nya CV:t', async () => {
    const d = deps()
    const res = await createJobFromPosting({ jobText: 'A', cvFile: pdf(), specFile: xlsx(), ...d })
    // Kravmallen börjar läsas direkt – före CV-tolkningen är klar.
    expect(d.calls.indexOf('extractSpec')).toBeLessThan(d.calls.indexOf('createCv'))
    expect(d.analyze).toHaveBeenCalledWith('A', '', [{ title: 'Azure' }], SPEC)
    expect(res.jobData.cvId).toBe('cvNew')
  })

  it('utan CV sparas kravmallen, men inga tekniska frågor skapas än', async () => {
    const d = deps()
    const res = await createJobFromPosting({ jobText: 'A', specFile: xlsx(), ...d })
    expect(d.generateTech).not.toHaveBeenCalled()
    expect(res.jobData.kravspec).toBe(SPEC)
    expect(res.jobData.questionsTech).toEqual([])
  })

  it('misslyckade tekniska frågor stoppar inte uppdraget', async () => {
    const d = deps({ generateTech: vi.fn(async () => { throw new Error('nere') }) })
    const res = await createJobFromPosting({ jobText: 'A', cv: CV, specFile: xlsx(), ...d })
    expect(res.jobData.kravspec).toBe(SPEC)
    expect(res.jobData.questionsTech).toEqual([])
    expect(d.saveJob).toHaveBeenCalledTimes(1)
  })

  it('en kravmall som inte går att läsa avbryter – uppdraget sparas inte utan den', async () => {
    const d = deps({ extractSpec: vi.fn(async () => { throw new Error('trasig fil') }) })
    await expect(createJobFromPosting({ jobText: 'A', cv: CV, specFile: xlsx(), ...d }))
      .rejects.toThrow('Kravmallen kunde inte läsas: trasig fil')
    expect(d.analyze).not.toHaveBeenCalled()
    expect(d.saveJob).not.toHaveBeenCalled()
  })

  it('går kravmallen inte att läsa efter att ett nytt CV sparats följer CV:t med felet', async () => {
    const d = deps({ extractSpec: vi.fn(async () => { throw new Error('trasig fil') }) })
    const err = await createJobFromPosting({ jobText: 'A', cvFile: pdf(), specFile: xlsx(), ...d }).catch((e) => e)
    expect(err.savedCv).toMatchObject({ id: 'cvNew' })
  })

  it('fel filformat stoppas innan något anrop görs', async () => {
    const d = deps()
    await expect(createJobFromPosting({ jobText: 'A', cv: CV, specFile: { name: 'krav.png', size: 1 }, ...d }))
      .rejects.toThrow(/Otillåtet filformat/)
    expect(d.extractSpec).not.toHaveBeenCalled()
    expect(d.analyze).not.toHaveBeenCalled()
  })
})

describe('koppla/byta CV', () => {
  const job = { docId: 'j1', rawJobText: 'Annons', companyInfo: 'Info' }

  it('utan kravmall: samma anrop som förut', async () => {
    const analyze = vi.fn(async () => ({}))
    await linkCvToJob({ job, cv: CV, analyze, save: async () => {} })
    expect(analyze).toHaveBeenCalledWith('Annons', 'Info', CV.competencies)
  })

  it('med kravmall: analysen utgår från den', async () => {
    const analyze = vi.fn(async () => ({}))
    await linkCvToJob({ job: { ...job, kravspec: SPEC }, cv: CV, analyze, save: async () => {} })
    expect(analyze).toHaveBeenCalledWith('Annons', 'Info', CV.competencies, SPEC)
  })

  it('tekniska frågor nollställs (skapas om mot det nya CV:t) – kravmallen rörs inte', () => {
    const update = buildCvLinkUpdate(CV, {}, { kravspec: SPEC, questionsTech: [{ question: 'T' }] })
    expect(update.questionsTech).toEqual([])
    expect(update.questionsTechEn).toEqual([])
    expect(update).not.toHaveProperty('kravspec')
  })
})

describe('prompter', () => {
  it('utan kravmall är analysprompten ordagrant grundprompten', () => {
    const base = buildJobAnalysisSystemPrompt()
    expect(buildJobAnalysisSystemPrompt({ hasKravspec: false })).toBe(base)
    expect(base).not.toContain('KRAVMALL')
    expect(base).not.toContain('"ref"')
  })

  it('med kravmall läggs reglerna till EFTER grundprompten', () => {
    const base = buildJobAnalysisSystemPrompt()
    const withSpec = buildJobAnalysisSystemPrompt({ hasKravspec: true })
    expect(withSpec.startsWith(base)).toBe(true)
    expect(withSpec).toContain('KRAVMALL')
    // Ärlig matchning mot CV:t – inte mot vad anbudet påstår.
    expect(withSpec).toContain('INTE mot svaret i kravmallen')
  })

  it.each(['sv', 'en'])('tekniska frågor (%s): pekar på kravet med ref och uppfinner ingen kategori', (lang) => {
    const prompt = buildTechQuestionsSystemPrompt(lang)
    expect(prompt).toContain('"ref"')
    expect(prompt).not.toContain('"category"')
    expect(prompt).toContain('LÄSES UPP')
    // Samma nivå som de vanliga frågorna – inte detaljfördjupning.
    expect(prompt).toContain('som en vanlig intervjufråga')
    expect(prompt).toContain('Fråga INTE om enskilda implementationsdetaljer')
    expect(prompt).toContain('Nämn aldrig poäng')
  })

  it('tekniska frågor följer intervjuspråket', () => {
    expect(buildTechQuestionsSystemPrompt('sv')).toContain('på SVENSKA')
    expect(buildTechQuestionsSystemPrompt('en')).toContain('på ENGELSKA')
    expect(buildTechQuestionsSystemPrompt(undefined)).toBe(buildTechQuestionsSystemPrompt('sv'))
  })

  it('feedbacknoten är oförändrad för en övergripande intervju', () => {
    const config = { focus: 'Mix', difficulty: 'Standard', language: 'sv' }
    expect(buildFeedbackConfigNote({ ...config, track: 'allmän' })).toBe(buildFeedbackConfigNote(config))
    expect(buildFeedbackConfigNote(config)).not.toContain('TEKNISKT')
  })

  it('en teknisk intervju bedöms på konkret teknisk erfarenhet, i båda språken', () => {
    expect(buildFeedbackConfigNote({ track: 'teknisk', language: 'sv' })).toContain('TEKNISKT inriktad')
    const en = buildFeedbackConfigNote({ track: 'teknisk', language: 'en' })
    expect(en).toContain('TEKNISKT inriktad')
    expect(en).toContain('ENGELSKA')
  })
})

describe('stegvisning', () => {
  it('utan kravmall är stegen oförändrade', () => {
    expect(buildJobAnalysisSteps({ hasCv: true }).map((s) => s.label)).toEqual([
      'Läser uppdraget', 'Matchar krav mot CV:t', 'Skapar intervjufrågor', 'Sammanställer förberedelsen', 'Sparar uppdraget',
    ])
    expect(buildJobCreateSteps({ hasCv: true })).toEqual(buildJobAnalysisSteps({ hasCv: true }))
  })

  it('med kravmall läggs "Läser kravmallen" först och tekniska frågor in i analysen', () => {
    expect(buildJobCreateSteps({ hasCv: true, hasSpec: true }).map((s) => s.label)).toEqual([
      'Läser kravmallen', 'Läser uppdraget', 'Matchar kravmallen mot CV:t', 'Skapar intervjufrågor',
      'Skapar tekniska frågor', 'Sammanställer förberedelsen', 'Sparar uppdraget',
    ])
  })

  it('utan CV utlovas inga tekniska frågor', () => {
    const labels = buildJobCreateSteps({ hasSpec: true }).map((s) => s.label)
    expect(labels).not.toContain('Skapar tekniska frågor')
    expect(labels).toContain('Analyserar kravmallen')
  })

  it('lägga till kravmall på ett befintligt uppdrag: de vanliga frågorna görs inte om', () => {
    const withCv = buildAttachSpecSteps({ hasCv: true }).map((s) => s.label)
    expect(withCv[0]).toBe('Läser kravmallen')
    expect(withCv).not.toContain('Skapar intervjufrågor')
    expect(withCv).toContain('Skapar tekniska frågor')
    expect(buildAttachSpecSteps({ hasCv: false }).map((s) => s.label)).toEqual(['Läser kravmallen', 'Sparar kravmallen'])
  })

  it('fasen "spec" visar kravmallssteget och springer aldrig förbi det', () => {
    const steps = buildJobCreateSteps({ hasCv: true, hasSpec: true })
    expect(stepIndexAt(steps, 'spec', 0)).toBe(0)
    expect(stepIndexAt(steps, 'spec', 999999)).toBe(0)
    expect(stepIndexAt(steps, 'job', 0)).toBe(1)
  })
})
