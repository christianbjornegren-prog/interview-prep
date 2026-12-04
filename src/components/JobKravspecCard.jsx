import { useMemo, useRef, useState } from 'react'
import { analyzeJobPosting, extractRequirementSpec, generateTechnicalQuestions } from '../lib/claude'
import {
  attachKravspecToJob,
  buildKravspecRemoval,
  describeKravspec,
  hasKravspec,
  validateSpecFile,
} from '../lib/kravspec'
import { buildAttachSpecSteps } from '../lib/progressSteps'
import { useProgressSteps } from '../lib/useProgressSteps'

/**
 * Kravmallen för ETT uppdrag: ladda upp, byt eller ta bort.
 *
 * Kravmallen är den formella kravlistan som anbudet utvärderas mot. Med den
 * utgår kravanalysen från kravmallens krav, och fokus "Teknisk" låses upp i
 * intervjukonfigurationen (tekniskt inriktade frågor utifrån kraven).
 *
 * Både konsulten och säljaren får hantera den – det är oftast säljaren som
 * har fyllt i mallen. Originalfilen sparas aldrig; bara kraven och svaren.
 *
 * @param {object} job        – uppdraget ({ docId, kravspec, rawJobText, ... })
 * @param {object|null} cv    – uppdragets kopplade CV (null = inget kopplat)
 * @param {object} store      – CV-lagret (saveJob)
 */
export default function JobKravspecCard({ job, cv, store }) {
  const exists = hasKravspec(job)
  const steps = useMemo(() => buildAttachSpecSteps({ hasCv: !!cv }), [cv])
  const progress = useProgressSteps(steps)
  const [working, setWorking] = useState(null) // filnamn som läses just nu
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState('')
  const inputRef = useRef(null)

  async function handleFile(file) {
    if (!file) return
    const invalid = validateSpecFile(file)
    if (invalid) {
      setError(invalid)
      return
    }
    setError('')
    setConfirmRemove(false)
    setWorking(file.name)
    try {
      await attachKravspecToJob({
        job,
        cv,
        file,
        extractSpec: (f) => extractRequirementSpec(f),
        analyze: (text, info, comps, kravspec) => analyzeJobPosting(text, info, comps, undefined, { kravspec }),
        generateTech: async (kravspec, j, comps) =>
          (await generateTechnicalQuestions({
            kravspec,
            jobText: j.rawJobText ?? '',
            jobTitle: j.jobTitle ?? '',
            company: j.company ?? '',
            competencies: comps,
          })).questions,
        save: (jobId, update) => store.saveJob(jobId, update),
        onPhase: progress.enterPhase,
      })
    } catch (err) {
      console.error('Kunde inte läsa kravmallen:', err)
      setError(`Kravmallen kunde inte läggas till: ${err?.message ?? 'okänt fel.'} Uppdraget är oförändrat.`)
    } finally {
      setWorking(null)
      progress.reset()
    }
  }

  async function handleRemove() {
    setRemoving(true)
    setError('')
    try {
      await store.saveJob(job.docId, buildKravspecRemoval())
      setConfirmRemove(false)
    } catch (err) {
      console.error('Kunde inte ta bort kravmallen:', err)
      setError('Kravmallen kunde inte tas bort. Försök igen.')
    } finally {
      setRemoving(false)
    }
  }

  return (
    <div
      className="rounded-xl border p-4 space-y-3"
      style={{ backgroundColor: 'var(--color-background-primary)', borderColor: 'var(--color-border-default)' }}
    >
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold uppercase tracking-widest" style={{ color: 'var(--color-accent-purple)' }}>
            Kravmall
          </p>
          {exists ? (
            <p className="text-sm text-text-primary mt-1 break-words">
              {job.kravspec.fileName || 'Kravmall'}
              <span style={{ color: 'var(--color-text-secondary)' }}> · {describeKravspec(job.kravspec)}</span>
            </p>
          ) : (
            <>
              <p className="text-sm text-text-primary mt-1">Ingen kravmall uppladdad</p>
              <p className="text-sm mt-1 max-w-xl" style={{ color: 'var(--color-text-secondary)' }}>
                Har uppdraget en kravmall eller kravspecifikation? Ladda upp den, så utgår förberedelsen
                från de formella kraven och du kan välja fokus Teknisk i intervjuträningen.
              </p>
            </>
          )}
        </div>

        {!working && (
          <div className="flex items-center gap-2 flex-wrap shrink-0 max-sm:w-full">
            <input
              ref={inputRef}
              type="file"
              accept=".xlsx,.xlsm,.pdf,.docx"
              className="hidden"
              onChange={(e) => { handleFile(e.target.files?.[0]); e.target.value = '' }}
            />
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-colors max-sm:flex-1 max-sm:justify-center max-sm:min-h-11 max-sm:whitespace-nowrap"
              style={{ backgroundColor: 'transparent', border: '1px solid var(--color-border-strong)', color: 'var(--color-text-primary)' }}
              onMouseOver={(e) => { e.currentTarget.style.borderColor = 'var(--color-action-secondary-border)'; e.currentTarget.style.color = 'var(--color-link-text-hover)' }}
              onMouseOut={(e) => { e.currentTarget.style.borderColor = 'var(--color-border-strong)'; e.currentTarget.style.color = 'var(--color-text-primary)' }}
            >
              <UploadIcon />
              {exists ? 'Byt kravmall' : 'Ladda upp kravmall'}
            </button>
            {exists && (
              <button
                type="button"
                onClick={() => setConfirmRemove(true)}
                className="text-sm transition-colors tap-target px-2"
                style={{ color: 'var(--color-text-secondary)' }}
                onMouseOver={(e) => (e.currentTarget.style.color = 'var(--color-feedback-error)')}
                onMouseOut={(e) => (e.currentTarget.style.color = 'var(--color-text-secondary)')}
              >
                Ta bort
              </button>
            )}
          </div>
        )}
      </div>

      {confirmRemove && !working && (
        <div className="rounded-lg border p-3 space-y-2" style={{ backgroundColor: 'var(--color-background-tertiary)', borderColor: 'var(--color-border-default)' }}>
          <p className="text-sm text-text-primary">Ta bort kravmallen från uppdraget?</p>
          <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
            De tekniska frågorna försvinner. Tidigare träningar och feedback finns kvar.
          </p>
          <div className="flex gap-2">
            <button
              onClick={() => setConfirmRemove(false)}
              className="px-3 py-1.5 rounded-lg text-xs font-medium max-sm:min-h-11 max-sm:px-4 max-sm:text-sm"
              style={{ backgroundColor: 'var(--color-background-primary)', color: 'var(--color-text-primary)' }}
            >
              Avbryt
            </button>
            <button
              onClick={handleRemove}
              disabled={removing}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-50 max-sm:min-h-11 max-sm:px-4 max-sm:text-sm"
              style={{ backgroundColor: 'transparent', border: '1px solid var(--color-action-secondary-border)', color: 'var(--color-action-secondary-text)' }}
            >
              {removing ? 'Tar bort...' : 'Ta bort kravmall'}
            </button>
          </div>
        </div>
      )}

      {working && <SpecProgress steps={steps} index={progress.index} fileName={working} />}

      {error && !working && (
        <p className="text-xs" style={{ color: 'var(--color-feedback-error)' }}>{error}</p>
      )}
    </div>
  )
}

