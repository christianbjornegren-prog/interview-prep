import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { db, auth, collection, addDoc, serverTimestamp, Timestamp, doc, updateDoc, arrayUnion } from '../lib/firebase'
import { analyzeJobPosting, extractCompetencies, extractRequirementSpec, generateTechnicalQuestions } from '../lib/claude'
import { validateSpecFile } from '../lib/kravspec'
import { createPendingCvStore, createUserCvStore } from '../lib/cvStore'
import { cvDisplayName, describeCvError, findCv, toMillis } from '../lib/cvs'
import { useCvs } from '../lib/useCvs'
import { createJobFromPosting, getCvFileType, validateCvFile } from '../lib/jobCreation'
import { buildJobCreateSteps } from '../lib/progressSteps'
import { useProgressSteps } from '../lib/useProgressSteps'
import StepIndicator from '../components/StepIndicator'

// Valet i CV-listan som betyder "det nya CV:t jag just valt som fil".
const NEW_CV = '__new__'

export default function JobCreate() {
  const navigate = useNavigate()
  const location = useLocation()
  const targetUid = location.state?.targetUid ?? null
  const targetName = location.state?.targetName ?? null
  const pendingEmail = location.state?.pendingEmail ?? null
  const pendingName = location.state?.pendingName ?? null
  const ownerName = targetName ?? pendingName
  const [jobText, setJobText] = useState('')
  const [companyInfo, setCompanyInfo] = useState('')
  const [status, setStatus] = useState('idle') // idle | loading | error
  const [errorMsg, setErrorMsg] = useState('')

  // Uppdraget styr vilket CV som gäller. Det kan väljas här – befintligt
  // eller ett nytt som laddas upp i samma svep – eller kopplas efteråt.
  const ownerUid = targetUid ?? auth.currentUser.uid
  const store = useMemo(
    () => (pendingEmail ? createPendingCvStore(pendingEmail) : createUserCvStore(ownerUid)),
    [pendingEmail, ownerUid]
  )
  const { cvs, loading: loadingCvs, reload: reloadCvs } = useCvs(store)
  const [selectedCvId, setSelectedCvId] = useState('')
  const [cvTouched, setCvTouched] = useState(false)
  const [cvFile, setCvFile] = useState(null)
  const [fileError, setFileError] = useState('')
  const fileInputRef = useRef(null)

  // Kravmall (valfri): den formella kravlistan för uppdraget. Med den utgår
  // kravanalysen från kravmallens krav och tekniska frågor skapas.
  const [specFile, setSpecFile] = useState(null)
  const [specError, setSpecError] = useState('')
  const [specDragOver, setSpecDragOver] = useState(false)
  const specInputRef = useRef(null)

  function handleSpecPicked(file) {
    if (!file) return
    const invalid = validateSpecFile(file)
    if (invalid) {
      setSpecError(invalid)
      return
    }
    setSpecError('')
    setSpecFile(file)
  }

  // Finns exakt ett CV är det nästan alltid det som avses – förvälj det.
  // Med flera CV:n väljer man aktivt.
  useEffect(() => {
    if (!cvTouched && cvs.length === 1) setSelectedCvId(cvs[0].id)
  }, [cvs, cvTouched])

  // Stegen bestäms när analysen startar (med/utan nytt CV) och ligger fast.
  const [steps, setSteps] = useState(() => buildJobCreateSteps())
  const progress = useProgressSteps(steps)

  function handleFilePicked(file) {
    if (!file) return
    const invalid = validateCvFile(file)
    if (invalid) {
      setFileError(invalid)
      return
    }
    setFileError('')
    setCvFile(file)
    setSelectedCvId(NEW_CV)
    setCvTouched(true)
  }

  function removeNewCv() {
    setCvFile(null)
    setSelectedCvId('')
  }

  async function handleAnalyze() {
    if (!jobText.trim()) {
      setStatus('error')
      setErrorMsg('Klistra in jobbannonsen först.')
      return
    }

    const useNewFile = selectedCvId === NEW_CV && cvFile
    const existingCv = useNewFile ? null : findCv(cvs, selectedCvId)
    setSteps(buildJobCreateSteps({ uploadCv: !!useNewFile, hasCv: !!existingCv, hasSpec: !!specFile }))
    setStatus('loading')
    setErrorMsg('')

    try {
      const { saved } = await createJobFromPosting({
        jobText,
        companyInfo,
        cv: existingCv,
        cvFile: useNewFile ? cvFile : null,
        specFile,
        extract: (file) => extractCompetencies(file, getCvFileType(file)),
        createCv: (input) => store.create(input),
        extractSpec: (file) => extractRequirementSpec(file),
        analyze: (text, info, comps, kravspec) =>
          analyzeJobPosting(text, info, comps, undefined, { kravspec }),
        generateTech: async (kravspec, comps) =>
          (await generateTechnicalQuestions({ kravspec, jobText, competencies: comps })).questions,
        saveJob: async (jobData) => {
          if (pendingEmail) {
            // serverTimestamp() is a sentinel that can't live inside an array, so
            // stamp pending jobs with a concrete Timestamp for consistent sorting.
            // (Migration to users/{uid}/jobs re-stamps createdAt server-side.)
            await updateDoc(doc(db, 'pendingProfiles', pendingEmail), {
              jobs: arrayUnion({ ...jobData, createdAt: Timestamp.now() }),
            })
            return null
          }
          const ref = await addDoc(collection(db, 'users', ownerUid, 'jobs'), {
            ...jobData,
            createdAt: serverTimestamp(),
          })
          return ref.id
        },
        onPhase: progress.enterPhase,
      })

      // Visa "allt klart" en kort stund innan vi går vidare.
      await new Promise((r) => setTimeout(r, 800))
      navigate(
        pendingEmail
          ? `/konsulter/pending/${encodeURIComponent(pendingEmail)}`
          : targetUid
          ? `/konsulter/${targetUid}`
          : `/jobb/${saved}`
      )
    } catch (err) {
      console.error(err)
      // CV:t hann sparas innan något gick fel – välj det, så laddas samma
      // fil inte upp och tolkas en gång till vid nästa försök.
      if (err.savedCv) {
        await reloadCvs()
        setCvFile(null)
        setSelectedCvId(err.savedCv.id)
      }
      progress.reset()
      setStatus('error')
      setErrorMsg(
        (err.savedCv ? `CV:t "${cvDisplayName(err.savedCv)}" är sparat, men uppdraget kunde inte analyseras: ` : '') +
        describeCvError(err)
      )
    }
  }

  const isLoading = status === 'loading'
  const hasNewFile = selectedCvId === NEW_CV && cvFile

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="flex items-center justify-between max-sm:flex-col-reverse max-sm:items-start max-sm:gap-1">
        <div>
          <h1 className="text-2xl font-medium text-text-primary tracking-tight">Nytt uppdrag</h1>
          <p className="mt-1 text-sm" style={{ color: 'var(--color-text-secondary)' }}>
            {ownerName
              ? `Klistra in en jobbannons för ${ownerName}.`
              : 'Klistra in en jobbannons och välj vilket CV som gäller – AI:n analyserar krav och matchning mot just det CV:t.'}
          </p>
        </div>
        {!isLoading && (
          <button
            onClick={() =>
              navigate(
                pendingEmail
                  ? `/konsulter/pending/${encodeURIComponent(pendingEmail)}`
                  : targetUid
                  ? `/konsulter/${targetUid}`
                  : '/'
              )
            }
            className="text-sm transition-colors shrink-0 tap-target"
            style={{ color: 'var(--color-text-secondary)' }}
            onMouseOver={(e) => (e.currentTarget.style.color = 'var(--color-text-primary)')}
            onMouseOut={(e) => (e.currentTarget.style.color = 'var(--color-text-secondary)')}
          >
            ← Tillbaka
          </button>
        )}
      </div>

      {isLoading ? (
        <div className="space-y-3">
          <StepIndicator steps={steps} currentStep={progress.index} />
          <p className="text-xs text-center" style={{ color: 'var(--color-text-secondary)' }}>
            {steps.length > 7
              ? 'CV och uppdrag analyseras i samma svep – det tar oftast 1–2 minuter, ibland längre.'
              : 'Det tar oftast runt en minut, ibland längre.'}{' '}
            Stäng inte fliken.
          </p>
        </div>
      ) : (
        <>
          <div className="space-y-2">
            <label
              className="text-xs font-semibold uppercase tracking-wider"
              style={{ color: 'var(--color-accent-purple)' }}
            >
              Klistra in jobbannonsen
            </label>
            <textarea
              value={jobText}
              onChange={(e) => setJobText(e.target.value)}
              placeholder="Klistra in hela jobbannonsen här – titel, beskrivning, krav och meriter."
              rows={12}
              className="w-full rounded-lg border p-4 text-sm text-input-text placeholder:text-input-placeholder focus:outline-none focus:border-focus-ring"
              style={{ backgroundColor: 'var(--color-input-background)', borderColor: 'var(--color-input-border)', resize: 'vertical' }}
            />
          </div>

          <div className="space-y-2">
            <p
              className="text-xs font-semibold uppercase tracking-wider"
              style={{ color: 'var(--color-accent-purple)' }}
            >
              Kravmall{' '}
              <span className="lowercase" style={{ color: 'var(--color-text-secondary)' }}>– valfritt</span>
            </p>
            <input
              ref={specInputRef}
              type="file"
              accept=".xlsx,.xlsm,.pdf,.docx"
              className="hidden"
              onChange={(e) => { handleSpecPicked(e.target.files?.[0]); e.target.value = '' }}
            />
            {specFile ? (
              <div
                className="flex items-center justify-between gap-3 rounded-lg border px-4 py-3"
                style={{ backgroundColor: 'var(--color-action-secondary-background-hover)', borderColor: 'var(--color-action-secondary-border)' }}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <FileIcon />
                  <div className="min-w-0">
                    <p className="text-sm text-text-primary truncate">{specFile.name}</p>
                    <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                      Kraven läses in när du klickar Analysera. Filen sparas inte – bara kraven och svaren.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSpecFile(null)}
                  className="text-xs shrink-0 transition-colors tap-target max-sm:px-1"
                  style={{ color: 'var(--color-text-secondary)' }}
                  onMouseOver={(e) => (e.currentTarget.style.color = 'var(--color-feedback-error)')}
                  onMouseOut={(e) => (e.currentTarget.style.color = 'var(--color-text-secondary)')}
                >
                  Ta bort
                </button>
              </div>
            ) : (
              // Samma uppställning som CV-raden ovanför: ett fält till vänster
              // (här en släppyta – klicka eller dra dit filen) och samma
              // uppladdningsknapp till höger.
              <div className="flex gap-2 flex-wrap sm:flex-nowrap">
                <button
                  type="button"
                  onClick={() => specInputRef.current?.click()}
                  onDragOver={(e) => { e.preventDefault(); setSpecDragOver(true) }}
                  onDragLeave={() => setSpecDragOver(false)}
                  onDrop={(e) => { e.preventDefault(); setSpecDragOver(false); handleSpecPicked(e.dataTransfer.files?.[0]) }}
                  className="flex-1 min-w-0 flex items-center gap-3 rounded-lg px-4 py-3 text-left transition-colors max-sm:basis-full"
                  style={{
                    backgroundColor: specDragOver ? 'var(--color-action-secondary-background-hover)' : 'var(--color-input-background)',
                    border: `1px dashed ${specDragOver ? 'var(--color-action-secondary-border)' : 'var(--color-input-border)'}`,
                  }}
                >
                  <FileIcon muted={!specDragOver} />
                  <span className="min-w-0">
                    <span className="block text-sm truncate" style={{ color: 'var(--color-input-placeholder)' }}>
                      {specDragOver ? 'Släpp filen här' : 'Ingen kravmall vald'}
                    </span>
                    <span className="block text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                      Excel, PDF eller Word – gärna ifylld
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => specInputRef.current?.click()}
                  className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-lg text-sm font-semibold transition-colors shrink-0 max-sm:w-full"
                  style={{ backgroundColor: 'var(--color-action-secondary-background)', border: '1px solid var(--color-action-secondary-border)', color: 'var(--color-action-secondary-text)' }}
                  onMouseOver={(e) => (e.currentTarget.style.color = 'var(--color-link-text-hover)')}
                  onMouseOut={(e) => (e.currentTarget.style.color = 'var(--color-action-secondary-text)')}
                >
                  <UploadIcon />
                  Ladda upp kravmall
                </button>
              </div>
            )}
            {specError && <p className="text-xs" style={{ color: 'var(--color-feedback-error)' }}>{specError}</p>}
            {!specFile && (
              <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                Med kravmall utgår förberedelsen från de formella kraven och du kan träna med fokus Teknisk.
                Den kan också läggas till senare.
              </p>
            )}
          </div>

          <div className="space-y-2">
            <label
              className="text-xs font-semibold uppercase tracking-wider"
              style={{ color: 'var(--color-accent-purple)' }}
            >
              Om företaget{' '}
              <span className="lowercase" style={{ color: 'var(--color-text-secondary)' }}>– valfritt</span>
            </label>
            <textarea
              value={companyInfo}
              onChange={(e) => setCompanyInfo(e.target.value)}
              placeholder="Fritext om bolaget – bransch, storlek, kultur, utmaningar du vet om."
              rows={4}
              className="w-full rounded-lg border p-4 text-sm text-input-text placeholder:text-input-placeholder focus:outline-none focus:border-focus-ring"
              style={{ backgroundColor: 'var(--color-input-background)', borderColor: 'var(--color-input-border)', resize: 'vertical' }}
            />
          </div>

          <div className="space-y-2">
            <label
              htmlFor="job-cv"
              className="text-xs font-semibold uppercase tracking-wider"
              style={{ color: 'var(--color-accent-purple)' }}
            >
              CV för uppdraget
            </label>
            {loadingCvs ? (
              <p className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>Laddar CV:n...</p>
            ) : (
              <>
                <div className="flex gap-2 flex-wrap sm:flex-nowrap">
                  <select
                    id="job-cv"
                    value={selectedCvId}
                    onChange={(e) => { setSelectedCvId(e.target.value); setCvTouched(true) }}
                    className="flex-1 min-w-0 rounded-lg border px-4 py-3 text-sm text-input-text focus:outline-none focus:border-focus-ring max-sm:basis-full"
                    style={{ backgroundColor: 'var(--color-input-background)', borderColor: 'var(--color-input-border)' }}
                  >
                    <option value="">Koppla CV senare</option>
                    {cvFile && <option value={NEW_CV}>Nytt CV: {cvFile.name}</option>}
                    {cvs.map((cv) => (
                      <option key={cv.id} value={cv.id}>
                        {cvDisplayName(cv)}
                        {toMillis(cv.createdAt)
                          ? ` · ${new Date(toMillis(cv.createdAt)).toLocaleDateString('sv-SE', { month: 'short', day: 'numeric' })}`
                          : ''}
                      </option>
                    ))}
                  </select>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,.docx"
                    className="hidden"
                    onChange={(e) => { handleFilePicked(e.target.files?.[0]); e.target.value = '' }}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-lg text-sm font-semibold transition-colors shrink-0 max-sm:w-full"
                    style={{ backgroundColor: 'var(--color-action-secondary-background)', border: '1px solid var(--color-action-secondary-border)', color: 'var(--color-action-secondary-text)' }}
                    onMouseOver={(e) => (e.currentTarget.style.color = 'var(--color-link-text-hover)')}
                    onMouseOut={(e) => (e.currentTarget.style.color = 'var(--color-action-secondary-text)')}
                  >
                    <UploadIcon />
                    {cvFile ? 'Välj annan fil' : 'Ladda upp CV'}
                  </button>
                </div>

                {hasNewFile && (
                  <div
                    className="flex items-center justify-between gap-3 rounded-lg border px-4 py-3"
                    style={{ backgroundColor: 'var(--color-action-secondary-background-hover)', borderColor: 'var(--color-action-secondary-border)' }}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <FileIcon />
                      <div className="min-w-0">
                        <p className="text-sm text-text-primary truncate">{cvFile.name}</p>
                        <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                          Sparas {ownerName ? 'bland konsultens CV:n' : 'bland dina CV:n'} och kopplas till uppdraget när du klickar Analysera.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={removeNewCv}
                      className="text-xs shrink-0 transition-colors tap-target max-sm:px-1"
                      style={{ color: 'var(--color-text-secondary)' }}
                      onMouseOver={(e) => (e.currentTarget.style.color = 'var(--color-feedback-error)')}
                      onMouseOut={(e) => (e.currentTarget.style.color = 'var(--color-text-secondary)')}
                    >
                      Ta bort
                    </button>
                  </div>
                )}

                {fileError && <p className="text-xs" style={{ color: 'var(--color-feedback-error)' }}>{fileError}</p>}

                {!hasNewFile && (
                  <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                    {cvs.length === 0
                      ? 'Inga CV:n uppladdade än – ladda upp det CV som gäller för uppdraget, eller koppla ett senare.'
                      : selectedCvId
                      ? 'Kravmatchning och intervjufrågor bygger på det här CV:t. Du kan byta senare.'
                      : 'Utan CV kan uppdraget sparas, men träningen kan inte startas förrän ett CV är kopplat.'}
                  </p>
                )}
              </>
            )}
          </div>

          <button
            onClick={handleAnalyze}
            disabled={loadingCvs}
            className="w-full py-3 disabled:opacity-60 rounded-lg text-action-primary-text text-sm font-semibold transition-colors"
            style={{ backgroundColor: 'var(--color-action-primary-background)' }}
            onMouseOver={(e) => (e.currentTarget.style.backgroundColor = 'var(--color-action-primary-background-hover)')}
            onMouseOut={(e) => (e.currentTarget.style.backgroundColor = 'var(--color-action-primary-background)')}
          >
            {hasNewFile ? 'Analysera CV och uppdrag' : 'Analysera och generera frågor'}
          </button>

          {status === 'error' && (
            <div
              className="rounded-lg px-4 py-3 text-sm"
              style={{
                backgroundColor: 'var(--color-feedback-error-background)',
                border: '1px solid color-mix(in srgb, var(--color-feedback-error) 30%, transparent)',
                color: 'var(--color-feedback-error)',
              }}
            >
              {errorMsg}
            </div>
          )}
        </>
      )}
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

function FileIcon({ muted = false }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={muted ? 'var(--color-text-secondary)' : 'var(--color-accent-purple)'}
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden="true">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
    </svg>
  )
}