/** Kompakt stegvisning – samma uttryck som vid CV-koppling. */
function SpecProgress({ steps, index, fileName }) {
  const step = steps[Math.min(index, steps.length - 1)]
  const done = index >= steps.length
  return (
    <div className="rounded-lg border p-3 space-y-2" role="status" aria-live="polite"
      style={{ backgroundColor: 'var(--color-background-tertiary)', borderColor: 'var(--color-border-default)' }}>
      <div className="flex items-center gap-3">
        <span
          className="inline-block shrink-0 animate-spin rounded-full"
          style={{ width: 16, height: 16, border: '2px solid var(--color-accent-purple)', borderTopColor: 'transparent' }}
          aria-hidden="true"
        />
        <div className="min-w-0">
          <p className="text-sm text-text-primary break-words">
            {done ? 'Klart!' : step.label}
            <span style={{ color: 'var(--color-text-secondary)' }}> · {fileName}</span>
          </p>
          {!done && <p className="text-xs mt-0.5" style={{ color: 'var(--color-text-secondary)' }}>{step.subtext}</p>}
        </div>
      </div>
      <div className="flex gap-1" aria-hidden="true">
        {steps.map((s, i) => (
          <span
            key={s.label}
            className="h-1 flex-1 rounded-full transition-colors"
            style={{ backgroundColor: i < index || done ? 'var(--color-feedback-success)' : i === index ? 'var(--color-accent-purple)' : 'var(--color-border-default)' }}
          />
        ))}
      </div>
      <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
        Steg {Math.min(index + 1, steps.length)} av {steps.length} – tar oftast runt en minut, ibland längre.
      </p>
    </div>
  )
}

function UploadIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </svg>
  )
}
